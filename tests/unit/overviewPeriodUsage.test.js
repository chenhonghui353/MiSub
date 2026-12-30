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

  it('renders 24 hourly bars for today and yesterday with peak label', async () => {
    const hours = (peakHour, peakGB) => Array.from({ length: 24 }, (_, hour) => ({
      hour,
      bytes: hour === peakHour ? peakGB * 1024 ** 3 : hour < 12 ? 0.1 * 1024 ** 3 : 0,
      hasData: hour < 12 || hour === peakHour,
      recordedMinutes: 60,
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
          hourly: {
            today: { key: 'today', label: '今日', date: '2026-12-30', total: 3 * 1024 ** 3, peakHour: 20, peakBytes: 2 * 1024 ** 3, hours: hours(20, 2) },
            yesterday: { key: 'yesterday', label: '昨日', date: '2026-12-29', total: 4 * 1024 ** 3, peakHour: 21, peakBytes: 3 * 1024 ** 3, hours: hours(21, 3) },
          },
        },
      },
    });

    expect(wrapper.text()).toContain('24 小时用量');
    expect(wrapper.text()).toContain('今日峰值 20 时');
    expect(wrapper.text()).toContain('2.000 GB');
    // 默认详情为今日峰值小时
    expect(wrapper.text()).toContain('20 时');
    const hourButtons = wrapper.findAll('button').filter((button) => button.attributes('title')?.includes('时：今日'));
    expect(hourButtons).toHaveLength(24);
    // 手机端不溢出：24 组柱容器与按钮都可收缩，范围切换按钮等分宽度
    const bars = wrapper.find('.hourly-bars');
    expect(bars.classes()).toContain('w-full');
    expect(bars.classes()).toContain('min-w-0');
    for (const button of hourButtons) {
      expect(button.classes()).toContain('min-w-0');
      expect(button.classes()).toContain('flex-1');
    }
    const rangeButton = wrapper.findAll('button').find((button) => button.text() === '今日');
    expect(rangeButton.classes()).toContain('min-w-0');
    expect(rangeButton.classes()).toContain('flex-1');
    await hourButtons[21].trigger('click');
    expect(wrapper.text()).toContain('21 时');
    expect(wrapper.text()).toContain('3.000 GB');
  });
});
