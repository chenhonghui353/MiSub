/**
 * 流量分析页计算：本月用量预测。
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

// ---- 每日总量序列（逐订阅差分、间隔均摊到每一天）----
function dailyTotals(history) {
  const { intervals } = subIntervals(history);
  const byDay = new Map();
  for (const interval of intervals) {
    if (interval.reset) continue;
    const perDay = interval.diff / interval.gapDays;
    const startTime = Date.parse(interval.startDate);
    for (let d = 1; d <= interval.gapDays; d++) {
      const key = dateKeyOf(startTime + d * DAY_MS);
      byDay.set(key, (byDay.get(key) || 0) + perDay);
    }
  }
  return [...byDay.entries()]
    .map(([date, bytes]) => ({ date, bytes }))
    .sort((a, b) => a.date.localeCompare(b.date));
}

const beijingTodayKey = (now) => {
  const shifted = new Date(now + BEIJING_OFFSET_MS);
  return `${shifted.getUTCFullYear()}-${pad2(shifted.getUTCMonth() + 1)}-${pad2(shifted.getUTCDate())}`;
};

// 线性插值分位数（与常见统计口径一致）
export function percentile(sortedValues, p) {
  if (!sortedValues.length) return null;
  if (sortedValues.length === 1) return sortedValues[0];
  const rank = (p / 100) * (sortedValues.length - 1);
  const low = Math.floor(rank);
  const high = Math.ceil(rank);
  if (low === high) return sortedValues[low];
  return sortedValues[low] + (sortedValues[high] - sortedValues[low]) * (rank - low);
}

/**
 * 每日用量分位数带：完整日（不含今天）算 P25/P50/P75/P90。
 * 完整日 <7 天不给区间，只报天数。todayStatus 是今天目前累计与
 * P25–P75 区间的对照（今天未过完，不能当全天结论，界面措辞须注明）。
 */
export function computeDailyQuantileBand(history = [], now = Date.now()) {
  const todayKey = beijingTodayKey(now);
  const days = dailyTotals(history);
  const complete = days.filter((d) => d.date < todayKey);
  const today = days.find((d) => d.date === todayKey) || null;
  if (complete.length < 7) {
    return { sufficient: false, days: complete.length, todayBytes: today ? Math.round(today.bytes) : null };
  }
  const values = complete.map((d) => d.bytes).sort((a, b) => a - b);
  const p25 = percentile(values, 25);
  const p50 = percentile(values, 50);
  const p75 = percentile(values, 75);
  const p90 = percentile(values, 90);
  const todayBytes = today ? today.bytes : null;
  return {
    sufficient: true,
    days: complete.length,
    p25: Math.round(p25),
    p50: Math.round(p50),
    p75: Math.round(p75),
    p90: Math.round(p90),
    todayBytes: todayBytes === null ? null : Math.round(todayBytes),
    todayStatus: todayBytes === null ? null
      : todayBytes > p75 ? 'high' : todayBytes < p25 ? 'low' : 'in',
  };
}

// ---- 中国法定节假日（放假日期含连休周末；调休上班日算工作日）----
// 来源：国务院办公厅《关于2026年部分节假日安排的通知》（2025-11-04，
// 国办发明电〔2025〕7号）与《关于2027年部分节假日安排的通知》
// （2026-11-05，国办发明电〔2026〕10号）。只覆盖核实过的 2026、2027 两年，
// 覆盖外日期不参与节假日对比。
export const HOLIDAY_COVERAGE_YEARS = [2026, 2027];
const HOLIDAY_RANGES = [
  // 2026
  ['2026-01-01', '2026-01-03'], ['2026-02-15', '2026-02-23'],
  ['2026-04-04', '2026-04-06'], ['2026-05-01', '2026-05-05'],
  ['2026-06-19', '2026-06-21'], ['2026-09-25', '2026-09-27'],
  ['2026-10-01', '2026-10-07'],
  // 2027
  ['2027-01-01', '2027-01-03'], ['2027-02-05', '2027-02-13'],
  ['2027-04-03', '2027-04-05'], ['2027-05-01', '2027-05-05'],
  ['2027-06-09', '2027-06-09'], ['2027-09-15', '2027-09-15'],
  ['2027-10-01', '2027-10-07'],
];
const MAKEUP_WORKDAYS = new Set([
  '2026-01-04', '2026-02-14', '2026-02-28', '2026-05-09', '2026-09-20', '2026-10-10',
  '2027-01-31', '2027-02-14', '2027-05-08', '2027-09-26', '2027-10-09',
]);
const HOLIDAY_DAYS = new Set();
for (const [start, end] of HOLIDAY_RANGES) {
  for (let t = Date.parse(start); t <= Date.parse(end); t += DAY_MS) {
    HOLIDAY_DAYS.add(dateKeyOf(t));
  }
}

// 'holiday' | 'weekend' | 'workday'；覆盖外年份返回 null
export function classifyDay(dateKey) {
  const year = Number(String(dateKey).slice(0, 4));
  if (!HOLIDAY_COVERAGE_YEARS.includes(year)) return null;
  if (MAKEUP_WORKDAYS.has(dateKey)) return 'workday';
  if (HOLIDAY_DAYS.has(dateKey)) return 'holiday';
  const weekday = new Date(Date.parse(dateKey)).getUTCDay();
  return weekday === 0 || weekday === 6 ? 'weekend' : 'workday';
}

/**
 * 节假日用量对比：完整日按工作日/周末/法定节假日分组。
 * 某类 <2 天标样本不足、不给倍数；倍数相对工作日日均。
 */
export function computeHolidayCompare(history = [], now = Date.now()) {
  const todayKey = beijingTodayKey(now);
  const groups = {
    workday: { key: 'workday', label: '工作日', days: 0, total: 0 },
    weekend: { key: 'weekend', label: '周末', days: 0, total: 0 },
    holiday: { key: 'holiday', label: '法定节假日', days: 0, total: 0 },
  };
  for (const day of dailyTotals(history)) {
    if (day.date >= todayKey) continue; // 只算完整日
    const kind = classifyDay(day.date);
    if (!kind) continue;
    groups[kind].days += 1;
    groups[kind].total += day.bytes;
  }
  const rows = Object.values(groups).map((g) => ({
    key: g.key,
    label: g.label,
    days: g.days,
    avgBytes: g.days ? Math.round(g.total / g.days) : null,
    sufficient: g.days >= 2,
    ratio: null,
  }));
  const base = rows[0];
  for (const row of rows) {
    if (row.key !== 'workday' && row.sufficient && base.sufficient && base.avgBytes > 0) {
      row.ratio = Math.round((row.avgBytes / base.avgBytes) * 100) / 100;
    }
  }
  const maxAvg = Math.max(...rows.map((r) => r.avgBytes || 0), 1);
  for (const row of rows) {
    row.width = row.avgBytes ? Math.max(3, (row.avgBytes / maxAvg) * 100) : 0;
  }
  return { rows, coverageYears: HOLIDAY_COVERAGE_YEARS };
}
