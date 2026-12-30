import { mount } from '@vue/test-utils';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import Overview from '../../src/components/features/Dashboard/Overview.vue';
import SubscriptionPanel from '../../src/components/subscriptions/SubscriptionPanel.vue';

const GB = 1024 ** 3;
const sub = {
  id: 'a',
  name: '机场A',
  enabled: true,
  nodeCount: 10,
  userInfo: { upload: 0, download: 10 * GB, total: 100 * GB },
};

describe('compact layout (首屏压缩 / 工具栏两行)', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.stubGlobal('requestAnimationFrame', (cb) => { cb(performance.now() + 1000); return 1; });
    vi.stubGlobal('cancelAnimationFrame', () => {});
  });

  it('overview keeps status, mode toggle and KPI strip inside the total card', () => {
    const wrapper = mount(Overview, {
      props: { subscriptions: [sub], history: [], periodUsage: null },
    });
    const text = wrapper.text();
    expect(text).toContain('个订阅全部正常');
    expect(text).toContain('仪表盘');
    expect(text).toContain('简洁');
    for (const label of ['订阅', '节点', '订阅组', '最近到期']) {
      expect(text).toContain(label);
    }
    // KPI 是四列横排小数字，不再是独立大卡网格
    expect(wrapper.find('.grid-cols-4').exists()).toBe(true);
    expect(wrapper.html()).not.toContain('lg:col-span-2');
    expect(wrapper.html()).not.toContain('lg:grid-cols-3');
    // 自定义布局入口仍可打开面板
    const customBtn = wrapper.findAll('button').find((b) => b.attributes('aria-label') === '自定义布局');
    expect(customBtn).toBeTruthy();
  });

  it('forecast shows years instead of huge day counts', () => {
    const bigSub = { ...sub, userInfo: { upload: 0, download: 10 * GB, total: 10000 * GB } };
    const history = Array.from({ length: 9 }, (_, i) => ({
      date: `2026-12-${22 + i}`,
      totalUsed: (i + 1) * GB,
      subs: { a: { name: '机场A', used: (i + 1) * GB, total: 10000 * GB } },
    }));
    const wrapper = mount(Overview, {
      props: { subscriptions: [bigSub], history, periodUsage: null },
    });
    expect(wrapper.text()).toContain('约 27 年');
    expect(wrapper.text()).not.toContain('9990 天');
  });

  it('shows last data update time from local report timestamps', () => {
    const now = Date.now();
    const fresh = { ...sub, id: 'a', lastLocalReportAt: now - 14 * 60000 };
    const stale = { ...sub, id: 'b', name: '机场B', lastLocalReportAt: now - 3 * 3600000 };
    const wrapper = mount(Overview, {
      props: { subscriptions: [fresh, stale], history: [], periodUsage: null },
    });
    const text = wrapper.text();
    expect(text).toContain('上次更新');
    expect(text).toContain('14 分钟前');
    expect(text).toContain('1 个订阅上报延迟');
  });

  it('home keeps core widgets, analysis page holds ranking to rate table', () => {
    const home = mount(Overview, {
      props: { subscriptions: [sub], history: [], periodUsage: null, page: 'home' },
    });
    const homeSections = home.findAll('div').filter((d) => d.isVisible());
    expect(home.text()).toContain('各订阅流量使用率');
    const analysis = mount(Overview, {
      props: { subscriptions: [sub], history: [], periodUsage: null, page: 'analysis' },
    });
    // v-show 隐藏的部件根节点带 display:none，按部件根节点查可见标题
    const visibleTitles = (wrapper) => {
      const grid = wrapper.findAll('div').find((d) =>
        [...d.element.children].filter((el) => el.querySelector(':scope > button')).length >= 8);
      const roots = grid ? [...grid.element.children] : [];
      return roots
        .filter((el) => el.style.display !== 'none')
        .map((el) => el.querySelector('span')?.textContent?.trim())
        .filter(Boolean);
    };
    expect(visibleTitles(home)).toContain('各订阅流量使用率');
    expect(visibleTitles(home)).not.toContain('订阅流量排行');
    expect(visibleTitles(home)).not.toContain('用量速率表');
    expect(visibleTitles(analysis)).toContain('订阅流量排行');
    expect(visibleTitles(analysis)).toContain('用量速率表');
    expect(visibleTitles(analysis)).toContain('流量耗尽预测');
    expect(visibleTitles(analysis)).not.toContain('各订阅流量使用率');
    expect(homeSections.length).toBeGreaterThan(0);
  });

  it('subscription toolbar puts add on row one and sort/page-size on row two', () => {
    const wrapper = mount(SubscriptionPanel, {
      props: {
        subscriptions: [sub],
        paginatedSubscriptions: [sub],
        currentPage: 1,
        totalPages: 1,
        itemsPerPage: 10,
        isSorting: false,
        sortMode: 'default',
      },
    });
    const html = wrapper.html();
    expect(html.indexOf('新增')).toBeLessThan(html.indexOf('默认排序'));
    expect(html).toContain('gap-4');
    expect(html).not.toContain('gap-5');
    const selects = wrapper.findAll('select');
    expect(selects).toHaveLength(2);
    expect(selects[0].attributes('aria-label')).toBe('排序方式');
    expect(selects[1].attributes('aria-label')).toBe('每页显示个数');
  });
});
