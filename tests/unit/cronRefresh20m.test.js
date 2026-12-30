import { describe, expect, it } from 'vitest';
import { resolveCronMode } from '../../functions/modules/notifications.js';
import {
  KV_KEY_TRAFFIC_HISTORY,
  recordDailyTrafficSnapshot,
} from '../../functions/modules/traffic-history.js';

describe('cron 20-minute refresh', () => {
  it('routes 00:10 to daily, :10 to hourly, :30/:50 to light', () => {
    expect(resolveCronMode({ hour: 0, minute: 10 })).toBe('daily');
    expect(resolveCronMode({ hour: 0, minute: 30 })).toBe('light');
    expect(resolveCronMode({ hour: 0, minute: 50 })).toBe('light');
    expect(resolveCronMode({ hour: 16, minute: 10 })).toBe('hourly');
    expect(resolveCronMode({ hour: 16, minute: 30 })).toBe('light');
    expect(resolveCronMode({ hour: 16, minute: 50 })).toBe('light');
    expect(resolveCronMode({ hour: 23, minute: 50 })).toBe('light');
  });

  it('daily snapshot overwrites the same Beijing date on each 20m run', async () => {
    const store = new Map();
    const env = {
      MISUB_KV: {
        get: async (key) => store.get(key) ?? null,
        put: async (key, value) => store.set(key, JSON.parse(value)),
      },
    };
    const at = (hour, minute) => Date.UTC(2026, 11, 30, hour - 8, minute);
    await recordDailyTrafficSnapshot(env, {
      timestamp: at(16, 10), totalUsed: 100, total: 1000, remaining: 900, subs: {},
    });
    const history = await recordDailyTrafficSnapshot(env, {
      timestamp: at(16, 30), totalUsed: 130, total: 1000, remaining: 870, subs: {},
    });
    expect(history).toHaveLength(1);
    expect(history[0].date).toBe('2026-12-30');
    expect(history[0].totalUsed).toBe(130);
    expect(store.get(KV_KEY_TRAFFIC_HISTORY)[0].totalUsed).toBe(130);
  });
});
