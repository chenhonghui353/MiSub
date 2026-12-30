/**
 * 每日用量图的标记逻辑：流量重置日 + 异常偏高日。
 * 纯前端计算，零额度。
 */

export const ANOMALY_THRESHOLDS = [2, 2.5, 3, 4, 5];
export const DEFAULT_ANOMALY_THRESHOLD = 3;

export function normalizeAnomalyThreshold(value) {
  const num = Number(value);
  return ANOMALY_THRESHOLDS.includes(num) ? num : DEFAULT_ANOMALY_THRESHOLD;
}

/**
 * 流量重置检测：相邻两天快照里某订阅已用变小，记为该订阅在后一天重置。
 * 返回 Map<date, string[]>（订阅名列表）。
 */
export function detectResetsByDate(history = []) {
  const points = (Array.isArray(history) ? history : [])
    .filter((h) => h && typeof h.date === 'string' && h.subs && typeof h.subs === 'object')
    .sort((a, b) => a.date.localeCompare(b.date));
  const byDate = new Map();
  for (let i = 1; i < points.length; i++) {
    const names = [];
    for (const [id, cur] of Object.entries(points[i].subs)) {
      const prev = points[i - 1].subs?.[id];
      if (!prev) continue;
      const curUsed = Number(cur?.used);
      const prevUsed = Number(prev?.used);
      if (Number.isFinite(curUsed) && Number.isFinite(prevUsed) && curUsed < prevUsed) {
        names.push(String(cur?.name || prev?.name || '未命名订阅'));
      }
    }
    if (names.length) byDate.set(points[i].date, names);
  }
  return byDate;
}

/**
 * 用量异常：单日超过中位日用量 threshold 倍（至少攒够 4 天才判断）。
 * daily 为 [{ date, bytes }]。
 */
export function computeAnomalyDates(daily = [], threshold = DEFAULT_ANOMALY_THRESHOLD) {
  const factor = normalizeAnomalyThreshold(threshold);
  if (!Array.isArray(daily) || daily.length < 4) return new Set();
  const sorted = [...daily].sort((a, b) => a.bytes - b.bytes);
  const median = sorted[Math.floor(sorted.length / 2)].bytes;
  if (!(median > 0)) return new Set();
  return new Set(daily.filter((d) => d.bytes > median * factor).map((d) => d.date));
}
