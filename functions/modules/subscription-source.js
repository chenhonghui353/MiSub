/**
 * 订阅来源判定。
 *
 * cloud：MiSub 在 Cloudflare 上直接拉取 HTTP 订阅链接。
 * local：软路由通过本地代理更新 mihomo provider 后，只上报流量数字；
 *        MiSub 不保存订阅链接，也绝不从 Cloudflare 拉取。
 */

export function isLocalReportSubscription(item) {
  return item?.sourceType === 'local' || String(item?.url || '').startsWith('local://');
}

export function isCloudSubscription(item) {
  return !isLocalReportSubscription(item) && /^https?:\/\//i.test(String(item?.url || ''));
}

export function isSubscriptionItem(item) {
  return isLocalReportSubscription(item) || isCloudSubscription(item);
}

export function isManualNodeItem(item) {
  return !isSubscriptionItem(item);
}
