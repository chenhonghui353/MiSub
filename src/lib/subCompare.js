/**
 * 双机场对比的每日用量序列。
 *
 * 口径与概览其它图表一致：相邻两天快照逐订阅做差，间隔多天取日均
 * 并记在后一天；新加入订阅第一次出现只建基线（存量已用不算用量）；
 * 单个订阅重置（负差）该天记 0，不产生负用量。
 */

// 返回 Map<date, Map<subId, bytes>>，只含能算出差值的日期
export function dailyUsageBySubscription(history = []) {
  const points = (Array.isArray(history) ? history : [])
    .filter((h) => h && typeof h.date === 'string' && h.subs && typeof h.subs === 'object')
    .sort((a, b) => a.date.localeCompare(b.date));
  const byDate = new Map();
  for (let i = 1; i < points.length; i++) {
    const gapDays = Math.max(
      1,
      Math.round((new Date(points[i].date) - new Date(points[i - 1].date)) / 86400000),
    );
    const row = new Map();
    for (const [id, cur] of Object.entries(points[i].subs)) {
      const prev = points[i - 1].subs?.[id];
      if (!prev) continue; // 新加入：只建基线
      const diff = Number(cur?.used) - Number(prev?.used);
      if (!Number.isFinite(diff)) continue;
      row.set(id, diff > 0 ? diff / gapDays : 0); // 重置负差记 0
    }
    if (row.size) byDate.set(points[i].date, row);
  }
  return byDate;
}

/**
 * 两个订阅最近 days 天的每日用量对齐序列。
 * 某天订阅不在快照里（未加入/已删除）记 null，图表按 0 画但不计入日均天数。
 */
export function buildCompareSeries(history = [], idA, idB, days = 7) {
  const byDate = dailyUsageBySubscription(history);
  const dates = [...byDate.keys()].sort().slice(-days);
  const seriesFor = (id) => dates.map((date) => {
    const row = byDate.get(date);
    return row && row.has(id) ? row.get(id) : null;
  });
  const summarize = (series) => {
    const present = series.filter((v) => v !== null);
    const total = present.reduce((a, v) => a + v, 0);
    return {
      total,
      coveredDays: present.length,
      avgDaily: present.length ? total / present.length : 0,
    };
  };
  const a = seriesFor(idA);
  const b = seriesFor(idB);
  return {
    dates,
    a,
    b,
    summaryA: summarize(a),
    summaryB: summarize(b),
    max: Math.max(...a.map((v) => v || 0), ...b.map((v) => v || 0), 0),
  };
}
