/**
 * 订阅拉取防频繁：合并重复拉取 + 连续失败熔断。
 *
 * 背景：机场对订阅拉取频率有限制（10 分钟多次拉取会触发临时限制，
 * 极端情况封号）。因此：
 * - 一次刷新只拉取订阅一次，同一次响应解析流量头 + 节点数；
 *   仅当缺 userinfo 或节点数为 0 时，才用另一个 UA 补拉一次。
 * - 同一订阅连续拉取失败达到 3 次后熔断：自动拉取（页面静默刷新、
 *   刷新全部、定时任务、地区分布）直接跳过，不再发起上游请求；
 *   用户手动单订阅刷新可带 force 绕过重试一次，成功清零。
 *
 * 熔断状态存 KV 单个键 fetch_guard_v1，以订阅 URL 的 SHA-256 哈希为键
 * （不存 URL 本身）。只在计数变化时标记 dirty，调用方在一次运行结束时
 * save() 一次，避免每个订阅写一次 KV。
 */

import { parseNodeList } from './utils/node-parser.js';

export const KV_KEY_FETCH_GUARD = 'fetch_guard_v1';
export const FETCH_GUARD_MAX_FAILURES = 3;

export const PRIMARY_USER_AGENT = 'clash-verge/v2.4.3';
export const FALLBACK_USER_AGENT = 'v2rayN/7.23';

const NODE_PROTOCOL_GLOBAL_REGEX = /^(ss|ssr|vmess|vless|trojan|hysteria2?|hy|hy2|tuic|anytls|socks5):\/\//gm;

/** 订阅 URL -> SHA-256 十六进制哈希（熔断状态的键，不暴露 URL 本身） */
export async function hashSubscriptionUrl(url) {
    const data = new TextEncoder().encode(String(url));
    const digest = await crypto.subtle.digest('SHA-256', data);
    return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** 解析 subscription-userinfo 响应头，无则返回 null */
export function parseUserInfoHeader(header) {
    if (!header) return null;
    const info = {};
    header.split(';').forEach((part) => {
        const [key, value] = part.trim().split('=');
        if (key && value) info[key] = /^\d+$/.test(value) ? Number(value) : value;
    });
    return Object.keys(info).length ? info : null;
}

/** 从订阅响应文本统计节点数（Clash YAML / base64 列表 / 明文列表） */
export function countNodesInText(text) {
    if (!text) return 0;
    try {
        const parsed = parseNodeList(text);
        if (parsed.length > 0) return parsed.length;
    } catch { /* 落到正则统计 */ }
    try {
        const cleaned = text.replace(/\s/g, '');
        if (/^[A-Za-z0-9+/=]+$/.test(cleaned) && cleaned.length >= 20) {
            const binary = atob(cleaned);
            const bytes = new Uint8Array(binary.length);
            for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
            const decoded = new TextDecoder('utf-8').decode(bytes);
            const matches = decoded.match(NODE_PROTOCOL_GLOBAL_REGEX);
            if (matches) return matches.length;
        }
    } catch { /* 落到原文统计 */ }
    return (text.match(NODE_PROTOCOL_GLOBAL_REGEX) || []).length;
}

async function fetchOnce(url, userAgent, timeoutMs) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
    try {
        const response = await fetch(new Request(url, {
            headers: { 'User-Agent': userAgent },
            redirect: 'follow',
            cf: { insecureSkipVerify: true },
            signal: controller.signal,
        }));
        if (!response.ok) {
            try { await response.body?.cancel(); } catch { /* 忽略 */ }
            return { ok: false, status: response.status, error: new Error(`HTTP ${response.status}: ${response.statusText}`), userInfo: null, count: 0, text: '' };
        }
        const userInfo = parseUserInfoHeader(response.headers.get('subscription-userinfo'));
        const text = await response.text();
        return { ok: true, status: response.status, error: null, userInfo, count: countNodesInText(text), text };
    } catch (error) {
        return { ok: false, status: 0, error, userInfo: null, count: 0, text: '' };
    } finally {
        clearTimeout(timeoutId);
    }
}

/**
 * 拉取一次订阅并同时解析流量头与节点数。
 * 主 UA 一次拿到两项就不再拉；缺 userinfo 或节点数为 0 时才用备用 UA 补拉一次，
 * 两次结果合并（各取拿到的那项）。
 * 成功判定：拿到 userinfo 或节点数 > 0；否则算失败（HTTP 非 2xx、网络错误、
 * 超时、以及 200 但无流量头且 0 节点——限流 403 类响应就是这种）。
 *
 * @returns {Promise<{success:boolean, userInfo:Object|null, count:number,
 *   text:string, fetches:number, error:Error|null, errorType:string|null}>}
 */
export async function fetchSubscriptionInfo(url, { timeoutMs = 8000 } = {}) {
    const primary = await fetchOnce(url, PRIMARY_USER_AGENT, timeoutMs);
    let { userInfo, count, text } = primary;
    let fetches = 1;
    let lastError = primary.error;

    if (!userInfo || count === 0) {
        const fallback = await fetchOnce(url, FALLBACK_USER_AGENT, timeoutMs);
        fetches = 2;
        if (!userInfo && fallback.userInfo) userInfo = fallback.userInfo;
        if (count === 0 && fallback.count > 0) {
            count = fallback.count;
            text = fallback.text;
        }
        if (fallback.error) lastError = fallback.error;
    }

    const success = Boolean(userInfo) || count > 0;
    let errorType = null;
    if (!success) {
        if (lastError?.name === 'AbortError' || /timeout/i.test(lastError?.message || '')) errorType = 'timeout';
        else if (/^HTTP /.test(lastError?.message || '')) errorType = 'server';
        else if (lastError) errorType = 'network';
        else errorType = 'fetch_failed';
    }
    return {
        success,
        userInfo,
        count,
        text,
        fetches,
        error: success ? null : (lastError || new Error('订阅获取失败：无流量信息且节点数为 0')),
        errorType,
    };
}

/**
 * 熔断状态管理。state 形如 { [urlHash]: { failures, lastFailureAt, lastError } }。
 * 纯逻辑部分（isBlocked/recordFailure/recordSuccess）可独立单测；
 * load/save 负责 KV 读写，save 只在 dirty 时写一次。
 */
export class FetchGuard {
    constructor(env) {
        this.env = env;
        this.state = {};
        this.dirty = false;
        this.loaded = false;
    }

    async load() {
        if (this.loaded) return this;
        this.loaded = true;
        if (this.env?.MISUB_KV) {
            try {
                const stored = await this.env.MISUB_KV.get(KV_KEY_FETCH_GUARD, 'json');
                if (stored && typeof stored === 'object') this.state = stored;
            } catch (e) {
                console.error('[FetchGuard] Failed to load guard state:', e.message);
            }
        }
        return this;
    }

    failuresOf(hash) {
        return this.state[hash]?.failures || 0;
    }

    /** 连续失败达到阈值即熔断；force（手动单订阅刷新）可绕过 */
    isBlocked(hash, { force = false } = {}) {
        if (force) return false;
        return this.failuresOf(hash) >= FETCH_GUARD_MAX_FAILURES;
    }

    recordFailure(hash, error) {
        const prev = this.state[hash] || { failures: 0 };
        this.state[hash] = {
            failures: (prev.failures || 0) + 1,
            lastFailureAt: new Date().toISOString(),
            lastError: String(error?.message || error || 'unknown').slice(0, 200),
        };
        this.dirty = true;
        return this.state[hash].failures;
    }

    recordSuccess(hash) {
        if (this.state[hash]) {
            delete this.state[hash];
            this.dirty = true;
        }
    }

    /** 一次运行结束时调用：仅计数变化过才写 KV，且只写一次 */
    async save() {
        if (!this.dirty || !this.env?.MISUB_KV) return false;
        try {
            await this.env.MISUB_KV.put(KV_KEY_FETCH_GUARD, JSON.stringify(this.state));
            this.dirty = false;
            return true;
        } catch (e) {
            console.error('[FetchGuard] Failed to save guard state:', e.message);
            return false;
        }
    }
}

/** 加载熔断状态的便捷入口 */
export async function loadFetchGuard(env) {
    return new FetchGuard(env).load();
}

/** 熔断跳过时给前端/结果用的统一标记 */
export function blockedResultFields(failures) {
    return {
        skipped: true,
        blocked: true,
        failures,
        error: `连续拉取失败 ${failures} 次，已暂停自动拉取，手动刷新该订阅可重试`,
        errorType: 'fetch_blocked',
    };
}
