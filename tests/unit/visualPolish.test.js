import { mount } from '@vue/test-utils';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import Overview from '../../src/components/features/Dashboard/Overview.vue';
import Card from '../../src/components/ui/Card.vue';
import DashboardSkeleton from '../../src/components/layout/DashboardSkeleton.vue';
import { subAvatarInitial, subAvatarGradient, setSubColor, resetSubColor } from '../../src/lib/subColors.js';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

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

describe('title icons / bar endpoint dot / peak profile tab', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.stubGlobal('requestAnimationFrame', (cb) => { cb(performance.now() + 1000); return 1; });
    vi.stubGlobal('cancelAnimationFrame', () => {});
  });

  it('section titles carry unified 16px line icons', () => {
    const wrapper = mount(Overview, { props: { subscriptions: [sub], history, periodUsage: null, page: 'analysis' } });
    const icons = wrapper.findAll('.card-title-icon');
    expect(icons.length).toBeGreaterThanOrEqual(3);
    expect(icons[0].classes()).toContain('h-4');
    expect(icons[0].classes()).toContain('w-4');
    expect(icons[0].attributes('stroke')).toBe('currentColor');
    wrapper.unmount();
  });

  it('peak profile tab renders 24 columns, peak and night share', async () => {
    const hours = Array.from({ length: 24 }, (_, hour) => ({
      hour,
      totalBytes: hour === 20 ? 40 * GB : GB,
      avgBytes: hour === 20 ? 4 * GB : hour === 2 ? 0.5 * GB : 0.2 * GB,
      recordedMinutes: 600,
      share: hour === 20 ? 30 : 3,
    }));
    const wrapper = mount(Overview, {
      props: {
        subscriptions: [sub], history, page: 'analysis',
        periodUsage: {
          entryCount: 200, ranges: [], rates: { last1h: null, last3h: null, last6h: null, perSub: [] },
          todayPeak: { peakHour: 20, peakBytes: GB },
          peakProfile: { days: 10, sufficient: true, totalBytes: 60 * GB, nightBytes: 6 * GB, nightShare: 10, peakHour: 20, peakAvgBytes: 4 * GB, hours },
        },
      },
    });
    const tab = wrapper.findAll('button').find((b) => b.text() === '高峰时段');
    expect(tab).toBeTruthy();
    await tab.trigger('click');
    expect(wrapper.findAll('.peak-col')).toHaveLength(24);
    const panel = wrapper.find('.peak-profile');
    expect(panel.text()).toContain('最忙');
    expect(panel.text()).toContain('20 时');
    expect(panel.text()).toContain('深夜 0–5 时占');
    expect(panel.text()).toContain('10.0%');
    // 默认详情显示最忙时段：20 时柱子描边、横轴 20 标签加粗，三者同列
    const axisLabels = () => wrapper.findAll('.peak-axis > span');
    expect(axisLabels()).toHaveLength(24);
    expect(axisLabels()[20].text()).toBe('20');
    expect(axisLabels()[20].classes()).toContain('font-bold');
    expect(wrapper.findAll('.peak-col')[20].find('span').classes()).toContain('ring-2');
    // 点第 8 根柱（7 时，非抽稀标签位）：详情、描边柱、横轴标签必须同为 7 时
    await wrapper.findAll('.peak-col')[7].trigger('click');
    expect(panel.text()).toContain('7 时');
    expect(axisLabels()[7].text()).toBe('7');
    expect(axisLabels()[7].classes()).toContain('font-bold');
    expect(axisLabels()[20].classes()).not.toContain('font-bold');
    expect(wrapper.findAll('.peak-col')[7].find('span').classes()).toContain('ring-2');
    expect(wrapper.findAll('.peak-col')[20].find('span').classes()).not.toContain('ring-2');
    wrapper.unmount();
  });

  it('local report status line is full-width and not truncated', () => {
    const localSub = {
      ...sub, id: 'local1', name: '宁宁', sourceType: 'local',
      lastLocalReportAt: Date.now() - 12 * 60000,
    };
    const wrapper = mount(Card, { props: { misub: localSub, history } });
    const status = wrapper.find('.local-report-status');
    expect(status.exists()).toBe(true);
    expect(status.text()).toContain('本地上报 · 12 分钟前上报');
    expect(status.classes()).not.toContain('truncate');
    expect(status.classes()).toContain('whitespace-nowrap');
    // 独占整行：父级是卡片根节点，不在卡头 flex 行里与徽标/按钮抢宽
    expect(status.element.parentElement).toBe(wrapper.element);
    wrapper.unmount();
  });

  it('peak columns can shrink below mobile button min-width (axis alignment regression)', async () => {
    // 移动端全局 button{min-width:44px} 为无层 CSS，会盖掉 Tailwind @layer 的 .min-w-0，
    // 24 柱溢出与横轴错位；main.css 必须有无层 .peak-col{min-width:0} 压回
    const css = readFileSync(join(process.cwd(), 'src/assets/main.css'), 'utf8');
    expect(css).toMatch(/\.peak-col\s*\{\s*min-width:\s*0;?\s*\}/);
  });

  it('peak profile shows accumulation hint when data insufficient', async () => {
    const wrapper = mount(Overview, {
      props: {
        subscriptions: [sub], history, page: 'analysis',
        periodUsage: {
          entryCount: 10, ranges: [], rates: { last1h: null, last3h: null, last6h: null, perSub: [] },
          todayPeak: { peakHour: null, peakBytes: 0 },
          peakProfile: { days: 2, sufficient: false, totalBytes: 0, nightBytes: 0, nightShare: 0, peakHour: null, peakAvgBytes: 0, hours: [] },
        },
      },
    });
    const tab = wrapper.findAll('button').find((b) => b.text() === '高峰时段');
    await tab.trigger('click');
    expect(wrapper.find('.peak-profile').text()).toContain('至少 3 天');
    expect(wrapper.findAll('.peak-col')).toHaveLength(0);
    wrapper.unmount();
  });
});
