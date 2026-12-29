/**
 * 订阅来源判定：cloud 由 Cloudflare 拉取，local 由软路由本地代理上报。
 * 本地订阅不保存订阅链接，url 只是 local:// 占位标识。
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
