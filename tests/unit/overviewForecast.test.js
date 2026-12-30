import { mount } from '@vue/test-utils';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import Overview from '../../src/components/features/Dashboard/Overview.vue';

const GB = 1024 ** 3;
const sub = (id, name, usedGB) => ({
  id,
  name,
  enabled: true,
  nodeCount: 1,
  userInfo: { upload: 0, download: usedGB * GB, total: 100 * GB },
});

describe('Overview exhaustion forecast', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.stubGlobal('requestAnimationFrame', (callback) => {
      callback(performance.now() + 1000);
      return 1;
    });
    vi.stubGlobal('cancelAnimationFrame', () => {});
  });

  it('keeps new subscriptions and subscriptions missing from the latest snapshot', () => {
    const wrapper = mount(Overview, {
      props: {
        subscriptions: [
          sub('old', '旧订阅', 13),
          sub('new', '新订阅', 3),
          sub('single', '刚加入', 1),
        ],
        history: [
          {
            date: '2026-12-25',
            subs: { old: { used: 10 * GB } },
          },
          {
            date: '2026-12-27',
            subs: {
              old: { used: 12 * GB },
              new: { used: 1 * GB },
            },
          },
          {
            date: '2026-12-29',
            subs: {
              new: { used: 3 * GB },
              single: { used: 1 * GB },
            },
          },
        ],
        periodUsage: null,
      },
    });

    const text = wrapper.text();
    expect(text).toContain('旧订阅');
    expect(text).toContain('新订阅');
    expect(text).toContain('刚加入');
    expect(text).toContain('数据不足');
    expect(text).toContain('近 2 天');
  });

  it('shows forecast interval only for subscriptions with volatile daily usage', () => {
    const dates = ['2026-12-23', '2026-12-24', '2026-12-25', '2026-12-26', '2026-12-27', '2026-12-28', '2026-12-29'];
    const volatileUsed = [0, 1, 4, 5, 8, 9, 12]; // 每日 1,3,1,3,1,3 GB
    const stableUsed = [0, 2, 4, 6, 8, 10, 12]; // 每日恒定 2 GB
    const wrapper = mount(Overview, {
      props: {
        subscriptions: [sub('volatile', '波动订阅', 12), sub('stable', '平稳订阅', 12)],
        history: dates.map((date, i) => ({
          date,
          subs: {
            volatile: { used: volatileUsed[i] * GB },
            stable: { used: stableUsed[i] * GB },
          },
        })),
        periodUsage: null,
      },
    });

    const text = wrapper.text();
    expect(text).toContain('波动订阅');
    expect(text).toContain('平稳订阅');
    // 只有波动订阅显示区间行
    expect(text.match(/快的话/g)).toHaveLength(1);
    expect(text.match(/慢的话/g)).toHaveLength(1);
    expect(text).toContain('按近 7 天用量波动');
  });
});
