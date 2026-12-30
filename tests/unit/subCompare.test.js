import { mount } from '@vue/test-utils';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import Overview from '../../src/components/features/Dashboard/Overview.vue';
import { buildCompareSeries, dailyUsageBySubscription } from '../../src/lib/subCompare.js';

const GB = 1024 ** 3;

const history = [
  { date: '2026-12-26', totalUsed: 3 * GB, subs: { a: { name: '甲机场', used: 1 * GB }, b: { name: '乙机场', used: 2 * GB } } },
  { date: '2026-12-27', totalUsed: 5.5 * GB, subs: { a: { name: '甲机场', used: 2 * GB }, b: { name: '乙机场', used: 3.5 * GB } } },
  // 隔一天：差值取日均记在 12-29；丙机场新加入只建基线
  { date: '2026-12-29', totalUsed: 1006 * GB, subs: { a: { name: '甲机场', used: 4 * GB }, b: { name: '乙机场', used: 3.5 * GB }, c: { name: '丙机场', used: 999 * GB } } },
  // 甲机场流量重置：负差记 0；丙机场第二天起正常计用量
  { date: '2026-12-30', totalUsed: 1007.5 * GB, subs: { a: { name: '甲机场', used: 0.5 * GB }, b: { name: '乙机场', used: 4.5 * GB }, c: { name: '丙机场', used: 1000 * GB } } },
];

describe('sub compare series', () => {
  it('diffs per subscription, averages gaps, baselines new subs, excludes resets', () => {
    const byDate = dailyUsageBySubscription(history);
    expect(byDate.get('2026-12-27').get('a')).toBe(1 * GB);
    expect(byDate.get('2026-12-27').get('b')).toBe(1.5 * GB);
    // 12-27 -> 12-29 隔 2 天：甲 (4-2)/2=1GB/天，乙无增长
    expect(byDate.get('2026-12-29').get('a')).toBe(1 * GB);
    expect(byDate.get('2026-12-29').get('b')).toBe(0);
    // 丙 12-29 首次出现只建基线，存量 999GB 不算用量
    expect(byDate.get('2026-12-29').has('c')).toBe(false);
    expect(byDate.get('2026-12-30').get('c')).toBe(1 * GB);
    // 甲重置负差记 0，不出现负用量
    expect(byDate.get('2026-12-30').get('a')).toBe(0);
  });

  it('aligns two series with null for missing days and summarizes', () => {
    const result = buildCompareSeries(history, 'a', 'c', 7);
    expect(result.dates).toEqual(['2026-12-27', '2026-12-29', '2026-12-30']);
    expect(result.a).toEqual([1 * GB, 1 * GB, 0]);
    expect(result.b).toEqual([null, null, 1 * GB]);
    expect(result.summaryA).toEqual({ total: 2 * GB, coveredDays: 3, avgDaily: (2 * GB) / 3 });
    expect(result.summaryB).toEqual({ total: 1 * GB, coveredDays: 1, avgDaily: 1 * GB });
    expect(result.max).toBe(1 * GB);
  });

  it('limits to the requested window', () => {
    const many = Array.from({ length: 35 }, (_, i) => {
      const date = new Date(Date.UTC(2026, 10, 26 + i)).toISOString().slice(0, 10);
      return { date, subs: { a: { used: i * GB }, b: { used: i * 2 * GB } } };
    });
    expect(buildCompareSeries(many, 'a', 'b', 7).dates).toHaveLength(7);
    expect(buildCompareSeries(many, 'a', 'b', 30).dates).toHaveLength(30);
  });
});

describe('Overview sub compare + cf quota widgets', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.stubGlobal('requestAnimationFrame', (callback) => {
      callback(performance.now() + 1000);
      return 1;
    });
    vi.stubGlobal('cancelAnimationFrame', () => {});
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ success: true, configured: false, cached: null, limits: {}, resetAt: Date.now() }),
    })));
  });

  const sub = (id, name, usedGB, totalGB) => ({
    id,
    name,
    enabled: true,
    nodeCount: 10,
    userInfo: {
      upload: 0,
      download: usedGB * GB,
      total: totalGB * GB,
      expire: Math.floor(Date.now() / 1000) + 30 * 86400,
    },
  });

  it('renders compare section with default top-remaining pair and unconfigured quota state', async () => {
    const wrapper = mount(Overview, {
      props: {
        subscriptions: [sub('a', '甲机场', 0.5, 100), sub('b', '乙机场', 4.5, 200), sub('c', '丙机场', 1000, 2000)],
        history,
        periodUsage: null,
      },
    });
    await vi.waitFor(() => expect(wrapper.text()).toContain('还没配置查询令牌'));

    const text = wrapper.text();
    expect(text).toContain('双机场对比');
    expect(text).toContain('Cloudflare 额度');
    expect(text).toContain('CF_ANALYTICS_TOKEN');
    expect(text).toContain('CF_ACCOUNT_ID');
    // 默认按剩余流量取前二：丙（1000GB）与乙（195.5GB）
    const selects = wrapper.findAll('select');
    expect(selects).toHaveLength(2);
    expect(selects[0].element.value).toBe('c');
    expect(selects[1].element.value).toBe('b');
    expect(text).toContain('近7天共用');

    // 切换对比对象后记住选择
    await selects[0].setValue('a');
    expect(localStorage.getItem('misubCompareSubs')).toBe(JSON.stringify(['a', 'b']));
    expect(wrapper.findAll('select')[0].element.value).toBe('a');

    // 近30天切换
    const monthButton = wrapper.findAll('button').find((button) => button.text() === '近30天');
    await monthButton.trigger('click');
    expect(wrapper.text()).toContain('近30天共用');
  });

  it('registers new sections in layout customization', async () => {
    localStorage.setItem('overviewLayoutV1', JSON.stringify({
      order: ['usage', 'trend', 'periods', 'compare', 'ranking', 'heatmap', 'forecast'],
      hidden: [],
      trafficFirst: 'used',
    }));
    const wrapper = mount(Overview, {
      props: { subscriptions: [], history: [], periodUsage: null },
    });
    // 旧布局自动补上新部件
    expect(wrapper.text()).toContain('双机场对比');
    expect(wrapper.text()).toContain('Cloudflare 额度');
    const layoutButton = wrapper.findAll('button').find((button) => button.text().includes('自定义布局'));
    await layoutButton.trigger('click');
    expect(wrapper.text()).toContain('双机场对比');
    expect(wrapper.text()).toContain('Cloudflare 额度');
  });
});
