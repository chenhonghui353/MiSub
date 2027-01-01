import { mount } from '@vue/test-utils';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import Overview from '../../src/components/features/Dashboard/Overview.vue';
import { computeMonthForecast } from '../../src/lib/trafficAnalysis.js';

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
});
