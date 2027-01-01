import { describe, expect, it } from 'vitest';
import { handleApiRequest } from '../../functions/modules/api-router.js';

const GB = 1024 ** 3;

function beijingDate(offsetDays) {
  const now = new Date(Date.now() + offsetDays * 86400000);
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(now);
}

function makeEnv() {
  const history = [
    {
      date: beijingDate(-1),
      totalUsed: 10 * GB,
      remaining: 100 * GB,
      subs: { a: { name: '甲机场', used: 10 * GB, total: 110 * GB } },
    },
    {
      date: beijingDate(0),
      totalUsed: 12 * GB,
      remaining: 98 * GB,
      updatedAt: Date.now(),
      subs: { a: { name: '甲机场', used: 12 * GB, total: 110 * GB } },
    },
  ];
  return {
    BRIEFING_TOKEN: 'briefing-test-token',
    TG_MISUB_TOKEN: 'tg-test-token',
    MISUB_KV: {
      get: async () => history,
    },
  };
}

async function call(env, headers = {}) {
  const request = new Request('https://misub.example/api/briefing_summary', { headers });
  const response = await handleApiRequest(request, env);
  return { status: response.status, body: await response.json() };
}

describe('briefing_summary token auth', () => {
  it('accepts BRIEFING_TOKEN', async () => {
    const { status, body } = await call(makeEnv(), { Authorization: 'Bearer briefing-test-token' });
    expect(status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.text).toContain('剩余 98 GB');
    expect(body.text).toContain('1. 甲机场 2.000 GB');
  });

  it('accepts TG_MISUB_TOKEN', async () => {
    const { status, body } = await call(makeEnv(), { Authorization: 'Bearer tg-test-token' });
    expect(status).toBe(200);
    expect(body.success).toBe(true);
  });

  it('rejects missing or wrong token', async () => {
    expect((await call(makeEnv())).status).toBe(401);
    expect((await call(makeEnv(), { Authorization: 'Bearer wrong-token' })).status).toBe(401);
  });
});
