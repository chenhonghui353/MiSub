import { mount } from '@vue/test-utils';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import Overview from '../../src/components/features/Dashboard/Overview.vue';
import Card from '../../src/components/ui/Card.vue';
import { buildForecastPoints } from '../../src/lib/trendForecast.js';
import { remainingTitle } from '../../src/lib/pageTitle.js';
import { getSubColor, resetSubColor, setSubColor } from '../../src/lib/subColors.js';

const GB = 1024 ** 3;
const sub = {
  id: 'a',
  name: '机场A',
  enabled: true,
  nodeCount: 10,
  userInfo: { upload: 0, download: 10 * GB, total: 100 * GB },
};
const history = Array.from({ length: 9 }, (_, i) => ({
  date: `2026-12-${22 + i}`,
  totalUsed: (i + 1) * GB,
  subs: { a: { name: '机场A', used: (i + 1) * GB, total: 100 * GB } },
}));

describe('trend forecast extension', () => {
  it('builds 7 forecast days at average, none when insufficient', () => {
    const daily = history.slice(1).map((h) => ({ date: h.date, bytes: GB }));
    const points = buildForecastPoints(daily, GB);
    expect(points).toHaveLength(7);
    expect(points[0]).toMatchObject({ date: '2026-12-31', bytes: GB, isForecast: true });
    expect(points[6].date).toBe('2027-01-06');
    expect(buildForecastPoints(daily.slice(0, 2), GB)).toEqual([]);
    expect(buildForecastPoints(daily, 0)).toEqual([]);
  });
});

describe('page title', () => {
  it('formats remaining with 1024 base and 3 decimals', () => {
    expect(remainingTitle(18.049 * 1024 ** 4)).toBe('剩余 18.049 TB · MiSub');
    expect(remainingTitle(0, false)).toBe('MISUB');
  });
});

describe('sub colors', () => {
  beforeEach(() => {
    localStorage.clear();
    resetSubColor(sub);
    vi.stubGlobal('requestAnimationFrame', (cb) => { cb(performance.now() + 1000); return 1; });
    vi.stubGlobal('cancelAnimationFrame', () => {});
    document.title = 'MISUB';
  });

  it('stores, applies and resets a custom color', async () => {
    expect(getSubColor(sub, '#111111')).toBe('#111111'); // 未选时默认不变
    setSubColor(sub, '#0284c7');
    expect(getSubColor(sub)).toBe('#0284c7');
    expect(JSON.parse(localStorage.getItem('misubSubColors'))).toEqual({ a: '#0284c7' });

    const wrapper = mount(Overview, {
      props: { subscriptions: [sub], history, periodUsage: null },
    });
    // 使用率条与排行条都用专属色
    const colored = wrapper.findAll('div').filter(
      (d) => /rgb\(2,\s*132,\s*199\)|#0284c7/i.test(d.attributes('style') || ''),
    );
    expect(colored.length).toBeGreaterThanOrEqual(2);
    // 标签页标题显示剩余（90 GB）
    expect(document.title).toBe('剩余 90.000 GB · MiSub');
    wrapper.unmount();
    expect(document.title).toBe('MISUB');

    const card = mount(Card, { props: { misub: sub, history } });
    const detailButton = card.findAll('button').find((b) => b.text().includes('近7天用量'));
    await detailButton.trigger('click');
    expect(card.text()).toContain('专属颜色');
    const rose = card.findAll('button').find((b) => b.attributes('aria-label') === '设为玫红');
    await rose.trigger('click');
    expect(getSubColor(sub)).toBe('#e11d48');
    const reset = card.findAll('button').find((b) => b.text() === '恢复默认');
    await reset.trigger('click');
    expect(getSubColor(sub)).toBeNull();
  });

  it('renders dashed forecast extension with selectable forecast points', async () => {
    const wrapper = mount(Overview, {
      props: { subscriptions: [sub], history, periodUsage: null },
    });
    expect(wrapper.text()).toContain('虚线为未来 7 天预测用量');
    expect(wrapper.text()).toContain('预测 1.000 GB');
    const forecastTitles = wrapper.findAll('title').filter((t) => t.text().includes('预测用量'));
    expect(forecastTitles).toHaveLength(7);
    const dashed = wrapper.findAll('polyline').filter(
      (p) => p.attributes('stroke-dasharray') === '5 4',
    );
    expect(dashed.length).toBeGreaterThanOrEqual(1);
    wrapper.unmount();
  });
});
