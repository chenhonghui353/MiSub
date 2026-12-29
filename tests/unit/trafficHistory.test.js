import { describe, expect, it } from 'vitest';
import {
  aggregatePeriodUsage,
  beijingParts,
  cleanupLegacyKvCache,
  recordHourlyTrafficSnapshot,
  snapshotUsageDiff,
  trimDailyTrafficHistory,
  trimHourlyTrafficEntries,
} from '../../functions/modules/traffic-history.js';

const beijingTimestamp = (date, hour, minute = 10) => {
  const [year, month, day] = date.split('-').map(Number);
  return Date.UTC(year, month - 1, day, hour - 8, minute);
};

describe('traffic period usage', () => {
  it('uses Beijing date and hour', () => {
    expect(beijingParts(beijingTimestamp('2026-12-27', 22, 15))).toEqual({
      date: '2026-12-27',
      hour: 22,
      minute: 15,
    });
  });

  it('allocates an interval across period buckets', () => {
    const entries = [
      { ts: beijingTimestamp('2026-12-27', 5, 10), totalUsed: 1000 },
      { ts: beijingTimestamp('2026-12-27', 7, 10), totalUsed: 3000 },
      { ts: beijingTimestamp('2026-12-27', 19, 10), totalUsed: 9000 },
      { ts: beijingTimestamp('2026-12-27', 20, 10), totalUsed: 10000 },
    ];

    const result = aggregatePeriodUsage(entries, beijingTimestamp('2026-12-27', 20, 30));
    const today = result.ranges.find((range) => range.key === 'today');
    const buckets = Object.fromEntries(today.buckets.map((bucket) => [bucket.key, bucket]));

    // 05:10–07:10 的 2000 按时长拆成凌晨 833、上午 1167；12 小时间隔不猜测分配。
    expect(buckets.night.bytes).toBe(833);
    expect(buckets.morning.bytes).toBe(1167);
    expect(buckets.afternoon.hasData).toBe(false);
    expect(buckets.evening.bytes).toBe(1000);
    expect(today.total).toBe(3000);
    expect(today.peakBucketKey).toBe('morning');
    expect(today.recordedHours).toBe(3);
  });

  it('skips resets and keeps yesterday separate', () => {
    const entries = [
      { ts: beijingTimestamp('2026-12-26', 22), totalUsed: 5000 },
      { ts: beijingTimestamp('2026-12-26', 23), totalUsed: 6000 },
      { ts: beijingTimestamp('2026-12-27', 0), totalUsed: 100 },
      { ts: beijingTimestamp('2026-12-27', 1), totalUsed: 300 },
    ];

    const result = aggregatePeriodUsage(entries, beijingTimestamp('2026-12-27', 2));
    const today = result.ranges.find((range) => range.key === 'today');
    const yesterday = result.ranges.find((range) => range.key === 'yesterday');

    expect(yesterday.total).toBe(1000);
    expect(today.total).toBe(200);
    expect(today.buckets[0].bytes).toBe(200);
  });

  it('excludes newly added subscription baseline from usage', () => {
    const prev = { subs: { a: { used: 1000 } } };
    const cur = { subs: { a: { used: 1500 }, b: { used: 999000 } } };
    expect(snapshotUsageDiff(cur, prev)).toBe(500);
    // 被删订阅与单个重置也不污染差值
    expect(snapshotUsageDiff({ subs: { a: { used: 10 } } }, { subs: { a: { used: 1000 }, b: { used: 5000 } } })).toBe(0);
    expect(snapshotUsageDiff({ subs: {} }, prev)).toBeNull();
    expect(snapshotUsageDiff(cur, {})).toBeNull();

    const entries = [
      { ts: beijingTimestamp('2026-12-27', 10), totalUsed: 1000, subs: { a: { used: 1000 } } },
      { ts: beijingTimestamp('2026-12-27', 11), totalUsed: 1000500, subs: { a: { used: 1500 }, b: { used: 999000 } } },
    ];
    const result = aggregatePeriodUsage(entries, beijingTimestamp('2026-12-27', 12));
    const today = result.ranges.find((range) => range.key === 'today');
    expect(today.total).toBe(500);
  });

  it('upserts one hourly entry per Beijing hour', async () => {
    const store = new Map();
    const env = {
      MISUB_KV: {
        get: async (key) => store.get(key) || null,
        put: async (key, value) => store.set(key, JSON.parse(value)),
      },
    };
    const snapshot = {
      timestamp: beijingTimestamp('2026-12-27', 22, 10),
      totalUsed: 100,
      total: 1000,
      remaining: 900,
      subs: {},
      source: 'test',
    };

    await recordHourlyTrafficSnapshot(env, snapshot);
    const entries = await recordHourlyTrafficSnapshot(env, {
      ...snapshot,
      timestamp: beijingTimestamp('2026-12-27', 22, 45),
      totalUsed: 150,
      remaining: 850,
    });

    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ date: '2026-12-27', hour: 22, totalUsed: 150 });
  });

  it('keeps only the latest 30 calendar days of daily history', () => {
    const history = Array.from({ length: 40 }, (_, index) => {
      const date = new Date(Date.UTC(2026, 10, 18 + index));
      return { date: date.toISOString().slice(0, 10), totalUsed: index };
    });

    const trimmed = trimDailyTrafficHistory(history, '2026-12-27');

    expect(trimmed).toHaveLength(30);
    expect(trimmed[0].date).toBe('2026-11-28');
    expect(trimmed.at(-1).date).toBe('2026-12-27');
  });

  it('keeps only the latest 30 days of hourly history', () => {
    const now = beijingTimestamp('2026-12-27', 22, 10);
    const entries = [
      { ts: now - 31 * 24 * 60 * 60 * 1000, totalUsed: 1 },
      { ts: now - 30 * 24 * 60 * 60 * 1000, totalUsed: 2 },
      { ts: now, totalUsed: 3 },
    ];

    expect(trimHourlyTrafficEntries(entries, now).map((entry) => entry.totalUsed)).toEqual([2, 3]);
  });

  it('deletes legacy region distribution caches', async () => {
    const deleted = [];
    await cleanupLegacyKvCache({
      MISUB_KV: { delete: async (key) => deleted.push(key) },
    });

    expect(deleted).toEqual(['region_distribution_v1', 'region_distribution_v2']);
  });
});
