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
});
