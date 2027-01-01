import { mount } from '@vue/test-utils';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import Overview from '../../src/components/features/Dashboard/Overview.vue';
import {
  aggregatePeriodUsage,
  computeSurgeDays,
} from '../../functions/modules/traffic-history.js';
import {
  computeMonthForecast,
  computeStabilityProfiles,
} from '../../src/lib/trafficAnalysis.js';

const GB = 1024 ** 3;
const beijingTimestamp = (date, hour, minute = 0) => {
  const [year, month, day] = date.split('-').map(Number);
  return Date.UTC(year, month - 1, day, hour - 8, minute);
};

describe('surge trace (backend)', () => {
  const entry = (date, hour, subs) => ({
    ts: beijingTimestamp(date, hour),
    totalUsed: Object.values(subs).reduce((a, s) => a + s.used, 0),
    subs,
  });

  it('finds peak hours and top contributor per day, excluding baseline/reset/long gaps', () => {
    const entries = [
      // 窗口外（近 14 天之前）的用量不计入
      entry('2026-12-10', 10, { a: { name: '甲', used: 0 }, b: { name: '乙', used: 0 } }),
      entry('2026-12-10', 11, { a: { name: '甲', used: 5000 }, b: { name: '乙', used: 0 } }),
      entry('2026-12-26', 20, { a: { name: '甲', used: 0 }, b: { name: '乙', used: 0 } }),
      entry('2026-12-26', 21, { a: { name: '甲', used: 100 }, b: { name: '乙', used: 0 } }),
      entry('2026-12-26', 22, { a: { name: '甲', used: 100 }, b: { name: '乙', used: 300 } }),
      entry('2026-12-26', 23, { a: { name: '甲', used: 1100 }, b: { name: '乙', used: 300 } }),
      entry('2026-12-27', 0, { a: { name: '甲', used: 1100 }, b: { name: '乙', used: 400 } }),
      // 新订阅 c 的存量只建基线，不算 27 日用量
      entry('2026-12-27', 1, {
        a: { name: '甲', used: 1200 },
        b: { name: '乙', used: 400 },
        c: { name: '丙', used: 999999 },
      }),
      // 6 小时间隔不猜测分配
      entry('2026-12-27', 7, {
        a: { name: '甲', used: 9200 },
        b: { name: '乙', used: 400 },
        c: { name: '丙', used: 999999 },
      }),
      // 甲重置：该区间甲的负差排除，其余订阅无用量
      entry('2026-12-27', 8, {
        a: { name: '甲', used: 10 },
        b: { name: '乙', used: 400 },
        c: { name: '丙', used: 999999 },
      }),
    ];

    const result = aggregatePeriodUsage(entries, beijingTimestamp('2026-12-27', 12));
    expect(result.surgeDays.map((d) => d.date)).toEqual(['2026-12-27', '2026-12-26']);

    const dec26 = result.surgeDays[1];
    expect(dec26.totalBytes).toBe(1500);
    expect(dec26.topSub).toMatchObject({ id: 'a', name: '甲', bytes: 1100, share: 73.3 });
    expect(dec26.peakHours.map((h) => [h.hour, h.bytes])).toEqual([[22, 1000], [21, 300], [20, 100]]);
    expect(dec26.peakHours[0].topSub).toMatchObject({ id: 'a', share: 100 });
    expect(dec26.peakHours[1].topSub).toMatchObject({ id: 'b', name: '乙', bytes: 300 });
    expect(dec26.coveragePercent).toBe(16.7);

    const dec27 = result.surgeDays[0];
    expect(dec27.totalBytes).toBe(100);
    expect(dec27.peakHours).toEqual([
      { hour: 0, bytes: 100, topSub: { id: 'a', name: '甲', bytes: 100, share: 100 } },
    ]);
  });

  it('splits an interval across midnight into both days', () => {
    const intervals = [{
      start: beijingTimestamp('2026-12-26', 23, 30),
      end: beijingTimestamp('2026-12-27', 0, 30),
      bytes: 200,
      perSub: { a: { name: '甲', bytes: 200 } },
    }];
    const days = computeSurgeDays(intervals, beijingTimestamp('2026-12-27', 12));
    expect(days.map((d) => [d.date, d.totalBytes, d.peakHours[0].hour])).toEqual([
      ['2026-12-27', 100, 0],
      ['2026-12-26', 100, 23],
    ]);
  });

  it('returns empty when there is no hourly data', () => {
    expect(computeSurgeDays([], beijingTimestamp('2026-12-27', 12))).toEqual([]);
    expect(aggregatePeriodUsage([], beijingTimestamp('2026-12-27', 12)).surgeDays).toEqual([]);
  });
});

describe('stability profiles (frontend)', () => {
  // 生成每日快照：subsDaily 为 { id: [每天用量...] }，从 startDate 起
  const historyOf = (startDate, subsDaily, names = {}) => {
    const days = Math.max(...Object.values(subsDaily).map((v) => v.length));
    const used = Object.fromEntries(Object.keys(subsDaily).map((id) => [id, 0]));
    const history = [];
    for (let d = 0; d <= days; d++) {
      const date = new Date(Date.parse(startDate) + d * 86400000).toISOString().slice(0, 10);
      const subs = {};
      for (const [id, daily] of Object.entries(subsDaily)) {
        subs[id] = { name: names[id] || id, used: used[id], total: 1000 * GB };
        if (d < daily.length) used[id] += daily[d];
      }
      history.push({ date, totalUsed: 0, subs });
    }
    return history;
  };

  it('classifies stable / volatile / burst by CV and reports median and P90', () => {
    const history = historyOf('2026-12-20', {
      stable: Array(10).fill(1 * GB),
      volatile: [0, 2, 0, 2, 0, 2, 0, 2, 0, 2].map((v) => v * GB),
      burst: [0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 20].map((v) => v * GB),
    });
    const rows = computeStabilityProfiles(history);
    const byId = Object.fromEntries(rows.map((r) => [r.id, r]));

    expect(byId.stable).toMatchObject({
      category: '稳定型', cv: 0, medianDaily: GB, p90Daily: GB, coveredDays: 10,
    });
    expect(byId.volatile.category).toBe('波动型'); // CV = 1
    expect(byId.volatile.cv).toBe(1);
    expect(byId.volatile.medianDaily).toBe(0); // 一半日子零用量，中位为 0
    expect(byId.burst.category).toBe('突发型');
    expect(byId.burst.cv).toBeGreaterThan(1);
    expect(byId.burst.p90Daily).toBe(Math.round(0.1 * GB));
    // 按周期总用量降序：burst 20.9GB > stable/volatile 10GB
    expect(rows[0].id).toBe('burst');
  });

  it('marks insufficient samples and excludes resets and new-sub baseline', () => {
    const history = [
      { date: '2026-12-25', subs: { a: { name: '甲', used: 0, total: GB } } },
      { date: '2026-12-26', subs: { a: { name: '甲', used: GB, total: GB } } },
      // 甲重置，这一天不计样本；乙新加入，存量只建基线
      {
        date: '2026-12-27',
        subs: {
          a: { name: '甲', used: 0, total: GB },
          b: { name: '乙', used: 500 * GB, total: 1000 * GB },
        },
      },
      {
        date: '2026-12-28',
        subs: {
          a: { name: '甲', used: GB, total: GB },
          b: { name: '乙', used: 501 * GB, total: 1000 * GB },
        },
      },
    ];
    const rows = computeStabilityProfiles(history);
    const byId = Object.fromEntries(rows.map((r) => [r.id, r]));
    expect(byId.a).toMatchObject({ coveredDays: 2, note: '数据不足', category: null });
    expect(byId.b).toMatchObject({ coveredDays: 1, totalBytes: GB, note: '数据不足' });
  });
});

describe('month forecast (frontend)', () => {
  it('projects month-end from last 7 complete days, excluding today partial', () => {
    // 12-24 起甲每天 1GB、乙每天 3GB；1 月 1 日当天甲已用 10GB（部分日，不进日均）
    const history = [];
    let aUsed = 0;
    let bUsed = 0;
    for (let d = 0; d <= 8; d++) {
      const date = new Date(Date.UTC(2026, 11, 24 + d)).toISOString().slice(0, 10);
      history.push({
        date,
        subs: {
          a: { name: '甲', used: aUsed, total: 1000 * GB },
          b: { name: '乙', used: bUsed, total: 1000 * GB },
        },
      });
      aUsed += date === '2027-01-01' ? 0 : GB;
      bUsed += date === '2027-01-01' ? 0 : 3 * GB;
    }
    // 1 月 1 日快照：甲在 12-31→1-1 区间用了 10GB（替代原来的 1GB）
    history[history.length - 1].subs.a.used = history[history.length - 2].subs.a.used + 10 * GB;

    const now = beijingTimestamp('2027-01-01', 12); // 北京时间 1 号中午
    const result = computeMonthForecast(history, now);

    expect(result.monthLabel).toBe('2027年1月');
    expect(result.remainingDays).toBe(30.5); // 30 个整天 + 今天剩半天
    // 本月已用：甲 10GB + 乙 3GB（12-31→1-1 区间均摊落在 1-1）
    expect(result.totalMonthBytes).toBe(13 * GB);
    // 日均取 12-25~12-31 七个完整日：甲 1 + 乙 3 = 4GB/天，不含 1-1 的 10GB
    expect(result.totalAvgDaily).toBe(4 * GB);
    expect(result.sampleDays).toBe(7);
    expect(result.totalForecastBytes).toBe(13 * GB + 4 * GB * 30.5);
    const byId = Object.fromEntries(result.rows.map((r) => [r.id, r]));
    expect(byId.a.forecastBytes).toBe(10 * GB + GB * 30.5);
    expect(byId.b.forecastBytes).toBe(3 * GB + 3 * GB * 30.5);
    expect(byId.b.share).toBeGreaterThan(byId.a.share);
    expect(result.coverageNote).toBeNull();
  });

  it('withholds forecast when complete-day samples are insufficient and notes coverage', () => {
    const history = [
      { date: '2027-01-10', subs: { a: { name: '甲', used: 0, total: GB } } },
      { date: '2027-01-11', subs: { a: { name: '甲', used: GB, total: GB } } },
      { date: '2027-01-12', subs: { a: { name: '甲', used: 2 * GB, total: GB } } },
    ];
    const result = computeMonthForecast(history, beijingTimestamp('2027-01-12', 12));
    expect(result.totalMonthBytes).toBe(2 * GB);
    expect(result.totalForecastBytes).toBeNull();
    expect(result.rows[0].forecastBytes).toBeNull();
    expect(result.coverageNote).toContain('2027-01-10');
  });
});

describe('Overview analysis tabs (seeded render)', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.stubGlobal('requestAnimationFrame', (callback) => {
      callback(performance.now() + 1000);
      return 1;
    });
    vi.stubGlobal('cancelAnimationFrame', () => {});
  });

  const seedProps = () => {
    // 近 10 天每日快照（以今天为最后一天），甲稳定 1GB/天，乙突发型
    const history = [];
    let aUsed = 0;
    let bUsed = 0;
    for (let d = 9; d >= 0; d--) {
      const date = new Date(Date.now() - d * 86400000);
      const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
      history.push({
        date: key,
        totalUsed: aUsed + bUsed,
        subs: {
          a: { name: '甲机场', used: aUsed, total: 1000 * GB },
          b: { name: '乙机场', used: bUsed, total: 1000 * GB },
        },
      });
      aUsed += GB;
      bUsed += d === 1 ? 20 * GB : Math.round(0.1 * GB);
    }
    const todayKey = history[history.length - 1].date;
    return {
      page: 'analysis',
      subscriptions: [
        { id: 'a', name: '甲机场', enabled: true, nodeCount: 10, userInfo: { upload: aUsed, download: 0, total: 1000 * GB } },
        { id: 'b', name: '乙机场', enabled: true, nodeCount: 10, userInfo: { upload: bUsed, download: 0, total: 1000 * GB } },
      ],
      history,
      periodUsage: {
        entryCount: 100,
        firstRecordAt: Date.now() - 86400000,
        lastRecordAt: Date.now(),
        ranges: [{
          key: 'today', label: '今日', total: GB, recordedHours: 10, expectedHours: 12,
          coveragePercent: 83, peakBucketKey: 'evening',
          buckets: [
            { key: 'night', label: '凌晨', range: '00:00–06:00', bytes: 0, share: 0, recordedHours: 6, hasData: true },
            { key: 'morning', label: '上午', range: '06:00–12:00', bytes: GB, share: 100, recordedHours: 4, hasData: true },
            { key: 'afternoon', label: '下午', range: '12:00–18:00', bytes: 0, share: 0, recordedHours: 0, hasData: false },
            { key: 'evening', label: '晚上', range: '18:00–24:00', bytes: 0, share: 0, recordedHours: 0, hasData: false },
          ],
        }],
        todayCurve: null,
        todayPeak: { date: todayKey, peakHour: 21, peakBytes: 5 * GB },
        surgeDays: [
          {
            date: todayKey, totalBytes: 21 * GB, recordedMinutes: 600, coveragePercent: 90,
            topSub: { id: 'b', name: '乙机场', bytes: 20 * GB, share: 95.2 },
            peakHours: [
              { hour: 21, bytes: 15 * GB, topSub: { id: 'b', name: '乙机场', bytes: 15 * GB, share: 100 } },
              { hour: 22, bytes: 5 * GB, topSub: { id: 'b', name: '乙机场', bytes: 5 * GB, share: 100 } },
              { hour: 9, bytes: GB, topSub: { id: 'a', name: '甲机场', bytes: GB, share: 100 } },
            ],
          },
          {
            date: history[history.length - 2].date, totalBytes: Math.round(1.1 * GB),
            recordedMinutes: 1440, coveragePercent: 100,
            topSub: { id: 'a', name: '甲机场', bytes: GB, share: 90.9 },
            peakHours: [
              { hour: 20, bytes: Math.round(0.5 * GB), topSub: { id: 'a', name: '甲机场', bytes: Math.round(0.5 * GB), share: 100 } },
            ],
          },
        ],
        rates: {
          last1h: { bytesPerHour: 100 * 1024 ** 2, totalBytes: 100 * 1024 ** 2, recordedMinutes: 60 },
          last3h: null,
          last6h: null,
          lastRecordAt: Date.now(),
          perSub: [],
        },
      },
    };
  };

  const clickTab = async (wrapper, label) => {
    const button = wrapper.findAll('button').find((b) => b.text().trim() === label);
    expect(button, `tab ${label}`).toBeTruthy();
    await button.trigger('click');
  };

  it('renders surge trace tab with peak hours and top contributor', async () => {
    const wrapper = mount(Overview, { props: seedProps() });
    await clickTab(wrapper, '突增溯源');
    const text = wrapper.text();
    expect(text).toContain('异常偏高');
    expect(text).toContain('21时');
    expect(text).toContain('乙机场');
    expect(text).toContain('15.000 GB');
    // 两层行：收起行也带贡献最大订阅与占比；展开区浅底块 + 峰值小时双占比
    expect(text).toContain('贡献最大');
    expect(text).toContain('占当天 95.2%');
    expect(text).toContain('主要来自 乙机场');
    expect(text).toContain('占该小时 100% · 占当天 71.4%');
    // 相对用量条：最高天 100%、峰值小时对当天最高峰值 100%/33%
    const html = wrapper.html();
    expect(html).toContain('width: 100%');
    expect(html).toContain('width: 33%');
  });

  it('renders stability tab with categories', async () => {
    const wrapper = mount(Overview, { props: seedProps() });
    await clickTab(wrapper, '稳定性画像');
    const text = wrapper.text();
    expect(text).toContain('稳定型');
    expect(text).toContain('突发型');
    expect(text).toContain('中位');
    expect(text).toContain('P90');
  });

  it('renders month forecast tab', async () => {
    const wrapper = mount(Overview, { props: seedProps() });
    await clickTab(wrapper, '本月预测');
    const text = wrapper.text();
    expect(text).toContain('本月已用');
    expect(text).toContain('预计月底');
  });
});
