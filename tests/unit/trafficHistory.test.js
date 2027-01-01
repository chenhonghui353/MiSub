import { describe, expect, it } from 'vitest';
import {
  aggregatePeriodUsage,
  beijingParts,
  computeUsageRates,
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

  it('keeps only the latest 33 calendar days of daily history', () => {
    const history = Array.from({ length: 40 }, (_, index) => {
      const date = new Date(Date.UTC(2026, 10, 18 + index));
      return { date: date.toISOString().slice(0, 10), totalUsed: index };
    });

    const trimmed = trimDailyTrafficHistory(history, '2026-12-27');

    expect(trimmed).toHaveLength(33);
    expect(trimmed[0].date).toBe('2026-11-25');
    expect(trimmed.at(-1).date).toBe('2026-12-27');
  });

  it('keeps only the latest 33 days of hourly history', () => {
    const now = beijingTimestamp('2026-12-27', 22, 10);
    const entries = [
      { ts: now - 34 * 24 * 60 * 60 * 1000, totalUsed: 1 },
      { ts: now - 33 * 24 * 60 * 60 * 1000, totalUsed: 2 },
      { ts: now, totalUsed: 3 },
    ];

    expect(trimHourlyTrafficEntries(entries, now).map((entry) => entry.totalUsed)).toEqual([2, 3]);
  });

  it('today curve uses only today hours across midnight, not 7-day average', () => {
    const entries = [
      { ts: beijingTimestamp('2026-12-26', 22, 10), totalUsed: 0 },
      { ts: beijingTimestamp('2026-12-26', 23, 10), totalUsed: 600 },
      // 跨午夜：23:10–00:10 的 1200 按时长拆到昨日 23 时 1000、今日 0 时 200
      { ts: beijingTimestamp('2026-12-27', 0, 10), totalUsed: 1800 },
      { ts: beijingTimestamp('2026-12-27', 1, 10), totalUsed: 2400 },
      { ts: beijingTimestamp('2026-12-27', 2, 10), totalUsed: 2400 },
    ];

    const result = aggregatePeriodUsage(entries, beijingTimestamp('2026-12-27', 3));
    const { todayCurve, todayPeak } = result;

    expect(result.typicalDay).toBeUndefined(); // 不再算近7天平均
    expect(todayCurve.hours).toHaveLength(24);
    expect(todayCurve.hours[22].hasData).toBe(false); // 昨天的小时不进今日曲线
    expect(todayCurve.hours[23].hasData).toBe(false);
    expect(todayCurve.hours[0]).toMatchObject({ bytes: 700, hasData: true });
    expect(todayCurve.hours[1].bytes).toBe(100);
    expect(todayCurve.hours[5].hasData).toBe(false);
    expect(todayCurve.peakHour).toBe(0);
    expect(todayCurve.totalBytes).toBe(800);
    expect(todayPeak).toEqual({ date: '2026-12-27', peakHour: 0, peakBytes: 700 });
  });

  it('today curve is empty when only previous days have records', () => {
    const entries = [];
    // 3 天里 20 时分别用 600 / 1200 / 无记录，平均只按有记录的 2 天算
    let total = 0;
    for (const [date, bytes] of [['2026-12-25', 600], ['2026-12-26', 1200]]) {
      entries.push({ ts: beijingTimestamp(date, 20, 0), totalUsed: total });
      total += bytes;
      entries.push({ ts: beijingTimestamp(date, 21, 0), totalUsed: total });
    }
    const result = aggregatePeriodUsage(entries, beijingTimestamp('2026-12-27', 12));
    expect(result.todayCurve.hours[20].hasData).toBe(false);
    expect(result.todayCurve.totalBytes).toBe(0);
    expect(result.todayCurve.peakHour).toBeNull();
  });

  it('skips today-curve allocation for gaps over 4h and resets', () => {
    const entries = [
      { ts: beijingTimestamp('2026-12-27', 1, 10), totalUsed: 1000 },
      // 间隔 6 小时 > 4 小时：不猜测分配
      { ts: beijingTimestamp('2026-12-27', 7, 10), totalUsed: 7000 },
      { ts: beijingTimestamp('2026-12-27', 8, 10), totalUsed: 7600 },
      // 重置：负差整段跳过
      { ts: beijingTimestamp('2026-12-27', 9, 10), totalUsed: 100 },
      { ts: beijingTimestamp('2026-12-27', 10, 10), totalUsed: 400 },
    ];

    const result = aggregatePeriodUsage(entries, beijingTimestamp('2026-12-27', 11));
    expect(result.todayCurve.hours[3].hasData).toBe(false);
    expect(result.todayCurve.hours[7].bytes).toBe(500); // 本日实际用量，不折算平均
    expect(result.todayCurve.hours[9].bytes).toBe(250);
    expect(result.todayPeak.peakHour).toBe(7);
    expect(result.todayPeak.peakBytes).toBe(500);
  });

  it('computes last 1h/3h usage rates from hourly intervals', () => {
    const entries = [
      { ts: beijingTimestamp('2026-12-27', 17, 10), totalUsed: 0 },
      { ts: beijingTimestamp('2026-12-27', 18, 10), totalUsed: 3600 },
      { ts: beijingTimestamp('2026-12-27', 19, 10), totalUsed: 7200 },
      { ts: beijingTimestamp('2026-12-27', 20, 10), totalUsed: 14400 },
    ];
    const result = aggregatePeriodUsage(entries, beijingTimestamp('2026-12-27', 20, 30));

    // 最近1小时 7200 字节/小时；最近3小时共 14400，平均 4800/小时
    expect(result.rates.last1h.bytesPerHour).toBe(7200);
    expect(result.rates.last1h.recordedMinutes).toBe(60);
    expect(result.rates.last3h.bytesPerHour).toBe(4800);
    expect(result.rates.last3h.totalBytes).toBe(14400);
    expect(result.rates.lastRecordAt).toBe(beijingTimestamp('2026-12-27', 20, 10));
  });

  it('returns null rates when hourly data is insufficient or gapped', () => {
    // 只有一条记录：无区间
    const single = aggregatePeriodUsage(
      [{ ts: beijingTimestamp('2026-12-27', 20, 10), totalUsed: 100 }],
      beijingTimestamp('2026-12-27', 20, 30),
    );
    expect(single.rates.last1h).toBeNull();
    expect(single.rates.last3h).toBeNull();

    // 最近1小时窗口内只记录了 20 分钟（不足一半）：不编造速率
    const sparse = aggregatePeriodUsage([
      { ts: beijingTimestamp('2026-12-27', 19, 50), totalUsed: 0 },
      { ts: beijingTimestamp('2026-12-27', 20, 10), totalUsed: 1200 },
    ], beijingTimestamp('2026-12-27', 20, 30));
    expect(sparse.rates.last1h).toBeNull();

    // 间隔超过 4 小时的区间不计入，重置区间不计入
    const gapped = aggregatePeriodUsage([
      { ts: beijingTimestamp('2026-12-27', 12, 10), totalUsed: 0 },
      { ts: beijingTimestamp('2026-12-27', 19, 10), totalUsed: 999999 },
      { ts: beijingTimestamp('2026-12-27', 20, 10), totalUsed: 100 },
    ], beijingTimestamp('2026-12-27', 20, 30));
    expect(gapped.rates.last1h).toBeNull();
    expect(gapped.rates.last3h).toBeNull();

    expect(computeUsageRates([], null)).toEqual({ last1h: null, last3h: null, last6h: null, lastRecordAt: null });
  });

  it('excludes new-subscription baseline and resets from rates', () => {
    const entries = [
      {
        ts: beijingTimestamp('2026-12-27', 19, 10), totalUsed: 1000,
        subs: { a: { used: 1000 }, b: { used: 5000 } },
      },
      {
        // a +600，b 重置忽略，c 新加入存量不计
        ts: beijingTimestamp('2026-12-27', 20, 10), totalUsed: 1000600,
        subs: { a: { used: 1600 }, b: { used: 10 }, c: { used: 999000 } },
      },
    ];
    const result = aggregatePeriodUsage(entries, beijingTimestamp('2026-12-27', 20, 30));
    expect(result.rates.last1h.bytesPerHour).toBe(600);
    expect(result.rates.last3h).toBeNull(); // 3 小时窗口只记录 1 小时，不足一半
  });

  it('computes per-subscription rates and today totals', () => {
    const entries = [
      { ts: beijingTimestamp('2026-12-27', 8, 0), totalUsed: 1000,
        subs: { a: { name: '机场A', used: 600 }, b: { name: '机场B', used: 400 } } },
      { ts: beijingTimestamp('2026-12-27', 9, 0), totalUsed: 2200,
        subs: { a: { name: '机场A', used: 1500 }, b: { name: '机场B', used: 700 } } },
      { ts: beijingTimestamp('2026-12-27', 10, 0), totalUsed: 2800,
        subs: { a: { name: '机场A', used: 1800 }, b: { name: '机场B', used: 1000 } } },
    ];
    const result = aggregatePeriodUsage(entries, beijingTimestamp('2026-12-27', 10, 30));
    // 只有 2 小时记录：3/6 小时窗口按实际记录时长折算速率
    expect(result.rates.perSub).toEqual([
      { id: 'a', name: '机场A', last1hBytesPerHour: 300, last3hBytesPerHour: 600, last6hBytesPerHour: 600, todayBytes: 1200 },
      { id: 'b', name: '机场B', last1hBytesPerHour: 300, last3hBytesPerHour: 300, last6hBytesPerHour: 300, todayBytes: 600 },
    ]);
  });

  it('peak profile aggregates hours across days and night share', () => {
    // 连续 4 天：每天 20–21 时用 3600、02–03 时用 600，其余时段无记录
    const entries = [];
    let used = 0;
    for (const date of ['2026-12-24', '2026-12-25', '2026-12-26', '2026-12-27']) {
      entries.push({ ts: beijingTimestamp(date, 2, 0), totalUsed: used });
      used += 600;
      entries.push({ ts: beijingTimestamp(date, 3, 0), totalUsed: used });
      entries.push({ ts: beijingTimestamp(date, 20, 0), totalUsed: used });
      used += 3600;
      entries.push({ ts: beijingTimestamp(date, 21, 0), totalUsed: used });
    }
    const result = aggregatePeriodUsage(entries, beijingTimestamp('2026-12-27', 22, 0));
    const peak = result.peakProfile;
    expect(peak.days).toBe(4);
    expect(peak.sufficient).toBe(true);
    expect(peak.peakHour).toBe(20);
    expect(peak.peakAvgBytes).toBe(3600);
    expect(peak.hours[2].avgBytes).toBe(600);
    expect(peak.hours[2].recordedMinutes).toBe(240);
    expect(peak.totalBytes).toBe(4 * 4200);
    expect(peak.nightShare).toBe(14.3); // 600 / 4200
    expect(peak.hours[12].avgBytes).toBeNull(); // 无记录时段不给平均
  });

  it('peak profile marks insufficient days and ignores resets/new subs', () => {
    const entries = [
      // 第 1 天：a 用 1000
      { ts: beijingTimestamp('2026-12-26', 20, 0), totalUsed: 0,
        subs: { a: { name: 'A', used: 0 } } },
      { ts: beijingTimestamp('2026-12-26', 21, 0), totalUsed: 1000,
        subs: { a: { name: 'A', used: 1000 } } },
      // 第 2 天：a 重置（负差忽略）、新订阅 b 带 5000 存量加入（只建基线）
      { ts: beijingTimestamp('2026-12-27', 20, 0), totalUsed: 6000,
        subs: { a: { name: 'A', used: 1000 }, b: { name: 'B', used: 5000 } } },
      { ts: beijingTimestamp('2026-12-27', 21, 0), totalUsed: 6300,
        subs: { a: { name: 'A', used: 100 }, b: { name: 'B', used: 5400 } } },
    ];
    const result = aggregatePeriodUsage(entries, beijingTimestamp('2026-12-27', 22, 0));
    const peak = result.peakProfile;
    expect(peak.days).toBe(2);
    expect(peak.sufficient).toBe(false);
    // 20 时总用量 = 1000 + 400（b 的增量），a 重置与 b 存量都不污染
    expect(peak.hours[20].totalBytes).toBe(1400);
    expect(peak.hours[20].avgBytes).toBe(700);
  });

  it('deletes legacy region distribution caches', async () => {
    const deleted = [];
    await cleanupLegacyKvCache({
      MISUB_KV: { delete: async (key) => deleted.push(key) },
    });

    expect(deleted).toEqual(['region_distribution_v1', 'region_distribution_v2']);
  });
});
