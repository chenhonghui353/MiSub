import { mount } from '@vue/test-utils';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import Overview from '../../src/components/features/Dashboard/Overview.vue';
import { classifyDay, computeDailyQuantileBand, computeHolidayCompare, computeMonthForecast, percentile } from '../../src/lib/trafficAnalysis.js';

const GB = 1024 ** 3;
const beijingTimestamp = (date, hour, minute = 0) => {
  const [year, month, day] = date.split('-').map(Number);
  return Date.UTC(year, month - 1, day, hour - 8, minute);
};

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

  it('renders month forecast tab', async () => {
    const wrapper = mount(Overview, { props: seedProps() });
    await clickTab(wrapper, '本月预测');
    const text = wrapper.text();
    expect(text).toContain('本月已用');
    expect(text).toContain('预计月底');
  });

  it('renders quantile band caption and holiday compare tab', async () => {
    const wrapper = mount(Overview, { props: seedProps() });
    expect(wrapper.find('.quantile-band').exists()).toBe(true);
    expect(wrapper.find('.quantile-caption').text()).toContain('正常区间');
    expect(wrapper.find('.quantile-caption').text()).toContain('90% 的日子不超过');
    await clickTab(wrapper, '节假日对比');
    const panel = wrapper.find('.holiday-compare');
    expect(panel.exists()).toBe(true);
    expect(panel.text()).toContain('工作日');
    expect(panel.text()).toContain('法定节假日');
    expect(panel.text()).toContain('节假日表覆盖 2026、2027 年');
  });
});

describe('daily quantile band', () => {
  // 快照从 startDate 起，dailyGB[i] 是第 i+1 天的用量（归到该日期）
  const makeHistory = (startDate, dailyGB) => {
    let used = 0;
    const history = [{ date: startDate, subs: { a: { name: '甲', used, total: 10000 * GB } } }];
    dailyGB.forEach((gb, i) => {
      used += gb * GB;
      const date = new Date(Date.parse(startDate) + (i + 1) * 86400000).toISOString().slice(0, 10);
      history.push({ date, subs: { a: { name: '甲', used, total: 10000 * GB } } });
    });
    return history;
  };

  it('percentile uses linear interpolation', () => {
    const values = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
    expect(percentile(values, 25)).toBe(3.25);
    expect(percentile(values, 50)).toBe(5.5);
    expect(percentile(values, 90)).toBeCloseTo(9.1);
    expect(percentile([], 50)).toBeNull();
  });

  it('computes band from complete days only and compares today cumulative', () => {
    // 12-22~12-31 十个完整日用量 1..10GB，今天 1-1 目前累计 5.5GB
    const history = makeHistory('2026-12-21', [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 5.5]);
    const result = computeDailyQuantileBand(history, beijingTimestamp('2027-01-01', 12));
    expect(result.sufficient).toBe(true);
    expect(result.days).toBe(10);
    expect(result.p25).toBe(Math.round(3.25 * GB));
    expect(result.p50).toBe(Math.round(5.5 * GB));
    expect(result.p75).toBe(Math.round(7.75 * GB));
    expect(result.p90).toBe(Math.round(9.1 * GB));
    expect(result.todayBytes).toBe(Math.round(5.5 * GB));
    expect(result.todayStatus).toBe('in');
  });

  it('today status high/low against the band', () => {
    const high = computeDailyQuantileBand(
      makeHistory('2026-12-21', [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 20]),
      beijingTimestamp('2027-01-01', 12),
    );
    expect(high.todayStatus).toBe('high');
    const low = computeDailyQuantileBand(
      makeHistory('2026-12-21', [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 0.5]),
      beijingTimestamp('2027-01-01', 12),
    );
    expect(low.todayStatus).toBe('low');
  });

  it('withholds band under 7 complete days', () => {
    const history = makeHistory('2026-12-27', [1, 2, 3, 4, 5, 1]);
    const result = computeDailyQuantileBand(history, beijingTimestamp('2027-01-02', 12));
    expect(result.sufficient).toBe(false);
    expect(result.days).toBe(5);
  });
});

describe('holiday compare', () => {
  const makeHistory = (startDate, dailyGB) => {
    let used = 0;
    const history = [{ date: startDate, subs: { a: { name: '甲', used, total: 10000 * GB } } }];
    dailyGB.forEach((gb, i) => {
      used += gb * GB;
      const date = new Date(Date.parse(startDate) + (i + 1) * 86400000).toISOString().slice(0, 10);
      history.push({ date, subs: { a: { name: '甲', used, total: 10000 * GB } } });
    });
    return history;
  };

  it('classifies holidays, makeup workdays and weekends', () => {
    expect(classifyDay('2026-01-01')).toBe('holiday'); // 元旦
    expect(classifyDay('2026-01-04')).toBe('workday'); // 周日调休上班
    expect(classifyDay('2027-01-02')).toBe('holiday'); // 周六在元旦连休内
    expect(classifyDay('2027-02-14')).toBe('workday'); // 春节调休上班
    expect(classifyDay('2027-06-09')).toBe('holiday'); // 端午（周三）
    expect(classifyDay('2027-01-09')).toBe('weekend'); // 普通周六
    expect(classifyDay('2027-01-11')).toBe('workday'); // 普通周一
    expect(classifyDay('2028-01-01')).toBeNull(); // 覆盖外年份不编
  });

  it('groups complete days and ratios against workdays', () => {
    // 12-31 工作日 2GB；1-1~1-3 节假日 4/6/5GB；1-4、1-5 工作日各 2GB；1-6 今天不计
    const history = makeHistory('2026-12-30', [2, 4, 6, 5, 2, 2, 9]);
    const result = computeHolidayCompare(history, beijingTimestamp('2027-01-06', 12));
    const byKey = Object.fromEntries(result.rows.map((r) => [r.key, r]));
    expect(byKey.workday.days).toBe(3);
    expect(byKey.workday.avgBytes).toBe(2 * GB);
    expect(byKey.holiday.days).toBe(3);
    expect(byKey.holiday.avgBytes).toBe(5 * GB);
    expect(byKey.holiday.ratio).toBe(2.5);
    expect(byKey.weekend.days).toBe(0);
    expect(byKey.weekend.sufficient).toBe(false);
    expect(byKey.weekend.ratio).toBeNull();
    expect(result.coverageYears).toEqual([2026, 2027]);
  });

  it('marks insufficient samples and withholds ratio', () => {
    // 只有 1 个节假日完整日
    const history = makeHistory('2026-12-30', [2, 4, 2, 2]);
    // 日期依次 12-31 工作日、1-1 节假日、1-2 节假日... 改用 1-3 起算：
    const short = makeHistory('2027-01-02', [5, 2, 2, 1]);
    const result = computeHolidayCompare(short, beijingTimestamp('2027-01-06', 12));
    const byKey = Object.fromEntries(result.rows.map((r) => [r.key, r]));
    expect(byKey.holiday.days).toBe(1); // 1-3
    expect(byKey.holiday.sufficient).toBe(false);
    expect(byKey.holiday.ratio).toBeNull();
    expect(history.length).toBeGreaterThan(0);
  });
});
