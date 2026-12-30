/**
 * Cloudflare KV 免费额度查询（手动刷新）。
 *
 * 数据来自 GraphQL Analytics API 的 kvOperationsAdaptiveGroups 数据集
 * （dimensions: date / actionType，sum: requests），按 UTC 自然日统计，
 * 与免费额度重置口径一致（00:00 UTC = 北京时间 08:00）。
 *
 * 额度影响：
 * - 不带 refresh：只读 KV 缓存 cf_quota_cache_v1 一次，不查 Cloudflare。
 * - refresh=1 且已配置令牌：查一次 GraphQL，成功后写缓存恰好 1 次；
 *   查询失败不写缓存，避免把失败结果当数据存下来。
 * - refresh=1 但未配置 CF_ANALYTICS_TOKEN / CF_ACCOUNT_ID：什么都不写。
 */

import { createJsonResponse } from './utils.js';

export const KV_KEY_CF_QUOTA_CACHE = 'cf_quota_cache_v1';

export const CF_KV_FREE_LIMITS = {
  read: 100000,
  write: 1000,
  delete: 1000,
  list: 1000,
};

export const CF_QUOTA_QUERY = `
query KvOperationsToday($accountTag: string!, $start: Date, $end: Date) {
  viewer {
    accounts(filter: { accountTag: $accountTag }) {
      kvOperationsAdaptiveGroups(
        filter: { date_geq: $start, date_leq: $end }
        limit: 10000
        orderBy: [date_DESC]
      ) {
        sum { requests }
        dimensions { date actionType }
      }
    }
  }
}`;

const pad2 = (value) => String(value).padStart(2, '0');

export function utcDateKey(timestamp = Date.now()) {
  const d = new Date(timestamp);
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
}

// 下一次额度重置：次日 00:00 UTC（北京时间 08:00）
export function nextQuotaResetAt(timestamp = Date.now()) {
  const d = new Date(timestamp);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
}

// 把 GraphQL 返回的分组行汇总成四类操作用量；未知 actionType 忽略，
// 同类多行（多个 namespace）累加。
export function parseKvOperations(payload) {
  const groups = payload?.data?.viewer?.accounts?.[0]?.kvOperationsAdaptiveGroups;
  if (!Array.isArray(groups)) return null;
  const used = { read: 0, write: 0, delete: 0, list: 0 };
  for (const group of groups) {
    const action = String(group?.dimensions?.actionType || '').toLowerCase();
    const requests = Number(group?.sum?.requests);
    if (!(action in used) || !Number.isFinite(requests) || requests < 0) continue;
    used[action] += requests;
  }
  return used;
}

export function buildQuotaResult(used, timestamp = Date.now()) {
  const operations = {};
  for (const [key, limit] of Object.entries(CF_KV_FREE_LIMITS)) {
    const value = Math.max(0, Math.round(Number(used?.[key]) || 0));
    operations[key] = {
      used: value,
      limit,
      percent: Math.round((value / limit) * 1000) / 10,
    };
  }
  return {
    date: utcDateKey(timestamp),
    fetchedAt: timestamp,
    resetAt: nextQuotaResetAt(timestamp),
    operations,
  };
}

export async function handleCfQuotaRequest(request, env, fetchImpl = fetch) {
  if (request.method !== 'GET') {
    return createJsonResponse('Method Not Allowed', 405);
  }
  const configured = Boolean(env?.CF_ANALYTICS_TOKEN && env?.CF_ACCOUNT_ID);
  const url = new URL(request.url);
  const refresh = url.searchParams.get('refresh') === '1';

  if (!refresh) {
    // 打开概览只读一次缓存，不主动查 Cloudflare
    const cached = env?.MISUB_KV
      ? await env.MISUB_KV.get(KV_KEY_CF_QUOTA_CACHE, 'json')
      : null;
    return createJsonResponse({
      success: true,
      configured,
      cached: cached || null,
      limits: CF_KV_FREE_LIMITS,
      resetAt: nextQuotaResetAt(),
    });
  }

  if (!configured) {
    return createJsonResponse({
      success: true,
      configured: false,
      cached: null,
      limits: CF_KV_FREE_LIMITS,
      resetAt: nextQuotaResetAt(),
    });
  }
  if (!env?.MISUB_KV) {
    return createJsonResponse({ success: false, configured, message: 'KV 未配置' }, 400);
  }

  const now = Date.now();
  const today = utcDateKey(now);
  let payload;
  try {
    const res = await fetchImpl('https://api.cloudflare.com/client/v4/graphql', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.CF_ANALYTICS_TOKEN}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        query: CF_QUOTA_QUERY,
        variables: { accountTag: env.CF_ACCOUNT_ID, start: today, end: today },
      }),
    });
    payload = await res.json().catch(() => null);
    if (!res.ok || !payload || (Array.isArray(payload.errors) && payload.errors.length)) {
      const detail = payload?.errors?.[0]?.message || `HTTP ${res.status}`;
      return createJsonResponse(
        { success: false, configured: true, message: `Cloudflare 额度查询失败：${detail}` },
        502,
      );
    }
  } catch (error) {
    return createJsonResponse(
      { success: false, configured: true, message: `Cloudflare 额度查询失败：${error.message}` },
      502,
    );
  }

  const used = parseKvOperations(payload);
  if (!used) {
    return createJsonResponse(
      { success: false, configured: true, message: 'Cloudflare 额度查询失败：返回数据格式异常' },
      502,
    );
  }

  const result = buildQuotaResult(used, now);
  await env.MISUB_KV.put(KV_KEY_CF_QUOTA_CACHE, JSON.stringify(result));
  return createJsonResponse({
    success: true,
    configured: true,
    cached: result,
    fromCache: false,
    limits: CF_KV_FREE_LIMITS,
    resetAt: result.resetAt,
  });
}
