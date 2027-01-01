/**
 * 流量分析页新增计算：用量稳定性画像 + 本月用量预测。
 * 纯前端，用已拉取的每日快照算，零额外 Cloudflare 额度。
 *
 * 逐订阅做差口径与现有排行/预测一致：只对相邻快照里前后都存在的订阅做差，
 * 新加入订阅的存量已用只建基线不计用量，流量重置（负差）区间排除；
 * 间隔多天的快照差按天均摊（与用量环比的按日分配同一口径）。
 */

const DAY_MS = 86400000;
const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000;
const pad2 = (value) => String(value).padStart(2, '0');

const sortedPoints = (history) =>
  (Array.isArray(history) ? history : [])
    .filter((h) => h && typeof h.date === 'string' && h.subs && typeof h.subs === 'object')
    .sort((a, b) => a.date.localeCompare(b.date));

const dateKeyOf = (time) => {
  const d = new Date(time);
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
};

// 相邻快照逐订阅区间：{ id, name, startDate, endDate, gapDays, diff }
// diff 为负（重置）时保留记录但标记 reset，由调用方决定排除方式。
function subIntervals(history) {
  const points = sortedPoints(history);
  const intervals = [];
  const names = new Map();
  for (const point of points) {
    for (const [id, cur] of Object.entries(point.subs)) {
      if (cur?.name) names.set(id, String(cur.name));
    }
  }
  for (let i = 1; i < points.length; i++) {
    const gapDays = Math.round(
      (Date.parse(points[i].date) - Date.parse(points[i - 1].date)) / DAY_MS,
    );
    if (gapDays < 1) continue;
    for (const [id, cur] of Object.entries(points[i].subs)) {
      const prev = points[i - 1].subs?.[id];
      if (!prev) continue; // 新订阅只建基线
      const diff = Number(cur?.used) - Number(prev?.used);
      if (!Number.isFinite(diff)) continue;
      intervals.push({
        id,
        name: names.get(id) || '未命名订阅',
        startDate: points[i - 1].date,
        endDate: points[i].date,
        gapDays,
        diff,
        reset: diff < 0,
      });
    }
  }
  return { points, intervals };
}

const weightedQuantile = (samples, q) => {
  const sorted = [...samples].sort((a, b) => a.rate - b.rate);
  const totalWeight = sorted.reduce((a, s) => a + s.weight, 0);
  if (!totalWeight) return null;
  const threshold = q * totalWeight;
  let cumulative = 0;
  for (const sample of sorted) {
    cumulative += sample.weight;
    if (cumulative >= threshold) return sample.rate;
  }
  return sorted[sorted.length - 1].rate;
};

/**
 * 用量稳定性画像：每个订阅近 33 天（快照保留期）的日用量序列统计。
 * 每个相邻快照区间是一个样本，日用量率 = diff / gapDays，权重 = gapDays；
 * 零用量日是真实样本计入，重置区间排除。覆盖天数不足 4 天标「数据不足」。
 * 分类：CV（标准差/日均）< 0.5 稳定型，0.5–1 波动型，> 1 突发型。
 * 按周期总用量降序。
 */
export function computeStabilityProfiles(history = []) {
  const { intervals } = subIntervals(history);
  const bySub = new Map();
  for (const interval of intervals) {
    if (interval.reset) continue;
    if (!bySub.has(interval.id)) {
      bySub.set(interval.id, { id: interval.id, name: interval.name, samples: [] });
    }
    const row = bySub.get(interval.id);
    row.name = interval.name;
    row.samples.push({ rate: interval.diff / interval.gapDays, weight: interval.gapDays });
  }

  return [...bySub.values()]
    .map((row) => {
      const coveredDays = row.samples.reduce((a, s) => a + s.weight, 0);
      const totalBytes = row.samples.reduce((a, s) => a + s.rate * s.weight, 0);
      const avgDaily = coveredDays > 0 ? totalBytes / coveredDays : 0;
      const base = {
        id: row.id,
        name: row.name,
        coveredDays,
        totalBytes: Math.round(totalBytes),
        avgDaily: Math.round(avgDaily),
        medianDaily: null,
        p90Daily: null,
        cv: null,
        category: null,
        note: null,
      };
      if (coveredDays < 4) return { ...base, note: '数据不足' };
      if (!(avgDaily > 0)) return { ...base, note: '近期无用量' };
      const variance =
        row.samples.reduce((a, s) => a + s.weight * (s.rate - avgDaily) ** 2, 0) / coveredDays;
      const cv = Math.sqrt(variance) / avgDaily;
      return {
        ...base,
        medianDaily: Math.round(weightedQuantile(row.samples, 0.5)),
        p90Daily: Math.round(weightedQuantile(row.samples, 0.9)),
        cv: Math.round(cv * 100) / 100,
        category: cv < 0.5 ? '稳定型' : cv <= 1 ? '波动型' : '突发型',
      };
    })
    .sort((a, b) => b.totalBytes - a.totalBytes || a.name.localeCompare(b.name));
}

/**
 * 本月用量预测（北京时间）。
 *
 * 口径：本月已用 = 各订阅区间用量按天均摊后落在本月日期内的部分之和
 * （今天未过完的部分已包含在内，快照每 25 分钟更新）。
 * 日均取最近 7 个完整日（不含今天，避免今天只过了一半把日均拉低），
 * 完整日样本不足 3 天时不给预测数字，只报本月已用并标注数据不足。
 * 预计月底 = 本月已用 + 日均 × 本月剩余天数，剩余天数含今天还没过的部分
 * （按当前时刻折算，如 1 号 22:30 还剩约 30.06 天）。
 * 快照最早日期晚于本月 1 号时，月初用量没被记录，coverageNote 如实标注。
 */
export function computeMonthForecast(history = [], now = Date.now()) {
  const shifted = new Date(now + BEIJING_OFFSET_MS);
  const year = shifted.getUTCFullYear();
  const month = shifted.getUTCMonth();
  const dayOfMonth = shifted.getUTCDate();
  const daysInMonth = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const monthStart = `${year}-${pad2(month + 1)}-01`;
  const monthPrefix = `${year}-${pad2(month + 1)}-`;
  const elapsedToday =
    (shifted.getUTCHours() * 3600 + shifted.getUTCMinutes() * 60 + shifted.getUTCSeconds()) / 86400;
  const remainingDays = daysInMonth - dayOfMonth + (1 - elapsedToday);

  const { points, intervals } = subIntervals(history);

  // 按天分配：区间用量均摊到 (startDate, endDate] 的每一天，与用量环比同一口径
  const bySubDay = new Map(); // id -> { name, days: Map<date, bytes> }
  for (const interval of intervals) {
    if (interval.reset) continue;
    if (!bySubDay.has(interval.id)) {
      bySubDay.set(interval.id, { id: interval.id, name: interval.name, days: new Map() });
    }
    const row = bySubDay.get(interval.id);
    row.name = interval.name;
    const perDay = interval.diff / interval.gapDays;
    const startTime = Date.parse(interval.startDate);
    for (let d = 1; d <= interval.gapDays; d++) {
      const key = dateKeyOf(startTime + d * DAY_MS);
      row.days.set(key, (row.days.get(key) || 0) + perDay);
    }
  }

  // 最近 7 个完整日（昨天往前数 7 天）的日期键
  const todayKey = `${year}-${pad2(month + 1)}-${pad2(dayOfMonth)}`;
  const completeDayKeys = Array.from({ length: 7 }, (_, i) =>
    dateKeyOf(Date.parse(todayKey) - (i + 1) * DAY_MS),
  );

  const rows = [...bySubDay.values()]
    .map((row) => {
      let monthBytes = 0;
      for (const [date, bytes] of row.days) {
        if (date.startsWith(monthPrefix)) monthBytes += bytes;
      }
      const coveredCompleteDays = completeDayKeys.filter((key) => row.days.has(key));
      const sampleDays = coveredCompleteDays.length;
      const avgDaily = sampleDays >= 3
        ? coveredCompleteDays.reduce((a, key) => a + row.days.get(key), 0) / sampleDays
        : null;
      return {
        id: row.id,
        name: row.name,
        monthBytes: Math.round(monthBytes),
        avgDaily: avgDaily === null ? null : Math.round(avgDaily),
        sampleDays,
        forecastBytes: avgDaily === null
          ? null
          : Math.round(monthBytes + avgDaily * remainingDays),
      };
    })
    .filter((row) => row.monthBytes > 0 || (row.avgDaily || 0) > 0)
    .sort((a, b) => (b.forecastBytes ?? b.monthBytes) - (a.forecastBytes ?? a.monthBytes));

  const totalMonthBytes = rows.reduce((a, r) => a + r.monthBytes, 0);

  // 总日均按全部订阅合计的完整日用量算，覆盖天数以任一订阅有记录为准
  const totalByDay = new Map();
  for (const row of bySubDay.values()) {
    for (const [date, bytes] of row.days) {
      totalByDay.set(date, (totalByDay.get(date) || 0) + bytes);
    }
  }
  const coveredTotalDays = completeDayKeys.filter((key) => totalByDay.has(key));
  const totalSampleDays = coveredTotalDays.length;
  const totalAvgDaily = totalSampleDays >= 3
    ? coveredTotalDays.reduce((a, key) => a + totalByDay.get(key), 0) / totalSampleDays
    : null;
  const totalForecastBytes = totalAvgDaily === null
    ? null
    : Math.round(totalMonthBytes + totalAvgDaily * remainingDays);

  for (const row of rows) {
    row.share = row.forecastBytes !== null && totalForecastBytes > 0
      ? Math.round((row.forecastBytes / totalForecastBytes) * 1000) / 10
      : totalMonthBytes > 0
        ? Math.round((row.monthBytes / totalMonthBytes) * 1000) / 10
        : 0;
  }

  const earliestDate = points[0]?.date || null;
  return {
    monthLabel: `${year}年${month + 1}月`,
    dayOfMonth,
    daysInMonth,
    remainingDays: Math.round(remainingDays * 100) / 100,
    totalMonthBytes,
    totalAvgDaily: totalAvgDaily === null ? null : Math.round(totalAvgDaily),
    totalForecastBytes,
    sampleDays: totalSampleDays,
    coverageNote: earliestDate && earliestDate > monthStart
      ? `快照从 ${earliestDate} 起记录，月初用量未计入`
      : null,
    rows,
  };
}
