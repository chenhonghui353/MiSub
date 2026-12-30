import { mount } from '@vue/test-utils';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import Overview from '../../src/components/features/Dashboard/Overview.vue';
import {
  computeAnomalyDates,
  detectResetsByDate,
  normalizeAnomalyThreshold,
} from '../../src/lib/chartMarks.js';

const GB = 1024 ** 3;

describe('chart marks', () => {
  it('detects which subscription reset on which day', () => {
    const history = [
      { date: '2026-12-28', subs: { a: { name: '甲机场', used: 90 * GB }, b: { name: '乙机场', used: 10 * GB } } },
      { date: '2026-12-29', subs: { a: { name: '甲机场', used: 2 * GB }, b: { name: '乙机场', used: 12 * GB }, c: { name: '丙机场', used: 999 * GB } } },
      { date: '2026-12-30', subs: { a: { name: '甲机场', used: 3 * GB }, b: { name: '乙机场', used: 1 * GB } } },
    ];
    const resets = detectResetsByDate(history);
    expect(resets.get('2026-12-29')).toEqual(['甲机场']);
    expect(resets.get('2026-12-30')).toEqual(['乙机场']);
    expect(resets.has('2026-12-28')).toBe(false);
  });

  it('applies adjustable anomaly threshold against median', () => {
    const daily = [
      { date: '2026-12-25', bytes: 1 * GB },
      { date: '2026-12-26', bytes: 1 * GB },
      { date: '2026-12-27', bytes: 1 * GB },
      { date: '2026-12-28', bytes: 2.5 * GB },
      { date: '2026-12-29', bytes: 6 * GB },
    ];
    // 中位数 1GB
    expect([...computeAnomalyDates(daily, 3)]).toEqual(['2026-12-29']);
    expect([...computeAnomalyDates(daily, 2)].sort()).toEqual(['2026-12-28', '2026-12-29']);
    expect([...computeAnomalyDates(daily, 5)]).toEqual(['2026-12-29']);
    expect(computeAnomalyDates(daily.slice(0, 3), 2).size).toBe(0);
    expect(normalizeAnomalyThreshold('2.5')).toBe(2.5);
    expect(normalizeAnomalyThreshold('99')).toBe(3);
    expect(normalizeAnomalyThreshold(null)).toBe(3);
  });
});

describe('Overview rate table + marks', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.stubGlobal('requestAnimationFrame', (callback) => {
      callback(performance.now() + 1000);
      return 1;
    });
    vi.stubGlobal('cancelAnimationFrame', () => {});
  });

  const history = [
    { date: '2026-12-26', totalUsed: 10 * GB, subs: { a: { name: '甲机场', used: 10 * GB, total: 100 * GB } } },
    { date: '2026-12-27', totalUsed: 11 * GB, subs: { a: { name: '甲机场', used: 11 * GB, total: 100 * GB } } },
    { date: '2026-12-28', totalUsed: 12 * GB, subs: { a: { name: '甲机场', used: 12 * GB, total: 100 * GB } } },
    { date: '2026-12-29', totalUsed: 13 * GB, subs: { a: { name: '甲机场', used: 13 * GB, total: 100 * GB } } },
    // 12-30 重置到 1GB，当天用量按口径记 0
    { date: '2026-12-30', totalUsed: 1 * GB, subs: { a: { name: '甲机场', used: 1 * GB, total: 100 * GB } } },
  ];

  const periodUsage = {
    entryCount: 30,
    firstRecordAt: Date.now() - 30 * 3600000,
    lastRecordAt: Date.now(),
    ranges: [{
      key: 'today', label: '今日', total: 3 * GB, recordedHours: 10, expectedHours: 14,
      coveragePercent: 71, peakBucketKey: 'evening',
      buckets: [
        { key: 'night', label: '凌晨', range: '00:00–06:00', bytes: 0, share: 0, recordedHours: 6, hasData: true, dailyAverageBytes: 0 },
        { key: 'morning', label: '上午', range: '06:00–12:00', bytes: 1 * GB, share: 33.3, recordedHours: 6, hasData: true, dailyAverageBytes: 1 * GB },
        { key: 'afternoon', label: '下午', range: '12:00–18:00', bytes: 0, share: 0, recordedHours: 2, hasData: true, dailyAverageBytes: 0 },
        { key: 'evening', label: '晚上', range: '18:00–24:00', bytes: 2 * GB, share: 66.7, recordedHours: 0, hasData: false, dailyAverageBytes: null },
      ],
    }],
    hourly: {
      today: { key: 'today', label: '今日', date: '2026-12-30', total: 3 * GB, peakHour: 20, peakBytes: 2 * GB, hours: Array.from({ length: 24 }, (_, hour) => ({ hour, bytes: hour === 20 ? 2 * GB : 0, hasData: hour <= 20, recordedMinutes: 60 })) },
      yesterday: { key: 'yesterday', label: '昨日', date: '2026-12-29', total: 1 * GB, peakHour: 21, peakBytes: 1 * GB, hours: Array.from({ length: 24 }, (_, hour) => ({ hour, bytes: 0, hasData: true, recordedMinutes: 60 })) },
    },
    rates: {
      last1h: { bytesPerHour: 0.5 * GB, totalBytes: 0.5 * GB, recordedMinutes: 60, coveragePercent: 100, fromTs: Date.now() - 3600000, toTs: Date.now() },
      last3h: null,
      lastRecordAt: Date.now(),
    },
  };

  it('renders rate cards, peak hour, reset marker detail and threshold selector', async () => {
    const wrapper = mount(Overview, {
      props: {
        subscriptions: [{
          id: 'a', name: '甲机场', enabled: true, nodeCount: 10,
          userInfo: { upload: 0, download: 1 * GB, total: 100 * GB },
        }],
        history,
        periodUsage,
      },
    });

    const text = wrapper.text();
    expect(text).toContain('用量速率表');
    expect(text).toContain('最近 1 小时');
    expect(text).toContain('512.000 MB/小时');
    expect(text).toContain('数据积累中'); // 最近 3 小时无足够数据
    expect(text).toContain('今日峰值小时');
    expect(text).toContain('20 时');
    // 手机端：速率卡两列、峰值整行，大数字不许省略号截断
    const rateGrid = wrapper.findAll('div').find((d) => d.classes().includes('grid-cols-2') && d.classes().includes('sm:grid-cols-3'));
    expect(rateGrid).toBeTruthy();
    expect(wrapper.html()).toContain('col-span-2');
    const bigNumbers = wrapper.findAll('p').filter((el) => el.text().includes('512.000'));
    expect(bigNumbers.length).toBeGreaterThan(0);
    for (const el of bigNumbers) expect(el.classes()).not.toContain('truncate');
    // 折叠标题摘要手机端换行显示、不截断；标题不换行
    const summaries = wrapper.findAll('span').filter((el) => el.classes().includes('break-words') && el.classes().includes('text-right'));
    expect(summaries.length).toBeGreaterThanOrEqual(8);
    const forecastTitle = wrapper.findAll('span').find((el) => el.text() === '流量耗尽预测');
    expect(forecastTitle.classes()).toContain('whitespace-nowrap');
    // 最新一天是重置日，详情条注明机场名
    expect(text).toContain('甲机场 流量已重置');
    expect(wrapper.find('polygon').exists()).toBe(true);

    const select = wrapper.find('select[aria-label="用量异常阈值"]');
    expect(select.exists()).toBe(true);
    expect(select.element.value).toBe('3');
    await select.setValue('2.5');
    expect(localStorage.getItem('misubAnomalyThreshold')).toBe('2.5');
  });
});
