import { describe, expect, it, vi } from 'vitest';
import {
  buildQuotaResult,
  handleCfQuotaRequest,
  nextQuotaResetAt,
  parseKvOperations,
  utcDateKey,
} from '../../functions/modules/cf-quota.js';

const mockPayload = {
  data: {
    viewer: {
      accounts: [{
        kvOperationsAdaptiveGroups: [
          { sum: { requests: 1200 }, dimensions: { date: '2026-12-30', actionType: 'read' } },
          { sum: { requests: 253 }, dimensions: { date: '2026-12-30', actionType: 'read' } },
          { sum: { requests: 240 }, dimensions: { date: '2026-12-30', actionType: 'write' } },
          { sum: { requests: 8 }, dimensions: { date: '2026-12-30', actionType: 'delete' } },
          { sum: { requests: 3 }, dimensions: { date: '2026-12-30', actionType: 'unknown' } },
        ],
      }],
    },
  },
};

const mockKv = (initial = {}) => {
  const store = new Map(Object.entries(initial));
  return {
    store,
    get: vi.fn(async (key) => store.get(key) ?? null),
    put: vi.fn(async (key, value) => store.set(key, JSON.parse(value))),
  };
};

describe('cf quota parsing', () => {
  it('sums operations by actionType and ignores unknown types', () => {
    expect(parseKvOperations(mockPayload)).toEqual({
      read: 1453,
      write: 240,
      delete: 8,
      list: 0,
    });
    expect(parseKvOperations({})).toBeNull();
    expect(parseKvOperations(null)).toBeNull();
  });

  it('computes percentages against free limits and next UTC reset', () => {
    const ts = Date.UTC(2026, 11, 30, 6, 19); // 北京时间 14:19
    const result = buildQuotaResult({ read: 1453, write: 240, delete: 8, list: 0 }, ts);
    expect(result.date).toBe('2026-12-30');
    expect(result.operations.read).toEqual({ used: 1453, limit: 100000, percent: 1.5 });
    expect(result.operations.write).toEqual({ used: 240, limit: 1000, percent: 24 });
    expect(result.operations.list.percent).toBe(0);
    // 次日 00:00 UTC = 北京时间次日 08:00
    expect(result.resetAt).toBe(Date.UTC(2026, 11, 31, 0, 0));
    expect(utcDateKey(Date.UTC(2026, 11, 30, 16, 30))).toBe('2026-12-30');
    expect(nextQuotaResetAt(Date.UTC(2026, 11, 31, 23, 59))).toBe(Date.UTC(2027, 0, 1, 0, 0));
  });
});

describe('cf quota endpoint', () => {
  it('returns cache with one KV read and no upstream query when not refreshing', async () => {
    const cached = buildQuotaResult({ read: 10, write: 5, delete: 0, list: 0 }, Date.now());
    const kv = mockKv({ cf_quota_cache_v1: cached });
    const fetchImpl = vi.fn();
    const res = await handleCfQuotaRequest(
      new Request('https://misub.example/api/cf_quota'),
      { MISUB_KV: kv },
      fetchImpl,
    );
    const data = await res.json();
    expect(data.configured).toBe(false);
    expect(data.cached.operations.write.used).toBe(5);
    expect(kv.get).toHaveBeenCalledTimes(1);
    expect(kv.put).not.toHaveBeenCalled();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('refresh without token returns unconfigured and writes nothing', async () => {
    const kv = mockKv();
    const fetchImpl = vi.fn();
    const res = await handleCfQuotaRequest(
      new Request('https://misub.example/api/cf_quota?refresh=1'),
      { MISUB_KV: kv },
      fetchImpl,
    );
    const data = await res.json();
    expect(data.configured).toBe(false);
    expect(kv.put).not.toHaveBeenCalled();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('refresh with token queries GraphQL once and caches with exactly one write', async () => {
    const kv = mockKv();
    const fetchImpl = vi.fn(async (url, options) => {
      expect(url).toBe('https://api.cloudflare.com/client/v4/graphql');
      expect(options.headers.Authorization).toBe('Bearer test-token');
      const body = JSON.parse(options.body);
      expect(body.query).toContain('kvOperationsAdaptiveGroups');
      expect(body.variables.accountTag).toBe('test-account');
      expect(body.variables.start).toBe(body.variables.end);
      return { ok: true, status: 200, json: async () => mockPayload };
    });
    const res = await handleCfQuotaRequest(
      new Request('https://misub.example/api/cf_quota?refresh=1'),
      { MISUB_KV: kv, CF_ANALYTICS_TOKEN: 'test-token', CF_ACCOUNT_ID: 'test-account' },
      fetchImpl,
    );
    const data = await res.json();
    expect(data.success).toBe(true);
    expect(data.configured).toBe(true);
    expect(data.cached.operations.read.used).toBe(1453);
    expect(data.cached.operations.write.percent).toBe(24);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(kv.put).toHaveBeenCalledTimes(1);
    expect(kv.store.get('cf_quota_cache_v1').operations.delete.used).toBe(8);
  });

  it('failed GraphQL query does not write cache', async () => {
    const kv = mockKv();
    const fetchImpl = vi.fn(async () => ({
      ok: false,
      status: 403,
      json: async () => ({ errors: [{ message: 'Authentication error' }] }),
    }));
    const res = await handleCfQuotaRequest(
      new Request('https://misub.example/api/cf_quota?refresh=1'),
      { MISUB_KV: kv, CF_ANALYTICS_TOKEN: 'bad', CF_ACCOUNT_ID: 'test-account' },
      fetchImpl,
    );
    expect(res.status).toBe(502);
    const data = await res.json();
    expect(data.success).toBe(false);
    expect(kv.put).not.toHaveBeenCalled();
  });
});
