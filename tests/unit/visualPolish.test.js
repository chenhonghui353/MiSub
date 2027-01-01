import { mount } from '@vue/test-utils';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import Overview from '../../src/components/features/Dashboard/Overview.vue';
import Card from '../../src/components/ui/Card.vue';
import DashboardSkeleton from '../../src/components/layout/DashboardSkeleton.vue';
import { subAvatarInitial, subAvatarGradient, setSubColor, resetSubColor } from '../../src/lib/subColors.js';

const GB = 1024 ** 3;
const sub = {
  id: 'a',
  name: 'eternal',
  enabled: true,
  nodeCount: 10,
  userInfo: { upload: 0, download: 40 * GB, total: 100 * GB },
};
const history = Array.from({ length: 9 }, (_, i) => ({
  date: `2026-12-${22 + i}`,
  totalUsed: (i + 1) * GB,
  subs: { a: { name: 'eternal', used: (i + 1) * GB, total: 100 * GB } },
}));

describe('visual polish 1/2/3/5', () => {
  beforeEach(() => {
    localStorage.clear();
    resetSubColor(sub);
    vi.stubGlobal('requestAnimationFrame', (cb) => { cb(performance.now() + 1000); return 1; });
    vi.stubGlobal('cancelAnimationFrame', () => {});
  });

  it('avatar initial and gradient follow custom color or theme', () => {
    expect(subAvatarInitial('eternal')).toBe('E');
    expect(subAvatarInitial('宁宁2')).toBe('宁');
    expect(subAvatarInitial('[5t] 机场')).toBe('5');
    expect(subAvatarInitial('')).toBe('订');
    expect(subAvatarGradient('#e11d48')).toContain('#e11d48');
    expect(subAvatarGradient(null)).toContain('var(--color-teal-');
  });

  it('card renders avatar; custom color paints it', () => {
    const card = mount(Card, { props: { misub: sub, history } });
    const avatar = card.find('.sub-avatar');
    expect(avatar.exists()).toBe(true);
    expect(avatar.text()).toBe('E');
    expect(card.text()).toContain('eternal');
    setSubColor(sub, '#e11d48');
    const card2 = mount(Card, { props: { misub: sub, history } });
    expect(card2.find('.sub-avatar').attributes('style')).toContain('#e11d48');
  });

  it('overview renders wave, chart bars, tab panels and press feedback', () => {
    const wrapper = mount(Overview, {
      props: { subscriptions: [sub], history, periodUsage: null },
    });
    const wave = wrapper.find('.total-wave');
    expect(wave.exists()).toBe(true);
    // 已用 40% -> 波浪高度 40%
    expect(wave.attributes('style')).toContain('height: 40%');
    expect(wrapper.findAll('.total-wave-svg')).toHaveLength(2);
    expect(wrapper.findAll('.chart-bar').length).toBeGreaterThanOrEqual(3);
    expect(wrapper.findAll('.tab-panel').length).toBeGreaterThanOrEqual(5);
    expect(wrapper.findAll('.press-feedback').length).toBeGreaterThanOrEqual(5);
    // 平滑折线与渐变面积
    expect(wrapper.html()).toContain('trendAreaGrad');
    wrapper.unmount();
  });

  it('charts share unified axis/grid classes; today curve gains gridlines', () => {
    const hours = Array.from({ length: 24 }, (_, hour) => ({
      hour,
      bytes: hour === 20 ? 2 * GB : hour < 12 ? 0.1 * GB : 0,
      recordedMinutes: 60,
      hasData: hour < 12 || hour === 20,
    }));
    const bucket = (key, label) => ({ key, label, range: '', bytes: GB, share: 25, hasData: true, recordedHours: 6, dailyAverageBytes: GB });
    const wrapper = mount(Overview, {
      props: {
        subscriptions: [sub],
        history,
        periodUsage: {
          entryCount: 40,
          firstRecordAt: Date.now() - 48 * 3600 * 1000,
          lastRecordAt: Date.now(),
          ranges: [{
            key: 'today', label: '今日', total: 4 * GB, recordedHours: 24, coveragePercent: 100,
            peakBucketKey: 'night',
            buckets: [bucket('night', '凌晨'), bucket('morning', '上午'), bucket('afternoon', '下午'), bucket('evening', '晚上')],
          }],
          todayCurve: { date: '2026-12-30', totalBytes: 3 * GB, recordedMinutes: 780, peakHour: 20, peakBytes: 2 * GB, hours },
          rates: { last1h: null, last3h: null, lastRecordAt: Date.now() },
        },
      },
    });
    // 每日用量图 2 条网格 + 今日曲线 2 条网格，基线各 1 条，轴标签统一类名
    expect(wrapper.findAll('.chart-grid-line')).toHaveLength(4);
    expect(wrapper.findAll('.chart-baseline')).toHaveLength(2);
    expect(wrapper.findAll('.chart-axis-label').length).toBeGreaterThanOrEqual(10);
    expect(wrapper.findAll('.chart-avg-line')).toHaveLength(1);
    // 两端日期标签向内对齐，窄屏不截断
    const anchors = wrapper.findAll('.chart-axis-label').map((el) => el.attributes('text-anchor'));
    expect(anchors).toContain('start');
    expect(anchors).toContain('end');
    wrapper.unmount();
  });

  it('skeleton matches total card + list shape with shimmer blocks', () => {
    const wrapper = mount(DashboardSkeleton);
    expect(wrapper.find('[aria-busy="true"]').exists()).toBe(true);
    expect(wrapper.findAll('.skeleton-block').length).toBeGreaterThanOrEqual(15);
  });
});
