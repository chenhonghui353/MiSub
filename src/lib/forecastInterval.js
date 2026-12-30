/**
 * 耗尽预测区间：按近 7 天逐日用量率的波动，给预计耗尽日期加一个范围。
 * 纯前端计算，零额度。
 *
 * 方法：与现有预测同一窗口（cutoff 起的快照），相邻快照逐订阅做差，
 * 间隔多天取日均率、按间隔天数加权；新加入订阅首个快照只建基线
 * （相邻对里前后都存在才计），流量重置的区间（负差）跳过。
 * 高速率 = 日均 + 1 倍加权标准差，低速率 = 日均 − 1 倍加权标准差；
 * 最早耗尽 = 剩余 / 高速率，最晚耗尽 = 剩余 / 低速率。
 * 样本少于 3 个区间、或波动为零时不给区间（返回 null），不编造范围；
 * 低速率 ≤ 0 时最晚为 Infinity，显示层按既有口径写「100 年以后」。
 */

export function computeForecastInterval(history = [], subId, { remaining, avgDaily, cutoff } = {}) {
  if (!(remaining > 0) || !(avgDaily > 0) || !subId) return null;
  const points = (Array.isArray(history) ? history : [])
    .filter(
      (h) =>
        h &&
        typeof h.date === 'string' &&
        h.subs &&
        h.subs[subId] &&
        (cutoff === undefined || new Date(h.date).getTime() >= cutoff)
    )
    .sort((a, b) => a.date.localeCompare(b.date));

  const samples = []; // { rate: bytes/day, weight: gapDays }
  for (let i = 1; i < points.length; i++) {
    const gapDays = Math.round((new Date(points[i].date) - new Date(points[i - 1].date)) / 86400000);
    if (gapDays < 1) continue;
    const diff = Number(points[i].subs[subId].used) - Number(points[i - 1].subs[subId].used);
    if (!Number.isFinite(diff) || diff < 0) continue; // 重置区间不计入波动
    samples.push({ rate: diff / gapDays, weight: gapDays });
  }
  if (samples.length < 3) return null;

  const totalWeight = samples.reduce((a, s) => a + s.weight, 0);
  const variance =
    samples.reduce((a, s) => a + s.weight * (s.rate - avgDaily) ** 2, 0) / totalWeight;
  const stdDev = Math.sqrt(variance);
  if (!(stdDev > 0)) return null;

  const highRate = avgDaily + stdDev;
  const lowRate = avgDaily - stdDev;
  return {
    sampleCount: samples.length,
    stdDev,
    highRate,
    lowRate,
    earliestDays: Math.floor(remaining / highRate),
    latestDays: lowRate > 0 ? Math.floor(remaining / lowRate) : Infinity,
  };
}
