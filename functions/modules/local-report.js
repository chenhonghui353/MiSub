/**
 * 本地代理上报接口。
 *
 * 软路由通过本地 mihomo provider 更新订阅后，把流量与节点数上报到这里。
 * Cloudflare 只保存数字，不接触订阅链接，也不主动拉取本地订阅。
 *
 * 鉴权：Authorization: Bearer <LOCAL_REPORT_TOKEN>
 * 请求：{ reports: [{ reportKey, providerName, nodeCount,
 *                      userInfo: { upload, download, total, expire },
 *                      providerUpdatedAt }] }
 */

import { StorageFactory } from '../storage-adapter.js';
import { createJsonResponse } from './utils.js';
import { KV_KEY_SUBS, KV_KEY_SETTINGS, DEFAULT_SETTINGS } from './config.js';
import { isLocalReportSubscription } from './subscription-source.js';
import { checkAndNotify } from './notifications.js';

const MAX_REPORTS = 20;
const MAX_TOTAL_BYTES = 10 * 1024 ** 5; // 与前端一致：10 PB 以上视为无效/无限
const MAX_NODE_COUNT = 10000;

function timingSafeEqual(a, b) {
  const left = String(a || '');
  const right = String(b || '');
  let diff = left.length ^ right.length;
  const length = Math.max(left.length, right.length);
  for (let i = 0; i < length; i++) {
    diff |= (left.charCodeAt(i) || 0) ^ (right.charCodeAt(i) || 0);
  }
  return diff === 0;
}

function finiteNonNegative(value) {
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : null;
}

export function sanitizeLocalReport(report) {
  if (!report || typeof report !== 'object') return null;
  const reportKey = String(report.reportKey || '').trim();
  if (!/^[A-Za-z0-9_-]{16,128}$/.test(reportKey)) return null;

  const upload = finiteNonNegative(report.userInfo?.upload);
  const download = finiteNonNegative(report.userInfo?.download);
  const total = finiteNonNegative(report.userInfo?.total);
  if (upload === null || download === null || total === null || total <= 0 || total >= MAX_TOTAL_BYTES) {
    return null;
  }

  const expireRaw = finiteNonNegative(report.userInfo?.expire ?? 0);
  const expire = expireRaw && expireRaw > 0 ? Math.floor(expireRaw) : undefined;
  const nodeCountRaw = finiteNonNegative(report.nodeCount ?? 0);
  const nodeCount = nodeCountRaw === null ? 0 : Math.min(MAX_NODE_COUNT, Math.floor(nodeCountRaw));

  return {
    reportKey,
    providerName: String(report.providerName || '').trim().slice(0, 80),
    providerUpdatedAt: String(report.providerUpdatedAt || '').trim().slice(0, 64),
    nodeCount,
    userInfo: {
      upload: Math.floor(upload),
      download: Math.floor(download),
      total: Math.floor(total),
      ...(expire ? { expire } : {}),
    },
  };
}

export function applyLocalReports(subscriptions, reports, now = Date.now()) {
  const next = JSON.parse(JSON.stringify(Array.isArray(subscriptions) ? subscriptions : []));
  const updated = [];
  const unknown = [];

  for (const rawReport of reports) {
    const report = sanitizeLocalReport(rawReport);
    if (!report) {
      unknown.push({ reportKey: String(rawReport?.reportKey || '').slice(0, 32), reason: 'invalid_report' });
      continue;
    }
    const sub = next.find(
      (item) => isLocalReportSubscription(item) && item.reportKey === report.reportKey,
    );
    if (!sub) {
      unknown.push({ reportKey: report.reportKey, reason: 'unknown_report_key' });
      continue;
    }

    sub.sourceType = 'local';
    sub.url = `local://report/${report.reportKey}`;
    sub.userInfo = report.userInfo;
    if (report.nodeCount > 0) sub.nodeCount = report.nodeCount;
    if (report.providerName) sub.localProviderName = report.providerName;
    if (report.providerUpdatedAt) sub.providerUpdatedAt = report.providerUpdatedAt;
    sub.lastLocalReportAt = now;
    updated.push(sub);
  }

  return { subscriptions: next, updated, unknown };
}

export async function handleLocalReportRequest(request, env) {
  if (request.method !== 'POST') {
    return createJsonResponse({ success: false, error: 'Method Not Allowed' }, 405);
  }
  if (!env.LOCAL_REPORT_TOKEN) {
    return createJsonResponse({ success: false, error: 'Local report token is not configured' }, 503);
  }

  const authorization = request.headers.get('Authorization') || '';
  const token = authorization.startsWith('Bearer ') ? authorization.slice(7) : '';
  if (!timingSafeEqual(token, env.LOCAL_REPORT_TOKEN)) {
    return createJsonResponse({ success: false, error: 'Unauthorized' }, 401);
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return createJsonResponse({ success: false, error: 'Invalid JSON' }, 400);
  }

  const reports = Array.isArray(body?.reports) ? body.reports : [];
  if (!reports.length || reports.length > MAX_REPORTS) {
    return createJsonResponse({ success: false, error: `reports must contain 1-${MAX_REPORTS} items` }, 400);
  }

  const storageAdapter = StorageFactory.createAdapter(env, await StorageFactory.getStorageType(env));
  const [subscriptions, settings] = await Promise.all([
    storageAdapter.get(KV_KEY_SUBS).then((value) => value || []),
    storageAdapter.get(KV_KEY_SETTINGS).then((value) => value || DEFAULT_SETTINGS),
  ]);

  const now = Date.now();
  const result = applyLocalReports(subscriptions, reports, now);
  if (!result.updated.length) {
    return createJsonResponse({
      success: false,
      error: 'No matching local subscription',
      unknown: result.unknown,
    }, 404);
  }

  for (const sub of result.updated) {
    try {
      await checkAndNotify(sub, settings, env);
    } catch {
      // 通知失败不影响上报落盘
    }
  }

  await storageAdapter.put(KV_KEY_SUBS, result.subscriptions);
  return createJsonResponse({
    success: true,
    updated: result.updated.map((sub) => ({
      id: sub.id,
      name: sub.name || '',
      nodeCount: sub.nodeCount || 0,
      lastLocalReportAt: sub.lastLocalReportAt,
    })),
    unknown: result.unknown,
  });
}
