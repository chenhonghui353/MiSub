import { mount } from '@vue/test-utils';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import Overview from '../../src/components/features/Dashboard/Overview.vue';

const bucket = (key, label, range, bytes, share) => ({
  key,
  label,
  range,
  bytes,
  share,
  recordedHours: 6,
  hasData: true,
  dailyAverageBytes: bytes,
});

const range = (key, label, total, multiplier = 1) => ({
  key,
  label,
  total,
  recordedHours: 24,
  expectedHours: 24,
  coveragePercent: 100,
  peakBucketKey: 'evening',
  buckets: [
    bucket('night', '凌晨', '00:00–06:00', 1 * 1024 ** 3 * multiplier, 10),
    bucket('morning', '上午', '06:00–12:00', 2 * 1024 ** 3 * multiplier, 20),
    bucket('afternoon', '下午', '12:00–18:00', 3 * 1024 ** 3 * multiplier, 30),
    bucket('evening', '晚上', '18:00–24:00', 4 * 1024 ** 3 * multiplier, 40),
  ],
});

describe('Overview period usage', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.stubGlobal('requestAnimationFrame', (callback) => {
      callback(performance.now() + 1000);
      return 1;
    });
    vi.stubGlobal('cancelAnimationFrame', () => {});
  });

  it('renders four periods and switches ranges', async () => {
    const wrapper = mount(Overview, {
      props: {
        subscriptions: [],
        history: [],
        periodUsage: {
          entryCount: 25,
          firstRecordAt: Date.now() - 24 * 60 * 60 * 1000,
          lastRecordAt: Date.now(),
          ranges: [
            range('today', '今日', 10 * 1024 ** 3),
            range('yesterday', '昨日', 20 * 1024 ** 3, 2),
            range('last7', '近7天', 70 * 1024 ** 3, 7),
            range('last30', '近30天', 300 * 1024 ** 3, 30),
          ],
        },
      },
    });

    expect(wrapper.text()).toContain('时段流量消耗');
    expect(wrapper.text()).toContain('凌晨');
    expect(wrapper.text()).toContain('上午');
    expect(wrapper.text()).toContain('下午');
    expect(wrapper.text()).toContain('晚上');
    expect(wrapper.text()).toContain('今日共消耗');
    expect(wrapper.text()).toContain('10.000 GB');

    const yesterdayButton = wrapper.findAll('button').find((button) => button.text() === '昨日');
    await yesterdayButton.trigger('click');

    expect(wrapper.text()).toContain('昨日共消耗');
    expect(wrapper.text()).toContain('20.000 GB');
    expect(localStorage.getItem('misubPeriodRange')).toBe('yesterday');
  });

  it('renders typical-day curve instead of 24 hourly bars', async () => {
    const hours = Array.from({ length: 24 }, (_, hour) => ({
      hour,
      avgBytes: hour === 20 ? 2 * 1024 ** 3 : hour < 12 ? 0.1 * 1024 ** 3 : 0,
      totalBytes: hour === 20 ? 6 * 1024 ** 3 : 0,
      sampleDays: hour < 12 || hour === 20 ? 3 : 0,
      recordedMinutes: 180,
      hasData: hour < 12 || hour === 20,
    }));
    const wrapper = mount(Overview, {
      props: {
        subscriptions: [],
        history: [],
        periodUsage: {
          entryCount: 40,
          firstRecordAt: Date.now() - 48 * 60 * 60 * 1000,
          lastRecordAt: Date.now(),
          ranges: [range('today', '今日', 10 * 1024 ** 3)],
          typicalDay: {
            days: 7, startDate: '2026-12-24', endDate: '2026-12-30',
            sampleDays: 3, peakHour: 20, peakAvgBytes: 2 * 1024 ** 3, hours,
          },
          todayPeak: { date: '2026-12-30', peakHour: 12, peakBytes: 430 * 1024 ** 2 },
          rates: { last1h: null, last3h: null, lastRecordAt: Date.now() },
        },
      },
    });

    expect(wrapper.text()).toContain('典型日用量曲线');
    expect(wrapper.text()).toContain('通常 20 时最忙');
    expect(wrapper.text()).toContain('样本 3 天');
    expect(wrapper.text()).not.toContain('24 小时用量');
    expect(wrapper.find('.hourly-bars').exists()).toBe(false);
    // 速率表今日峰值仍显示（后端 todayPeak）
    expect(wrapper.text()).toContain('今日峰值小时');
    expect(wrapper.text()).toContain('12 时');
    const rangeButton = wrapper.findAll('button').find((button) => button.text() === '今日');
    expect(rangeButton.classes()).toContain('min-w-0');
    expect(rangeButton.classes()).toContain('flex-1');
  });

  it('shows accumulating state when typical-day samples are insufficient', () => {
    const wrapper = mount(Overview, {
      props: {
        subscriptions: [],
        history: [],
        periodUsage: {
          entryCount: 3,
          ranges: [range('today', '今日', 1024 ** 3)],
          typicalDay: {
            days: 7, sampleDays: 1, peakHour: 9, peakAvgBytes: 100,
            hours: Array.from({ length: 24 }, (_, hour) => ({
              hour, avgBytes: 0, totalBytes: 0, sampleDays: 0, recordedMinutes: 0, hasData: false,
            })),
          },
          todayPeak: { peakHour: null, peakBytes: 0 },
          rates: { last1h: null, last3h: null, lastRecordAt: null },
        },
      },
    });
    expect(wrapper.text()).toContain('典型日用量曲线');
    expect(wrapper.text()).toContain('数据积累中');
  });
});
