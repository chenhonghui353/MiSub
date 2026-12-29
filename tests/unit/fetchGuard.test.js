import { describe, expect, it, vi } from 'vitest';
import {
  FetchGuard,
  FETCH_GUARD_MAX_FAILURES,
  KV_KEY_FETCH_GUARD,
  hashSubscriptionUrl,
  parseUserInfoHeader,
  countNodesInText,
  fetchSubscriptionInfo,
} from '../../functions/modules/fetch-guard.js';

const URL_A = 'https://example.com/sub?token=aaa';
const URL_B = 'https://example.com/sub?token=bbb';

function fakeEnv(initial = null) {
  const store = new Map();
  if (initial) store.set(KV_KEY_FETCH_GUARD, JSON.stringify(initial));
  return {
    store,
    MISUB_KV: {
      get: vi.fn(async (key) => {
        const v = store.get(key);
        return v ? JSON.parse(v) : null;
      }),
      put: vi.fn(async (key, value) => { store.set(key, value); }),
    },
  };
}

describe('fetch guard circuit breaker', () => {
  it('blocks after 3 consecutive failures', async () => {
    const guard = await new FetchGuard(fakeEnv()).load();
    const hash = await hashSubscriptionUrl(URL_A);
    expect(guard.isBlocked(hash)).toBe(false);
    guard.recordFailure(hash, new Error('HTTP 403'));
    guard.recordFailure(hash, new Error('HTTP 403'));
    expect(guard.isBlocked(hash)).toBe(false);
    guard.recordFailure(hash, new Error('HTTP 403'));
    expect(guard.failuresOf(hash)).toBe(FETCH_GUARD_MAX_FAILURES);
    expect(guard.isBlocked(hash)).toBe(true);
  });

  it('success clears the failure count', async () => {
    const guard = await new FetchGuard(fakeEnv()).load();
    const hash = await hashSubscriptionUrl(URL_A);
    guard.recordFailure(hash, new Error('x'));
    guard.recordFailure(hash, new Error('x'));
    guard.recordFailure(hash, new Error('x'));
    expect(guard.isBlocked(hash)).toBe(true);
    guard.recordSuccess(hash);
    expect(guard.failuresOf(hash)).toBe(0);
    expect(guard.isBlocked(hash)).toBe(false);
  });

  it('force bypasses the breaker but failure keeps it blocked', async () => {
    const guard = await new FetchGuard(fakeEnv()).load();
    const hash = await hashSubscriptionUrl(URL_A);
    for (let i = 0; i < 3; i++) guard.recordFailure(hash, new Error('x'));
    expect(guard.isBlocked(hash)).toBe(true);
    expect(guard.isBlocked(hash, { force: true })).toBe(false);
    // force 重试又失败：继续计数，保持熔断
    guard.recordFailure(hash, new Error('x'));
    expect(guard.failuresOf(hash)).toBe(4);
    expect(guard.isBlocked(hash)).toBe(true);
  });

  it('different URLs count independently and URL itself is not stored', async () => {
    const env = fakeEnv();
    const guard = await new FetchGuard(env).load();
    const hashA = await hashSubscriptionUrl(URL_A);
    const hashB = await hashSubscriptionUrl(URL_B);
    expect(hashA).not.toBe(hashB);
    for (let i = 0; i < 3; i++) guard.recordFailure(hashA, new Error('x'));
    expect(guard.isBlocked(hashA)).toBe(true);
    expect(guard.isBlocked(hashB)).toBe(false);
    await guard.save();
    const stored = env.store.get(KV_KEY_FETCH_GUARD);
    expect(stored).toContain(hashA);
    expect(stored).not.toContain('example.com');
    expect(stored).not.toContain('token');
  });

  it('save writes KV only once and only when counts changed', async () => {
    const env = fakeEnv();
    const guard = await new FetchGuard(env).load();
    await guard.save();
    expect(env.MISUB_KV.put).not.toHaveBeenCalled();
    const hashA = await hashSubscriptionUrl(URL_A);
    const hashB = await hashSubscriptionUrl(URL_B);
    guard.recordFailure(hashA, new Error('x'));
    guard.recordFailure(hashB, new Error('x'));
    guard.recordSuccess(hashB);
    await guard.save();
    expect(env.MISUB_KV.put).toHaveBeenCalledTimes(1);
    await guard.save();
    expect(env.MISUB_KV.put).toHaveBeenCalledTimes(1);
  });

  it('loads persisted state from KV', async () => {
    const hash = await hashSubscriptionUrl(URL_A);
    const env = fakeEnv({ [hash]: { failures: 3, lastFailureAt: new Date().toISOString(), lastError: 'HTTP 403' } });
    const guard = await new FetchGuard(env).load();
    expect(guard.isBlocked(hash)).toBe(true);
    expect(guard.isBlocked(hash, { force: true })).toBe(false);
  });
});

describe('subscription fetch merging', () => {
  it('parses userinfo header', () => {
    expect(parseUserInfoHeader('upload=1; download=2; total=100; expire=123'))
      .toEqual({ upload: 1, download: 2, total: 100, expire: 123 });
    expect(parseUserInfoHeader(null)).toBeNull();
    expect(parseUserInfoHeader('')).toBeNull();
  });

  it('counts nodes in clash yaml and base64 lists', () => {
    const yaml = 'proxies:\n  - {name: HK1, type: ss, server: a.com, port: 443, cipher: aes-256-gcm, password: x}\n  - {name: JP1, type: trojan, server: b.com, port: 443, password: y}\nproxy-groups: []\n';
    expect(countNodesInText(yaml)).toBe(2);
    const list = btoa('ss://aaa@a.com:443#HK1\ntrojan://bbb@b.com:443#JP1\n');
    expect(countNodesInText(list)).toBe(2);
    expect(countNodesInText('')).toBe(0);
    expect(countNodesInText('403 forbidden')).toBe(0);
  });

  it('fetches once when primary response has userinfo and nodes', async () => {
    const yaml = 'proxies:\n  - {name: HK1, type: ss, server: a.com, port: 443, cipher: aes-256-gcm, password: x}\n';
    const fetchMock = vi.fn(async () => new Response(yaml, {
      status: 200,
      headers: { 'subscription-userinfo': 'upload=1; download=2; total=100' },
    }));
    vi.stubGlobal('fetch', fetchMock);
    const result = await fetchSubscriptionInfo(URL_A);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result.success).toBe(true);
    expect(result.count).toBe(1);
    expect(result.userInfo.total).toBe(100);
    vi.unstubAllGlobals();
  });

  it('supplemental fetch only when an item is missing', async () => {
    const list = btoa('ss://aaa@a.com:443#HK1\n');
    const fetchMock = vi.fn(async (req) => {
      const ua = req.headers.get('User-Agent');
      if (ua.includes('clash')) {
        return new Response(list, { status: 200 }); // 有节点、无流量头
      }
      return new Response(list, {
        status: 200,
        headers: { 'subscription-userinfo': 'upload=0; download=5; total=50' },
      });
    });
    vi.stubGlobal('fetch', fetchMock);
    const result = await fetchSubscriptionInfo(URL_A);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(result.success).toBe(true);
    expect(result.count).toBe(1);
    expect(result.userInfo.total).toBe(50);
    vi.unstubAllGlobals();
  });

  it('treats 403 and empty 200 as failure', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('forbidden', { status: 403 })));
    let result = await fetchSubscriptionInfo(URL_A);
    expect(result.success).toBe(false);
    expect(result.errorType).toBe('server');
    vi.stubGlobal('fetch', vi.fn(async () => new Response('limited', { status: 200 })));
    result = await fetchSubscriptionInfo(URL_A);
    expect(result.success).toBe(false);
    vi.unstubAllGlobals();
  });
});
