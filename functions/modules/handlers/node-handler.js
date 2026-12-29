/**
 * 节点处理器模块
 * 处理节点数量统计、批量更新等节点相关API请求
 *
 * 拉取策略（防机场频繁拉取限制）：一次刷新只拉订阅一次，同一次响应
 * 解析流量头 + 节点数，缺项才补拉一次；连续失败 3 次熔断，自动拉取
 * 直接跳过，手动单订阅刷新带 force 可绕过重试。见 ../fetch-guard.js。
 */

import { StorageFactory } from '../../storage-adapter.js';
import { createJsonResponse, createErrorResponse } from '../utils.js';
import {
    loadFetchGuard,
    hashSubscriptionUrl,
    fetchSubscriptionInfo,
    blockedResultFields,
} from '../fetch-guard.js';
import { isCloudSubscription, isLocalReportSubscription } from '../subscription-source.js';

/**
 * 获取订阅节点数量和用户信息
 * 请求体：{ url, force? }，force 仅手动单订阅刷新时传 true，可绕过熔断重试一次。
 */
export async function handleNodeCountRequest(request, env) {
    if (request.method !== 'POST') {
        return createErrorResponse('Method Not Allowed', 'NodeHandler', 405);
    }

    try {
        const { url: subUrl, force = false } = await request.json();
        if (!subUrl || typeof subUrl !== 'string' || !/^https?:\/\//.test(subUrl)) {
            return createErrorResponse('Invalid or missing url', 'NodeHandler', 400);
        }

        const storageAdapter = StorageFactory.createAdapter(env, await StorageFactory.getStorageType(env));
        const existingSubs = await storageAdapter.get('misub_subscriptions_v1') || [];
        if (existingSubs.some((sub) => isLocalReportSubscription(sub) && sub.url === subUrl)) {
            return createJsonResponse({
                count: 0,
                userInfo: null,
                skipped: true,
                localReport: true,
                error: '本地上报订阅不会由 Cloudflare 拉取',
                errorType: 'local_report',
            });
        }

        const guard = await loadFetchGuard(env);
        const hash = await hashSubscriptionUrl(subUrl);

        // 熔断中且非手动强制刷新：不发起上游请求，直接跳过
        if (guard.isBlocked(hash, { force: force === true })) {
            return createJsonResponse({
                count: 0,
                userInfo: null,
                ...blockedResultFields(guard.failuresOf(hash)),
            });
        }

        const fetched = await fetchSubscriptionInfo(subUrl);
        const result = { count: fetched.count, userInfo: fetched.userInfo };

        if (!fetched.success) {
            const failures = guard.recordFailure(hash, fetched.error);
            await guard.save();
            result.error = fetched.errorType === 'server'
                ? fetched.error.message
                : '订阅获取失败';
            result.errorType = fetched.errorType;
            result.failures = failures;
            return createJsonResponse(result);
        }

        guard.recordSuccess(hash);
        await guard.save();

        // 只更新本次确实拿到的字段，缺项保留原有 nodeCount/userInfo 不清零
        const originalSubs = await storageAdapter.get('misub_subscriptions_v1') || [];
        const allSubs = JSON.parse(JSON.stringify(originalSubs));
        const subToUpdate = allSubs.find(s => s.url === subUrl);
        if (subToUpdate) {
            if (result.count > 0) subToUpdate.nodeCount = result.count;
            if (result.userInfo) subToUpdate.userInfo = result.userInfo;
            await storageAdapter.put('misub_subscriptions_v1', allSubs);
        }

        return createJsonResponse(result);
    } catch (e) {
        return createErrorResponse(`获取节点数量失败: ${e.message}`, 'NodeHandler', 500);
    }
}

/**
 * 批量更新节点信息
 * 每订阅只拉一次，同一次响应返回 nodeCount + userInfo，前端无需再逐个拉。
 * 熔断中的订阅跳过（不带 force），结果标明 skipped/blocked，原有数据保留。
 */
export async function handleBatchUpdateNodesRequest(request, env) {
    if (request.method !== 'POST') {
        return createJsonResponse('Method Not Allowed', 405);
    }

    try {
        const requestData = await request.json();
        const { subscriptionIds } = requestData;

        if (!subscriptionIds || !Array.isArray(subscriptionIds) || subscriptionIds.length === 0) {
            return createJsonResponse({
                error: '请提供要更新的订阅ID列表'
            }, 400);
        }

        const storageAdapter = StorageFactory.createAdapter(env, await StorageFactory.getStorageType(env));
        const allSubscriptions = await storageAdapter.get('misub_subscriptions_v1') || [];

        const targetSubscriptions = allSubscriptions.filter(sub =>
            subscriptionIds.includes(sub.id) && sub.enabled && isCloudSubscription(sub)
        );

        if (targetSubscriptions.length === 0) {
            return createJsonResponse({
                error: '没有找到需要更新的有效订阅'
            }, 400);
        }

        const guard = await loadFetchGuard(env);

        const results = await Promise.all(targetSubscriptions.map(async (subscription) => {
            const base = {
                subscriptionId: subscription.id,
                subscriptionName: subscription.name,
                lastUpdated: new Date().toISOString(),
            };
            const hash = await hashSubscriptionUrl(subscription.url);

            if (guard.isBlocked(hash)) {
                return {
                    ...base,
                    success: false,
                    nodeCount: subscription.nodeCount || 0,
                    userInfo: subscription.userInfo || null,
                    ...blockedResultFields(guard.failuresOf(hash)),
                };
            }

            const fetched = await fetchSubscriptionInfo(subscription.url);
            if (!fetched.success) {
                const failures = guard.recordFailure(hash, fetched.error);
                return {
                    ...base,
                    success: false,
                    nodeCount: subscription.nodeCount || 0,
                    userInfo: subscription.userInfo || null,
                    error: fetched.error.message,
                    errorType: fetched.errorType,
                    failures,
                };
            }

            guard.recordSuccess(hash);
            return {
                ...base,
                success: true,
                nodeCount: fetched.count > 0 ? fetched.count : (subscription.nodeCount || 0),
                userInfo: fetched.userInfo || subscription.userInfo || null,
                error: null,
            };
        }));

        // 一次批量运行只写一次熔断状态
        await guard.save();

        const successfulUpdates = results.filter(r => r.success);
        const skippedUpdates = results.filter(r => r.skipped);
        const totalNodes = successfulUpdates.reduce((sum, r) => sum + r.nodeCount, 0);

        return createJsonResponse({
            success: true,
            results,
            summary: {
                totalSubscriptions: targetSubscriptions.length,
                successfulUpdates: successfulUpdates.length,
                failedUpdates: targetSubscriptions.length - successfulUpdates.length,
                skippedUpdates: skippedUpdates.length,
                totalNodes
            }
        });
    } catch (e) {
        return createErrorResponse(`批量更新失败: ${e.message}`, 'NodeHandler', 500);
    }
}

/**
 * 清理无效节点（移除重复节点、无效节点等）
 * @param {Object} request - HTTP请求对象
 * @param {Object} env - Cloudflare环境对象
 * @returns {Promise<Response>} HTTP响应
 */
export async function handleCleanNodesRequest(request, env) {
    if (request.method !== 'POST') {
        return createJsonResponse('Method Not Allowed', 405);
    }

    try {
        const requestData = await request.json();
        const { profileId } = requestData;

        const storageAdapter = StorageFactory.createAdapter(env, await StorageFactory.getStorageType(env));

        if (profileId) {
            // 清理指定订阅组的节点
            const { handleSubscriptionNodesRequest } = await import('./subscription-handler.js');
            const previewResult = await handleSubscriptionNodesRequest(request, env);

            if (!previewResult.success) {
                return createErrorResponse(`获取订阅组节点失败: ${previewResult.error}`, 'NodeHandler', 400);
            }

            // 去重处理
            const uniqueNodes = [];
            const seenUrls = new Set();

            previewResult.nodes.forEach(node => {
                if (node.url && !seenUrls.has(node.url)) {
                    seenUrls.add(node.url);
                    uniqueNodes.push(node);
                }
            });

            return createJsonResponse({
                success: true,
                profileId,
                originalCount: previewResult.nodes.length,
                cleanedCount: uniqueNodes.length,
                removedDuplicates: previewResult.nodes.length - uniqueNodes.length,
                cleanedNodes: uniqueNodes
            });
        } else {
            // 清理所有订阅的节点（全局清理）
            return createErrorResponse('全局节点清理功能暂未实现，请指定profileId', 'NodeHandler', 501);
        }
    } catch (e) {
        return createErrorResponse(`节点清理失败: ${e.message}`, 'NodeHandler', 500);
    }
}

/**
 * 节点健康检查（测试节点连通性）
 * @param {Object} request - HTTP请求对象
 * @param {Object} env - Cloudflare环境对象
 * @returns {Promise<Response>} HTTP响应
 */
export async function handleHealthCheckRequest(request, env) {
    if (request.method !== 'POST') {
        return createJsonResponse('Method Not Allowed', 405);
    }

    try {
        const requestData = await request.json();
        const { nodeUrls, timeout = 5000 } = requestData;

        if (!nodeUrls || !Array.isArray(nodeUrls) || nodeUrls.length === 0) {
            return createJsonResponse({
                error: '请提供要检查的节点URL列表'
            }, 400);
        }

        // 在Cloudflare环境中，我们只能进行基本的格式检查
        // 实际的连通性测试需要在外部进行
        const healthResults = nodeUrls.map(nodeUrl => {
            try {
                const url = new URL(nodeUrl);
                const isValidProtocol = ['ss:', 'ssr:', 'vmess:', 'vless:', 'trojan:', 'hysteria:', 'hysteria2:', 'tuic:'].includes(url.protocol);

                return {
                    nodeUrl,
                    healthy: isValidProtocol,
                    error: isValidProtocol ? null : '不支持的协议',
                    checkTime: new Date().toISOString()
                };
            } catch (e) {
                return {
                    nodeUrl,
                    healthy: false,
                    error: '无效的URL格式',
                    checkTime: new Date().toISOString()
                };
            }
        });

        const healthyNodes = healthResults.filter(r => r.healthy).length;

        return createJsonResponse({
            success: true,
            results: healthResults,
            summary: {
                totalNodes: nodeUrls.length,
                healthyNodes,
                unhealthyNodes: nodeUrls.length - healthyNodes
            }
        });
    } catch (e) {
        return createJsonResponse({
            error: `健康检查失败: ${e.message}`
        }, 500);
    }
}