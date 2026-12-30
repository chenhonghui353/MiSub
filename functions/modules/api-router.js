/**
 * API路由处理模块
 * 处理所有API请求的路由分发
 */

import { StorageFactory, DataMigrator } from '../storage-adapter.js';
import { createJsonResponse, createErrorResponse } from './utils.js';
import { authMiddleware, handleLogin, handleLogout } from './auth-middleware.js';
import { handleDataRequest, handleMisubsSave, handleSettingsGet, handleSettingsSave } from './api-handler.js';
import { handleCronTrigger } from './notifications.js';
import {
    KV_KEY_TRAFFIC_HISTORY,
    KV_KEY_TRAFFIC_HOURLY,
    aggregatePeriodUsage,
    snapshotUsageDiff,
    beijingParts,
    cleanupLegacyKvCache,
    recordHourlyTrafficSnapshot,
    sanitizeTrafficSubs,
    trimDailyTrafficHistory,
    trimHourlyTrafficEntries,
} from './traffic-history.js';
import {
    handleSubscriptionNodesRequest
} from './handlers/subscription-handler.js';
import {
    handleDebugSubscriptionRequest,
    handleSystemInfoRequest,
    handleStorageTestRequest,
    handleExportDataRequest,
    handlePreviewContentRequest
} from './handlers/debug-handler.js';
import {
    handleNodeCountRequest as handleLegacyNodeCountRequest,
    handleBatchUpdateNodesRequest,
    handleCleanNodesRequest,
    handleHealthCheckRequest
} from './handlers/node-handler.js';
import {
    loadFetchGuard,
    hashSubscriptionUrl,
    parseUserInfoHeader,
} from './fetch-guard.js';
import { handleLocalReportRequest } from './local-report.js';
import { handleCfQuotaRequest } from './cf-quota.js';
import { isCloudSubscription, isLocalReportSubscription } from './subscription-source.js';

// 常量定义
const OLD_KV_KEY = 'misub_data_v1';
const KV_KEY_SUBS = 'misub_subscriptions_v1';

/**
 * 处理主要的API请求
 * @param {Object} request - HTTP请求对象
 * @param {Object} env - Cloudflare环境对象
 * @returns {Promise<Response>} HTTP响应
 */
export async function handleApiRequest(request, env) {
    const url = new URL(request.url);
    const path = url.pathname.replace(/^\/api/, '');

    // [新增] 数据存储迁移接口 (KV -> D1)
    if (path === '/migrate_to_d1') {
        if (!await authMiddleware(request, env)) {
            return createJsonResponse({ error: 'Unauthorized' }, 401);
        }
        try {
            if (!env.MISUB_DB) {
                return createJsonResponse({
                    success: false,
                    message: 'D1 数据库未配置，请检查 wrangler.toml 配置'
                }, 400);
            }

            const migrationResult = await DataMigrator.migrateKVToD1(env);

            if (migrationResult.errors.length > 0) {
                return createJsonResponse({
                    success: false,
                    message: '迁移过程中出现错误',
                    details: migrationResult.errors,
                    partialSuccess: migrationResult
                }, 500);
            }

            return createJsonResponse({
                success: true,
                message: '数据已成功迁移到 D1 数据库',
                details: migrationResult
            });

        } catch (error) {
            console.error('[API Error /migrate_to_d1]', error);
            return createErrorResponse(error, 500);
        }
    }

    // [新增] 安全的、可重复执行的迁移接口
    if (path === '/migrate') {
        if (!await authMiddleware(request, env)) {
            return createJsonResponse({ error: 'Unauthorized' }, 401);
        }
        try {
            const oldData = await env.MISUB_KV.get(OLD_KV_KEY, 'json');
            const newDataExists = await env.MISUB_KV.get(KV_KEY_SUBS) !== null;

            if (newDataExists) {
                return createJsonResponse({ success: true, message: '无需迁移，数据已是最新结构。' }, 200);
            }
            if (!oldData) {
                return createJsonResponse({ success: false, message: '未找到需要迁移的旧数据。' }, 404);
            }

            await env.MISUB_KV.put(KV_KEY_SUBS, JSON.stringify(oldData));
            await env.MISUB_KV.put(KV_KEY_PROFILES, JSON.stringify([]));
            await env.MISUB_KV.put(OLD_KV_KEY + '_migrated_on_' + new Date().toISOString(), JSON.stringify(oldData));
            await env.MISUB_KV.delete(OLD_KV_KEY);

            return createJsonResponse({ success: true, message: '数据迁移成功！' }, 200);
        } catch (e) {
            console.error('[API Error /migrate]', e);
            return createErrorResponse(e, 500);
        }
    }

    if (path === '/login') {
        return await handleLogin(request, env);
    }

    // 晨间简报只读流量摘要（专用令牌保护，不走登录态）
    if (path === '/briefing_summary') {
        return await handleBriefingSummary(request, env);
    }

    // 软路由本地代理上报（专用令牌保护，不走登录态）
    if (path === '/local_report') {
        return await handleLocalReportRequest(request, env);
    }

    if (!await authMiddleware(request, env)) {
        return createJsonResponse({ error: 'Unauthorized' }, 401);
    }

    switch (path) {
        case '/logout':
            return await handleLogout();

        case '/data':
            return await handleDataRequest(env);

        case '/misubs':
            return await handleMisubsSave(request, env);

        case '/node_count':
            return await handleLegacyNodeCountRequest(request, env);

        case '/nodes/health':
            return await handleHealthCheckRequest(request, env);

        case '/nodes/clean':
            return await handleCleanNodesRequest(request, env);

        case '/fetch_external_url':
            return await handleExternalFetchRequest(request);

        case '/batch_update_nodes':
            return await handleBatchUpdateNodesRequest(request, env);

        case '/subscription_nodes':
            return await handleSubscriptionNodesRequest(request, env);

        case '/debug_subscription':
            return await handleDebugSubscriptionRequest(request, env);

        case '/system/info':
            return await handleSystemInfoRequest(request, env);

        case '/system/storage_test':
            return await handleStorageTestRequest(request, env);

        case '/system/export':
            return await handleExportDataRequest(request, env);

        case '/preview/content':
            return await handlePreviewContentRequest(request, env);

        case '/traffic_history':
            return await handleTrafficHistory(request, env);

        case '/cf_quota':
            return await handleCfQuotaRequest(request, env);

        case '/region_distribution':
            return await handleRegionDistribution(request, env);

        case '/settings':
            if (request.method === 'GET') {
                return await handleSettingsGet(env);
            }
            if (request.method === 'POST') {
                return await handleSettingsSave(request, env);
            }
            return createJsonResponse('Method Not Allowed', 405);

        default:
            return createErrorResponse('API route not found', 404);
    }
}

/**
 * 处理外部URL获取请求
 * @param {Object} request - HTTP请求对象
 * @param {Object} env - Cloudflare环境对象
 * @returns {Promise<Response>} HTTP响应
 */
async function handleExternalFetchRequest(request, env) {
    if (request.method !== 'POST') {
        return createErrorResponse('Method Not Allowed', 405);
    }

    let requestData;
    try {
        requestData = await request.json();
    } catch (e) {
        return createErrorResponse('Invalid JSON format', 400);
    }

    const { url: externalUrl, timeout = 15000 } = requestData;

    if (!externalUrl || typeof externalUrl !== 'string' || !/^https?:\/\/.+/.test(externalUrl)) {
        return createErrorResponse('Invalid or missing URL parameter. Must be a valid HTTP/HTTPS URL.', 400);
    }

    // 检查URL长度限制
    if (externalUrl.length > 2048) {
        return createErrorResponse('URL too long (max 2048 characters)', 400);
    }

    console.log(`[External Fetch] Processing URL: ${externalUrl}`);

    try {
        // 创建带超时的请求
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), timeout);

        const response = await fetch(new Request(externalUrl, {
            method: 'GET',
            headers: {
                'User-Agent': 'v2rayN/7.23',
                'Accept': '*/*',
                'Cache-Control': 'no-cache'
            },
            redirect: "follow",
            cf: {
                insecureSkipVerify: true,
                timeout: timeout / 1000 // Cloudflare timeout in seconds
            },
            signal: controller.signal
        }));

        clearTimeout(timeoutId);

        if (!response.ok) {
            const errorText = await response.text();
            console.error(`[External Fetch] HTTP ${response.status}: ${errorText.substring(0, 200)}`);

            return createJsonResponse({
                error: `Failed to fetch external URL: HTTP ${response.status} ${response.statusText}`,
                status: response.status,
                statusText: response.statusText
            }, response.status);
        }

        // 检查内容类型和大小
        const contentLength = response.headers.get('content-length');
        if (contentLength && parseInt(contentLength) > 10 * 1024 * 1024) { // 10MB limit
            return createErrorResponse('Content too large (max 10MB limit)', 413);
        }

        const contentType = response.headers.get('content-type') || '';

        // 读取内容
        const content = await response.text();

        // 检查内容大小限制
        if (content.length > 10 * 1024 * 1024) { // 10MB limit
            return createErrorResponse('Response content too large (max 10MB limit)', 413);
        }

        console.log(`[External Fetch] Success: ${content.length} bytes, type: ${contentType}`);

        // 返回带有元数据的响应
        return new Response(JSON.stringify({
            content: content,
            contentType: contentType,
            size: content.length,
            url: externalUrl,
            success: true
        }), {
            headers: {
                'Content-Type': 'application/json; charset=utf-8',
                'Cache-Control': 'no-cache, no-store, must-revalidate'
            }
        });

    } catch (error) {
        let errorMessage = 'Unknown error occurred';
        let errorDetails = {};

        if (error.name === 'AbortError') {
            errorMessage = `Request timeout after ${timeout}ms`;
            errorDetails = { type: 'timeout', timeout };
        } else if (error.message.includes('network') || error.message.includes('fetch')) {
            errorMessage = 'Network error - unable to reach the server';
            errorDetails = { type: 'network', originalError: error.message };
        } else if (error.message.includes('DNS')) {
            errorMessage = 'DNS resolution failed';
            errorDetails = { type: 'dns', originalError: error.message };
        } else {
            errorMessage = `Request failed: ${error.message}`;
            errorDetails = { type: 'unknown', originalError: error.message };
        }

        console.error(`[External Fetch] Error:`, {
            url: externalUrl,
            error: error.message,
            errorType: errorDetails.type
        });

        return createErrorResponse(errorMessage, 500);
    }
}
/**
 * 流量历史快照：每日记录供趋势图使用，小时记录供一天内时段消耗统计。
 * GET 返回每日历史与时段汇总；POST 上报当前总量（同日/同小时覆盖）。
 */
async function handleTrafficHistory(request, env) {
    if (!env.MISUB_KV) {
        return createJsonResponse({ success: false, message: 'KV 未配置' }, 400);
    }
    if (request.method === 'GET') {
        const [history, hourly] = await Promise.all([
            env.MISUB_KV.get(KV_KEY_TRAFFIC_HISTORY, 'json'),
            env.MISUB_KV.get(KV_KEY_TRAFFIC_HOURLY, 'json'),
        ]);
        return createJsonResponse({
            success: true,
            history: trimDailyTrafficHistory(history || []),
            periodUsage: aggregatePeriodUsage(trimHourlyTrafficEntries(hourly || [])),
        });
    }
    if (request.method === 'POST') {
        let body;
        try { body = await request.json(); } catch { return createErrorResponse('Invalid JSON format', 400); }
        const totalUsed = Number(body?.totalUsed);
        const total = Number(body?.total);
        const remaining = Number(body?.remaining);
        if (![totalUsed, total, remaining].every((n) => Number.isFinite(n) && n >= 0) || total <= 0) {
            return createErrorResponse('Invalid traffic snapshot', 400);
        }
        // 以北京时间日期为快照日
        const timestamp = Date.now();
        const { date } = beijingParts(timestamp);
        const history = (await env.MISUB_KV.get(KV_KEY_TRAFFIC_HISTORY, 'json')) || [];
        const subs = sanitizeTrafficSubs(body?.subs);
        const entry = { date, totalUsed, total, remaining, subs, updatedAt: new Date(timestamp).toISOString() };
        const idx = history.findIndex((h) => h.date === date);
        if (idx >= 0) history[idx] = entry; else history.push(entry);
        const trimmed = trimDailyTrafficHistory(history, date);
        await env.MISUB_KV.put(KV_KEY_TRAFFIC_HISTORY, JSON.stringify(trimmed));
        const hourly = await recordHourlyTrafficSnapshot(env, {
            timestamp,
            totalUsed,
            total,
            remaining,
            subs,
            source: 'page',
        });
        return createJsonResponse({
            success: true,
            history: trimmed,
            periodUsage: aggregatePeriodUsage(hourly, timestamp),
        });
    }
    return createJsonResponse('Method Not Allowed', 405);
}


/**
 * 晨间简报只读流量摘要：用专用令牌 BRIEFING_TOKEN 保护，
 * 只返回昨日用量/剩余/排行数字，不含订阅链接等敏感信息。
 */
async function handleBriefingSummary(request, env) {
    if (request.method !== 'GET') {
        return createJsonResponse('Method Not Allowed', 405);
    }
    const expected = env.BRIEFING_TOKEN;
    const url = new URL(request.url);
    const provided = url.searchParams.get('token')
        || (request.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
    if (!expected || !provided || provided.length !== expected.length) {
        return createJsonResponse({ error: 'Unauthorized' }, 401);
    }
    let mismatch = 0;
    for (let i = 0; i < expected.length; i++) {
        mismatch |= provided.charCodeAt(i) ^ expected.charCodeAt(i);
    }
    if (mismatch !== 0) {
        return createJsonResponse({ error: 'Unauthorized' }, 401);
    }
    if (!env.MISUB_KV) {
        return createJsonResponse({ success: false, message: 'KV 未配置' }, 400);
    }
    const history = (await env.MISUB_KV.get(KV_KEY_TRAFFIC_HISTORY, 'json')) || [];
    const sorted = trimDailyTrafficHistory(history);
    if (sorted.length < 2) {
        return createJsonResponse({ success: true, text: 'MiSub 流量数据记录中，暂时算不出昨日用量。' });
    }
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(new Date());
    const last = sorted[sorted.length - 1];
    const prev = sorted[sorted.length - 2];
    const gapDays = Math.max(1, Math.round((new Date(last.date) - new Date(prev.date)) / 86400000));
    const GB = 1024 ** 3;
    const usageDiff = snapshotUsageDiff(last, prev);
    const usedGB = (usageDiff === null ? last.totalUsed - prev.totalUsed : usageDiff) / gapDays / GB;
    if (!(usedGB >= 0)) {
        return createJsonResponse({ success: true, text: 'MiSub 流量数据记录中，暂时算不出昨日用量。' });
    }
    const ranking = Object.entries(last.subs || {})
        .map(([id, cur]) => {
            const before = prev.subs?.[id];
            if (!before) return null;
            const gb = (cur.used - before.used) / gapDays / GB;
            return gb > 0 ? { name: cur.name || '未命名订阅', gb: Math.round(gb * 1000) / 1000 } : null;
        })
        .filter((row) => row && row.gb >= 0.001)
        .sort((a, b) => b.gb - a.gb);
    // 今天凌晨记的快照与昨天作差才是昨日用量；今天白天更新的只能算最近一天
    const lastUpdatedHour = last.updatedAt
        ? Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Shanghai', hour: '2-digit', hour12: false }).format(new Date(last.updatedAt)))
        : 0;
    const label = last.date === today && lastUpdatedHour < 12 ? '昨天' : '最近一天';
    const remainingGB = Math.round(last.remaining / GB);
    const lines = ranking.map((row, i) => `${i + 1}. ${row.name} ${row.gb.toFixed(3)} GB`);
    const text = `${label}用了 ${usedGB.toFixed(3)} GB，剩余 ${remainingGB.toLocaleString('en-US')} GB，流量排行：`
        + (lines.length ? `\n${lines.join('\n')}` : '暂无');
    return createJsonResponse({
        success: true,
        label,
        usedGB: Math.round(usedGB * 1000) / 1000,
        remainingGB,
        ranking,
        snapshotDate: last.date,
        text,
    });
}

/**
 * 节点地区分布：拉取各启用订阅的节点名，按地区关键词分类计数。
 * 结果缓存 KV 6 小时，?refresh=1 强制刷新。
 */
const KV_KEY_REGION_CACHE = 'region_distribution_v3';
const REGIONS = [
    ['香港', /香港|hong\s?kong|🇭🇰|\bHK\b/i],
    ['台湾', /台湾|台灣|taiwan|台北|🇹🇼|\bTW\b/i],
    ['日本', /日本|japan|东京|東京|大阪|🇯🇵|\bJP\b/i],
    ['韩国', /韩国|韓國|korea|首尔|首爾|🇰🇷|\bKR\b/i],
    ['新加坡', /新加坡|singapore|狮城|🇸🇬|\bSG\b/i],
    ['美国', /美国|美國|united states|洛杉矶|洛杉磯|纽约|紐約|西雅图|圣何塞|芝加哥|达拉斯|🇺🇸|\bUS\b|\bUSA\b/i],
    ['英国', /英国|英國|united kingdom|伦敦|倫敦|🇬🇧|\bUK\b|\bGB\b/i],
    ['德国', /德国|德國|germany|法兰克福|🇩🇪|\bDE\b/i],
    ['法国', /法国|法國|france|巴黎|🇫🇷|\bFR\b/i],
    ['加拿大', /加拿大|canada|多伦多|温哥华|🇨🇦|\bCA\b/i],
    ['澳大利亚', /澳大利亚|澳洲|australia|悉尼|墨尔本|🇦🇺|\bAU\b/i],
    ['荷兰', /荷兰|荷蘭|netherlands|阿姆斯特丹|🇳🇱|\bNL\b/i],
    ['印度', /印度|india|孟买|🇮🇳|\bIN\b/i],
];

function classifyRegion(name) {
    for (const [region, re] of REGIONS) if (re.test(name)) return region;
    return '其他';
}

function extractNodeNames(text) {
    const names = [];
    let decoded = text;
    if (!/^(ss|ssr|vmess|vless|trojan|hysteria2?|hy2?|tuic|anytls|socks5):\/\//m.test(text)) {
        try { decoded = atob(text.replace(/\s/g, '')); } catch { decoded = text; }
    }
    for (const line of decoded.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        if (trimmed.startsWith('vmess://')) {
            try {
                const json = JSON.parse(atob(trimmed.slice(8).replace(/-/g, '+').replace(/_/g, '/')));
                if (json.ps) { names.push(String(json.ps)); continue; }
            } catch { /* fallthrough */ }
        }
        const hashIdx = trimmed.lastIndexOf('#');
        if (/^[a-z0-9+.-]+:\/\//i.test(trimmed) && hashIdx > 0) {
            try { names.push(decodeURIComponent(trimmed.slice(hashIdx + 1))); } catch { names.push(trimmed.slice(hashIdx + 1)); }
        }
    }
    // Clash YAML 格式兜底：proxies 段内的 name: xxx（含 flow 写法 {name: xxx, ...}）
    if (!names.length && text.includes('proxies:')) {
        const proxiesSection = text.split(/proxy-groups:/)[0];
        for (const m of proxiesSection.matchAll(/name:\s*["']?([^,"'\n}]+)["']?/g)) {
            names.push(m[1].trim());
        }
    }
    return names;
}

async function handleRegionDistribution(request, env) {
    if (!env.MISUB_KV) return createJsonResponse({ success: false, message: 'KV 未配置' }, 400);
    const url = new URL(request.url);
    if (url.searchParams.get('refresh') !== '1') {
        const cached = await env.MISUB_KV.get(KV_KEY_REGION_CACHE, 'json');
        if (cached && Date.now() - cached.cachedAt < 6 * 3600 * 1000) {
            return createJsonResponse({ success: true, ...cached, fromCache: true });
        }
    }
    const storageAdapter = StorageFactory.createAdapter(env, await StorageFactory.getStorageType(env));
    const allSubs = (await storageAdapter.get(KV_KEY_SUBS)) || [];
    const counts = {};
    let totalNodes = 0;
    const failed = [];
    const bySubscription = {};
    const addNames = (names, subId = null) => {
        const subCounts = subId ? {} : null;
        for (const name of names) {
            const region = classifyRegion(name);
            counts[region] = (counts[region] || 0) + 1;
            if (subCounts) subCounts[region] = (subCounts[region] || 0) + 1;
            totalNodes++;
        }
        if (subId) {
            bySubscription[subId] = {
                regions: Object.entries(subCounts)
                    .map(([name, count]) => ({ name, count }))
                    .sort((a, b) => b.count - a.count),
                totalNodes: names.length,
            };
        }
    };
    const guard = await loadFetchGuard(env);
    const skipped = [];
    await Promise.all(allSubs.filter((sub) => sub.enabled).map(async (sub) => {
        if (isLocalReportSubscription(sub)) {
            // 本地订阅只上报流量数字，Cloudflare 不拉节点，也不统计地区
            if (sub.id) bySubscription[sub.id] = { regions: [], totalNodes: sub.nodeCount || 0, localReport: true };
            return;
        }
        if (!isCloudSubscription(sub)) {
            if (sub.name) addNames([sub.name]); // 手动节点
            return;
        }
        const hash = await hashSubscriptionUrl(sub.url);
        // 熔断中：不拉取，该订阅地区分布标为跳过
        if (guard.isBlocked(hash)) {
            skipped.push(sub.name || '未命名订阅');
            if (sub.id) bySubscription[sub.id] = { regions: [], totalNodes: 0, failed: true, skipped: true, blocked: true };
            return;
        }
        try {
            const res = await Promise.race([
                fetch(new Request(sub.url, {
                    headers: { 'User-Agent': 'v2rayN/7.23' },
                    redirect: 'follow',
                    cf: { insecureSkipVerify: true }
                })),
                new Promise((_, reject) => setTimeout(() => reject(new Error('Timeout')), 10000))
            ]);
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            const userInfo = parseUserInfoHeader(res.headers.get('subscription-userinfo'));
            const names = extractNodeNames(await res.text());
            // 成功判定与其它拉取一致：拿到流量头或节点数 > 0
            if (!userInfo && names.length === 0) throw new Error('无流量信息且节点数为 0');
            guard.recordSuccess(hash);
            addNames(names, sub.id);
        } catch (e) {
            guard.recordFailure(hash, e);
            failed.push(sub.name || '未命名订阅');
            if (sub.id) bySubscription[sub.id] = { regions: [], totalNodes: 0, failed: true };
        }
    }));
    await guard.save();
    const regions = Object.entries(counts)
        .map(([name, count]) => ({ name, count }))
        .sort((a, b) => b.count - a.count);
    const result = { regions, totalNodes, failed, skipped, bySubscription, cachedAt: Date.now() };
    // 全失败/全熔断跳过的空结果不写缓存，避免恢复后 6 小时内仍看不到数据
    if (totalNodes > 0) {
        await env.MISUB_KV.put(KV_KEY_REGION_CACHE, JSON.stringify(result));
    }
    await cleanupLegacyKvCache(env);
    return createJsonResponse({ success: true, ...result, fromCache: false });
}
