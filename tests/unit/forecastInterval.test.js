import { describe, expect, it } from 'vitest';
import { computeForecastInterval } from '../../src/lib/forecastInterval.js';

const GB = 1024 ** 3;

// 构造某订阅的每日快照：usedSeries 为每天的累计已用（GB），从 startDate 起逐日
const historyOf = (usedSeries, { id = 'a', start = '2026-12-23', extra = {} } = {}) =>
  usedSeries.map((used, i) => {
    const d = new Date(new Date(start).getTime() + i * 86400000);
    const date = d.toISOString().slice(0, 10);
    return { date, subs: { [id]: { used: used * GB }, ...(extra[date] || {}) } };
  });

const cutoffOf = (history) =>
  new Date(history[history.length - 1].date).getTime() - 7 * 86400000;

describe('computeForecastInterval', () => {
  it('normal volatility: mean ± 1 stddev gives earliest/latest around expected', () => {
    // 每日用量 1,2,3,4 GB：均值 2.5，总体标准差 sqrt(1.25)≈1.118
    const history = historyOf([0, 1, 3, 6, 10]);
    const remaining = 100 * GB;
    const avgDaily = 2.5 * GB;
    const result = computeForecastInterval(history, 'a', {
      remaining,
      avgDaily,
      cutoff: cutoffOf(history),
    });
    expect(result).not.toBeNull();
    expect(result.sampleCount).toBe(4);
    expect(result.highRate).toBeCloseTo((2.5 + Math.sqrt(1.25)) * GB, -3);
    expect(result.lowRate).toBeCloseTo((2.5 - Math.sqrt(1.25)) * GB, -3);
    expect(result.earliestDays).toBe(Math.floor(100 / (2.5 + Math.sqrt(1.25))));
    expect(result.latestDays).toBe(Math.floor(100 / (2.5 - Math.sqrt(1.25))));
    const expectedDays = Math.floor(100 / 2.5);
    expect(result.earliestDays).toBeLessThan(expectedDays);
    expect(result.latestDays).toBeGreaterThan(expectedDays);
  });

  it('zero volatility returns null (no fake interval)', () => {
    const history = historyOf([0, 2, 4, 6, 8]);
    expect(
      computeForecastInterval(history, 'a', {
        remaining: 100 * GB,
        avgDaily: 2 * GB,
        cutoff: cutoffOf(history),
      })
    ).toBeNull();
  });

  it('fewer than 3 daily samples returns null', () => {
    const history = historyOf([0, 1, 4]); // 只有 2 个区间
    expect(
      computeForecastInterval(history, 'a', {
        remaining: 100 * GB,
        avgDaily: 2 * GB,
        cutoff: cutoffOf(history),
      })
    ).toBeNull();
  });

  it('low rate near zero caps latest at Infinity (100 年以后)', () => {
    // 每日用量 0,0,0,10 GB：均值 2.5，标准差 sqrt(18.75)≈4.33 > 均值
    const history = historyOf([0, 0, 0, 0, 10]);
    const result = computeForecastInterval(history, 'a', {
      remaining: 100 * GB,
      avgDaily: 2.5 * GB,
      cutoff: cutoffOf(history),
    });
    expect(result).not.toBeNull();
    expect(result.lowRate).toBeLessThanOrEqual(0);
    expect(result.latestDays).toBe(Infinity);
    expect(result.earliestDays).toBe(Math.floor(100 / (2.5 + Math.sqrt(18.75))));
  });

  it('excludes reset intervals and new-subscription baseline', () => {
    // a 在第 3 天重置（6 -> 1），该区间跳过；其余每日 1,2,3,4
    const history = historyOf([0, 1, 3, 6, 1, 4, 8]);
    // 均值口径由调用方给（窗口首尾差/跨度）；这里只验证重置区间不进样本：
    // 有效样本为 1,2,3,(重置跳过),3,4 共 5 个
    const result = computeForecastInterval(history, 'a', {
      remaining: 100 * GB,
      avgDaily: 8 / 6 * GB,
      cutoff: cutoffOf(history),
    });
    expect(result).not.toBeNull();
    expect(result.sampleCount).toBe(5);

    // 新订阅 b 中途才出现：首个快照只建基线，样本从出现后开始
    const withNew = historyOf([0, 1, 3, 6, 10], {
      extra: {
        '2026-12-26': { b: { used: 50 * GB } },
        '2026-12-27': { b: { used: 51 * GB } },
      },
    });
    // b 只有 1 个区间（50 -> 51），存量 50GB 不算样本，<3 返回 null
    expect(
      computeForecastInterval(withNew, 'b', {
        remaining: 100 * GB,
        avgDaily: 1 * GB,
        cutoff: cutoffOf(withNew),
      })
    ).toBeNull();
  });

  it('multi-day gaps are weighted by gap days', () => {
    const history = [
      { date: '2026-12-23', subs: { a: { used: 0 } } },
      { date: '2026-12-25', subs: { a: { used: 2 * GB } } }, // 1 GB/天 × 2 天
      { date: '2026-12-26', subs: { a: { used: 5 * GB } } }, // 3 GB/天
      { date: '2026-12-27', subs: { a: { used: 6 * GB } } }, // 1 GB/天
      { date: '2026-12-28', subs: { a: { used: 9 * GB } } }, // 3 GB/天
    ];
    // 加权均值 = 9/5 = 1.8；加权方差 = (2*0.64 + 1.44 + 0.64 + 1.44)/5 = 0.96
    const result = computeForecastInterval(history, 'a', {
      remaining: 90 * GB,
      avgDaily: 1.8 * GB,
      cutoff: cutoffOf(history),
    });
    expect(result).not.toBeNull();
    expect(result.stdDev).toBeCloseTo(Math.sqrt(0.96) * GB, -3);
  });
});
