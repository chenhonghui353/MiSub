<script setup>
import { computed, onMounted, ref, watch } from 'vue';
import { buildCompareSeries } from '../../../lib/subCompare.js';

const props = defineProps({
  subscriptions: { type: Array, default: () => [] },
  manualNodeCount: { type: Number, default: 0 },
  profileCount: { type: Number, default: 0 },
  history: { type: Array, default: () => [] },
  periodUsage: { type: Object, default: null },
  lastUpdated: { type: Number, default: null },
  isRefreshing: { type: Boolean, default: false },
});


const REASONABLE_LIMIT = 10 * 1024 ** 5; // 10 PB，超过视为无限流量不计入

const formatBytes = (bytes) => {
  if (!bytes || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
  let i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  let value = bytes / 1024 ** i;
  if (value >= 999.9995 && i < units.length - 1) { value /= 1024; i += 1; }
  return i === 0 ? `${Math.round(value)} B` : `${value.toFixed(3)} ${units[i]}`;
};

// 预计耗尽日期：完整年月日，如 2027年1月15日（超过 100 年不再给具体日期）
const formatEstDate = (estDays) => {
  if (estDays === null || estDays === undefined) return null;
  if (estDays > 36500) return '100 年以后';
  const d = new Date(Date.now() + estDays * 86400000);
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`;
};

const trafficOf = (sub) => {
  const info = sub?.userInfo;
  if (!info || !(info.total > 0) || info.total >= REASONABLE_LIMIT) return null;
  const used = (info.upload || 0) + (info.download || 0);
  return {
    used,
    total: info.total,
    remaining: Math.max(0, info.total - used),
    percent: Math.min(100, (used / info.total) * 100),
  };
};

// 两次快照间的真实用量：只对前后都存在的订阅逐个做差，新加入订阅的
// 存量已用只建基线、不算当天用量；单个订阅重置（负差）忽略该订阅。
const snapshotUsageDiff = (current, previous) => {
  if (!current?.subs || !previous?.subs) return null;
  let diff = 0;
  let common = 0;
  for (const [id, cur] of Object.entries(current.subs)) {
    const prev = previous.subs[id];
    if (!prev) continue;
    common++;
    if (cur.used > prev.used) diff += cur.used - prev.used;
  }
  return common ? diff : null;
};

const enabledSubs = computed(() => props.subscriptions.filter((s) => s.enabled));
const trafficSubs = computed(() =>
  enabledSubs.value
    .map((sub) => ({ sub, traffic: trafficOf(sub) }))
    .filter((x) => x.traffic)
);

const totalTraffic = computed(() => {
  const used = trafficSubs.value.reduce((a, x) => a + x.traffic.used, 0);
  const total = trafficSubs.value.reduce((a, x) => a + x.traffic.total, 0);
  return {
    used,
    total,
    remaining: Math.max(0, total - used),
    percent: total > 0 ? Math.min(100, (used / total) * 100) : 0,
    hasData: total > 0,
  };
});

const totalNodes = computed(
  () =>
    props.subscriptions.reduce((a, s) => a + (s.nodeCount || 0), 0) +
    props.manualNodeCount
);

const nearestExpiry = computed(() => {
  const now = Date.now();
  let best = null;
  for (const sub of enabledSubs.value) {
    const expire = sub.userInfo?.expire;
    if (!expire) continue;
    const days = Math.ceil((expire * 1000 - now) / 86400000);
    if (days > 3650) continue;
    if (!best || days < best.days) best = { name: sub.name || '未命名订阅', days };
  }
  return best;
});

const stats = computed(() => [
  {
    label: '订阅',
    value: `${enabledSubs.value.length} / ${props.subscriptions.length}`,
    sub: '已启用 / 总数',
  },
  { label: '节点', value: totalNodes.value, sub: `含手动节点 ${props.manualNodeCount}` },
  { label: '订阅组', value: props.profileCount, sub: 'Profiles' },
  {
    label: '最近到期',
    value: nearestExpiry.value
      ? nearestExpiry.value.days < 0
        ? '已过期'
        : `${nearestExpiry.value.days} 天`
      : '—',
    sub: nearestExpiry.value ? nearestExpiry.value.name : '暂无到期信息',
    warn: nearestExpiry.value && nearestExpiry.value.days <= 7,
  },
]);

// 各订阅流量使用率（条形图，按使用率从高到低）
const usageBars = computed(() =>
  [...trafficSubs.value].sort((a, b) => b.traffic.percent - a.traffic.percent)
);

// 顶部状态一句话
const statusLine = computed(() => {
  const alerts = [];
  const expiringSoon = enabledSubs.value.filter((sub) => {
    const expire = sub.userInfo?.expire;
    if (!expire) return false;
    const days = Math.ceil((expire * 1000 - Date.now()) / 86400000);
    return days <= 7;
  }).length;
  const highUsage = trafficSubs.value.filter((x) => x.traffic.percent >= 80).length;
  const disabled = props.subscriptions.length - enabledSubs.value.length;
  if (expiringSoon) alerts.push({ text: `${expiringSoon} 个订阅 7 天内到期`, level: 'warn' });
  if (highUsage) alerts.push({ text: `${highUsage} 个订阅流量已用超 80%`, level: 'warn' });
  if (disabled) alerts.push({ text: `${disabled} 个订阅已禁用`, level: 'muted' });
  const latestDaily = dailySeries.value[dailySeries.value.length - 1];
  if (latestDaily && anomalyDates.value.has(latestDaily.date)) {
    alerts.push({ text: `最近一天用量异常偏高（${formatBytes(latestDaily.bytes)}）`, level: 'warn' });
  }
  return {
    ok: alerts.length === 0,
    text: alerts.length
      ? alerts.map((a) => a.text).join(' · ')
      : `${enabledSubs.value.length} 个订阅全部正常`,
  };
});

const updatedText = computed(() => {
  if (props.isRefreshing) return '正在更新…';
  if (!props.lastUpdated) return '';
  const d = new Date(props.lastUpdated);
  return `更新于 ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
});

// 流量趋势：每日用量 = 相邻两天各订阅已用之差（新订阅存量不计，重置负差忽略）
const trend = computed(() => {
  const points = [...props.history].sort((a, b) => a.date.localeCompare(b.date));
  const daily = [];
  for (let i = 1; i < points.length; i++) {
    const diff = snapshotUsageDiff(points[i], points[i - 1]) ?? (points[i].totalUsed - points[i - 1].totalUsed);
    const gapDays = Math.max(1, Math.round((new Date(points[i].date) - new Date(points[i - 1].date)) / 86400000));
    if (diff >= 0) daily.push({ date: points[i].date, bytes: diff / gapDays });
  }
  const recent = daily.slice(-14);
  const max = Math.max(...recent.map((d) => d.bytes), 1);
  const last7 = daily.slice(-7);
  const avgDaily = last7.length ? last7.reduce((a, d) => a + d.bytes, 0) / last7.length : 0;
  const estDays = avgDaily > 0 && totalTraffic.value.remaining > 0
    ? Math.floor(totalTraffic.value.remaining / avgDaily)
    : null;
  // 折线图几何：viewBox 320x160，顶部留白放数值标签
  const W = 320, H = 160, padL = 6, padR = 10, padT = 20, padB = 20;
  const scaleMax = max * 1.15;
  const x = (i) => recent.length === 1 ? W / 2 : padL + (i / (recent.length - 1)) * (W - padL - padR);
  const y = (v) => padT + (1 - v / scaleMax) * (H - padT - padB);
  const chartPoints = recent.map((d, i) => ({
    ...d,
    label: d.date.slice(5).replace('-', '/'),
    anomaly: anomalyDates.value.has(d.date),
    x: x(i),
    y: y(d.bytes),
  }));
  const baseY = y(0);
  return {
    points: chartPoints,
    polyline: chartPoints.map((pt) => `${pt.x.toFixed(1)},${pt.y.toFixed(1)}`).join(' '),
    area: chartPoints.length > 1
      ? `${chartPoints[0].x.toFixed(1)},${baseY.toFixed(1)} ${chartPoints.map((pt) => `${pt.x.toFixed(1)},${pt.y.toFixed(1)}`).join(' ')} ${chartPoints[chartPoints.length - 1].x.toFixed(1)},${baseY.toFixed(1)}`
      : '',
    grid: [max, max / 2].map((v) => ({ y: y(v), label: formatBytes(v) })),
    avgY: avgDaily > 0 ? y(avgDaily) : null,
    baseY,
    showValues: recent.length <= 7,
    xLabels: recent.length === 0
      ? []
      : recent.length === 1
        ? [{ x: W / 2, label: chartPoints[0].label }]
        : [0, Math.floor((recent.length - 1) / 2), recent.length - 1]
            .filter((v, i, a) => a.indexOf(v) === i)
            .map((i) => ({ x: x(i), label: chartPoints[i].label })),
    maxBytes: recent.length ? max : 0,
    scaleMax,
    avgDaily,
    estDays,
    estDate: formatEstDate(estDays),
    recordedDays: points.length,
  };
});

// 折线图点选：默认看最新一天，点任意点切换
const selectedTrendDate = ref(null);
const activeTrendPoint = computed(() =>
  trend.value.points.find((pt) => pt.date === selectedTrendDate.value)
  || trend.value.points[trend.value.points.length - 1]
  || null
);
// 折线图拖动/悬停查看：按指针横坐标找最近的点
const onTrendScrub = (event) => {
  const pts = trend.value.points;
  if (!pts.length) return;
  const rect = event.currentTarget.getBoundingClientRect();
  const vx = ((event.clientX - rect.left) / rect.width) * 320;
  let nearest = pts[0];
  for (const pt of pts) {
    if (Math.abs(pt.x - vx) < Math.abs(nearest.x - vx)) nearest = pt;
  }
  selectedTrendDate.value = nearest.date;
};
// 各机场分线叠加（与总线共用纵轴）
const showSubLines = ref(localStorage.getItem('misubShowSubLines') === '1');
const toggleSubLines = () => {
  showSubLines.value = !showSubLines.value;
  localStorage.setItem('misubShowSubLines', showSubLines.value ? '1' : '0');
  if (!showSubLines.value) highlightedLine.value = null;
};
const highlightedLine = ref(null);
const SUB_LINE_COLORS = ['#0f766e', '#14b8a6', '#2dd4bf', '#38bdf8', '#818cf8', '#94a3b8', '#cbd5e1', '#5eead4'];
const trendSubLines = computed(() => {
  const dates = trend.value.points.map((pt) => pt.date);
  if (!dates.length || !trend.value.scaleMax) return [];
  const points = [...props.history].filter((h) => h.subs).sort((a, b) => a.date.localeCompare(b.date));
  const byDate = new Map();
  for (let i = 1; i < points.length; i++) {
    const gapDays = Math.max(1, Math.round((new Date(points[i].date) - new Date(points[i - 1].date)) / 86400000));
    const row = {};
    for (const [id, cur] of Object.entries(points[i].subs)) {
      const prev = points[i - 1].subs?.[id];
      if (!prev) continue;
      const diff = cur.used - prev.used;
      if (diff > 0) row[id] = { name: cur.name || '未命名订阅', bytes: diff / gapDays };
    }
    byDate.set(points[i].date, row);
  }
  const totals = new Map();
  for (const date of dates) {
    for (const [id, v] of Object.entries(byDate.get(date) || {})) {
      const cur = totals.get(id) || { id, name: v.name, bytes: 0 };
      cur.bytes += v.bytes;
      cur.name = v.name;
      totals.set(id, cur);
    }
  }
  const y = (v) => 20 + (1 - v / trend.value.scaleMax) * 120;
  return [...totals.values()]
    .sort((a, b) => b.bytes - a.bytes)
    .slice(0, SUB_LINE_COLORS.length)
    .map((sub, idx) => ({
      id: sub.id,
      name: sub.name,
      color: SUB_LINE_COLORS[idx],
      polyline: trend.value.points
        .map((pt) => `${pt.x.toFixed(1)},${y(byDate.get(pt.date)?.[sub.id]?.bytes || 0).toFixed(1)}`)
        .join(' '),
    }));
});

// 每日订阅流量排行：相邻快照各订阅用量差，按天分组（间隔>1天取日均）
const dailyRankings = computed(() => {
  const points = [...props.history].filter((h) => h.subs).sort((a, b) => a.date.localeCompare(b.date));
  const days = [];
  for (let i = 1; i < points.length; i++) {
    const gapDays = Math.max(1, Math.round((new Date(points[i].date) - new Date(points[i - 1].date)) / 86400000));
    const rows = [];
    for (const [id, cur] of Object.entries(points[i].subs)) {
      const prev = points[i - 1].subs?.[id];
      if (!prev) continue;
      const diff = cur.used - prev.used;
      if (diff > 0) rows.push({ id, name: cur.name || '未命名订阅', bytes: diff / gapDays });
    }
    if (!rows.length) continue;
    rows.sort((a, b) => b.bytes - a.bytes);
    const total = rows.reduce((a, r) => a + r.bytes, 0);
    const max = rows[0].bytes;
    days.push({
      date: points[i].date,
      label: points[i].date.slice(5).replace('-', '/'),
      gapDays,
      total,
      rows: rows.map((r, idx) => ({
        ...r,
        rank: idx + 1,
        width: Math.max(3, (r.bytes / max) * 100),
        share: total ? Math.round((r.bytes / total) * 100) : 0,
      })),
    });
  }
  return days.reverse(); // 最新在前，保留全部供周/月榜汇总
});
const selectedRankDate = ref(null);
const rankMode = ref('day'); // day | week | month
const periodRanking = computed(() => {
  if (rankMode.value === 'day' || !dailyRankings.value.length) return null;
  const span = rankMode.value === 'week' ? 7 : 30;
  const latest = new Date(dailyRankings.value[0].date).getTime();
  const byId = new Map();
  for (const day of dailyRankings.value) {
    if (latest - new Date(day.date).getTime() >= span * 86400000) continue;
    for (const row of day.rows) {
      const bytes = row.bytes * day.gapDays; // 还原周期内实际用量
      const cur = byId.get(row.id) || { id: row.id, name: row.name, bytes: 0 };
      cur.bytes += bytes;
      cur.name = row.name;
      byId.set(row.id, cur);
    }
  }
  const rows = [...byId.values()].sort((a, b) => b.bytes - a.bytes);
  if (!rows.length) return null;
  const total = rows.reduce((a, r) => a + r.bytes, 0);
  const max = rows[0].bytes;
  return {
    date: rankMode.value,
    label: rankMode.value === 'week' ? '近 7 天' : '近 30 天',
    gapDays: 1,
    total,
    rows: rows.map((r, idx) => ({
      ...r,
      rank: idx + 1,
      width: Math.max(3, (r.bytes / max) * 100),
      share: total ? Math.round((r.bytes / total) * 100) : 0,
    })),
  };
});
const activeRanking = computed(() =>
  rankMode.value === 'day'
    ? dailyRankings.value.find((d) => d.date === selectedRankDate.value) || dailyRankings.value[0] || null
    : periodRanking.value
);

// 每日总用量序列（异常检测与热力图共用）
const dailySeries = computed(() => {
  const points = [...props.history].sort((a, b) => a.date.localeCompare(b.date));
  const daily = [];
  for (let i = 1; i < points.length; i++) {
    const diff = snapshotUsageDiff(points[i], points[i - 1]) ?? (points[i].totalUsed - points[i - 1].totalUsed);
    const gapDays = Math.max(1, Math.round((new Date(points[i].date) - new Date(points[i - 1].date)) / 86400000));
    if (diff >= 0) daily.push({ date: points[i].date, bytes: diff / gapDays });
  }
  return daily;
});

// 用量异常：单日超过中位日用量 3 倍（至少攒够 4 天才判断）
const anomalyDates = computed(() => {
  const daily = dailySeries.value;
  if (daily.length < 4) return new Set();
  const sorted = [...daily].sort((a, b) => a.bytes - b.bytes);
  const median = sorted[Math.floor(sorted.length / 2)].bytes;
  if (median <= 0) return new Set();
  return new Set(daily.filter((d) => d.bytes > median * 3).map((d) => d.date));
});

// 用量环比：日（最近一天 vs 前一天）/ 周（近7天 vs 前7天）；每日记录只保留30天，不再做月环比
// 间隔多天的快照差按天均摊到每一天，再按日历窗口求和；上期覆盖不足一半时只报本期、不算百分比
const comparisons = computed(() => {
  const points = [...props.history].sort((a, b) => a.date.localeCompare(b.date));
  const byDay = new Map();
  for (let i = 1; i < points.length; i++) {
    const diff = snapshotUsageDiff(points[i], points[i - 1]) ?? (points[i].totalUsed - points[i - 1].totalUsed);
    if (diff < 0) continue;
    const start = new Date(points[i - 1].date);
    const end = new Date(points[i].date);
    const gapDays = Math.max(1, Math.round((end - start) / 86400000));
    for (let d = 1; d <= gapDays; d++) {
      const day = new Date(start.getTime() + d * 86400000);
      const key = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`;
      byDay.set(key, (byDay.get(key) || 0) + diff / gapDays);
    }
  }
  if (!byDay.size) return [];
  const latest = [...byDay.keys()].sort().pop();
  const latestTime = new Date(latest).getTime();
  const sumWindow = (fromOffset, toOffset) => {
    let sum = 0;
    let covered = 0;
    for (let offset = fromOffset; offset < toOffset; offset++) {
      const day = new Date(latestTime - offset * 86400000);
      const key = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`;
      if (byDay.has(key)) { sum += byDay.get(key); covered++; }
    }
    return { sum, covered };
  };
  const defs = [
    { key: 'day', label: '日环比', curLabel: '最近一天', prevLabel: '前一天', days: 1 },
    { key: 'week', label: '周环比', curLabel: '近 7 天', prevLabel: '前 7 天', days: 7 },
  ];
  return defs.map((def) => {
    const cur = sumWindow(0, def.days);
    const prev = sumWindow(def.days, def.days * 2);
    const enough = prev.covered >= Math.ceil(def.days / 2) && prev.sum > 0;
    const pct = enough ? ((cur.sum - prev.sum) / prev.sum) * 100 : null;
    return { ...def, cur: cur.sum, curCovered: cur.covered, prev: prev.sum, prevCovered: prev.covered, pct };
  });
});

// 一天内时段消耗：后端按小时快照分配到凌晨 / 上午 / 下午 / 晚上
const PERIOD_RANGE_KEYS = ['today', 'yesterday', 'last7', 'last30'];
const savedPeriodRange = localStorage.getItem('misubPeriodRange');
const periodRange = ref(PERIOD_RANGE_KEYS.includes(savedPeriodRange) ? savedPeriodRange : 'today');
const setPeriodRange = (key) => {
  periodRange.value = key;
  localStorage.setItem('misubPeriodRange', key);
};
const activePeriod = computed(() =>
  props.periodUsage?.ranges?.find((range) => range.key === periodRange.value)
  || props.periodUsage?.ranges?.[0]
  || null
);
const todayPeriod = computed(() =>
  props.periodUsage?.ranges?.find((range) => range.key === 'today') || null
);
const periodMaxBytes = computed(() =>
  Math.max(...(activePeriod.value?.buckets || []).map((bucket) => bucket.bytes), 1)
);
const periodBucketColors = {
  night: '#64748b',
  morning: '#2dd4bf',
  afternoon: '#14b8a6',
  evening: '#0f766e',
};
const formatPeriodRecordTime = (timestamp) => {
  if (!timestamp) return '';
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date(timestamp));
};

// 流量日历热力图：近 30 天，一格一天
const heatmap = computed(() => {
  const byDate = new Map(dailySeries.value.map((d) => [d.date, d.bytes]));
  const max = Math.max(...dailySeries.value.map((d) => d.bytes), 1);
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const earliest = new Date(today);
  earliest.setDate(earliest.getDate() - 29);
  // 从近30天第一天所在周的周一开始对齐
  const start = new Date(earliest);
  start.setDate(start.getDate() - ((start.getDay() + 6) % 7));
  const weekCount = Math.ceil(((today - start) / 86400000 + 1) / 7);
  const weeks = [];
  for (let w = 0; w < weekCount; w++) {
    const week = [];
    for (let d = 0; d < 7; d++) {
      const date = new Date(start);
      date.setDate(start.getDate() + w * 7 + d);
      const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
      const bytes = byDate.get(key);
      const future = date > today || date < earliest;
      let level = -1; // -1 无数据
      if (bytes !== undefined) {
        const ratio = bytes / max;
        level = bytes === 0 ? 0 : ratio <= 0.25 ? 1 : ratio <= 0.5 ? 2 : ratio <= 0.75 ? 3 : 4;
      }
      week.push({ key, label: key.slice(5).replace('-', '/'), bytes, level, future, anomaly: anomalyDates.value.has(key) });
    }
    weeks.push(week);
  }
  const weekTotal = dailySeries.value.slice(-7).reduce((a, d) => a + d.bytes, 0);
  return { weeks, weekTotal };
});

// 每个订阅的流量耗尽预测（近 7 天日均）
// 每个订阅单独取自己在窗口内的首尾快照：新加入的订阅没有窗口首日记录、
// 某天刷新失败的订阅没有最新记录时，也不能整行消失。
const forecasts = computed(() => {
  const points = [...props.history].filter((h) => h.subs).sort((a, b) => a.date.localeCompare(b.date));
  if (!points.length) return [];
  const lastDate = points[points.length - 1].date;
  const cutoff = new Date(lastDate).getTime() - 7 * 86400000;
  const rows = [];
  for (const sub of enabledSubs.value) {
    const traffic = trafficOf(sub);
    const subPoints = points.filter(
      (h) => new Date(h.date).getTime() >= cutoff && h.subs?.[sub.id]
    );
    const base = {
      id: sub.id,
      name: sub.name || '未命名订阅',
      remaining: traffic?.remaining ?? 0,
      avgDaily: 0,
      estDays: null,
      estDate: null,
      spanDays: 0,
      note: null,
    };
    if (!traffic) {
      rows.push({ ...base, note: '暂无流量信息' });
      continue;
    }
    if (subPoints.length < 2) {
      rows.push({ ...base, note: '数据不足' });
      continue;
    }
    const first = subPoints[0];
    const last = subPoints[subPoints.length - 1];
    const spanDays = Math.round((new Date(last.date) - new Date(first.date)) / 86400000);
    if (spanDays < 1) {
      rows.push({ ...base, note: '数据不足' });
      continue;
    }
    const usedDiff = last.subs[sub.id].used - first.subs[sub.id].used;
    if (usedDiff < 0) {
      rows.push({ ...base, spanDays, note: '流量已重置' });
      continue;
    }
    const avgDaily = usedDiff / spanDays;
    const estDays = avgDaily > 0 ? Math.floor(traffic.remaining / avgDaily) : null;
    rows.push({
      ...base,
      avgDaily,
      estDays,
      estDate: formatEstDate(estDays),
      spanDays,
      note: avgDaily > 0 ? null : '近期无用量',
    });
  }
  return rows.sort((a, b) => (a.estDays ?? Infinity) - (b.estDays ?? Infinity));
});

// 双机场对比：任选两个订阅并排看剩余/到期/日均 + 每日用量叠加折线
const COMPARE_COLORS = ['#0f766e', '#0284c7'];
const compareDays = ref(7);
const loadCompareSelection = () => {
  try {
    const saved = JSON.parse(localStorage.getItem('misubCompareSubs') || 'null');
    return Array.isArray(saved) ? saved.slice(0, 2) : [];
  } catch {
    return [];
  }
};
const compareSelection = ref(loadCompareSelection());
const compareCandidates = computed(() =>
  [...trafficSubs.value].sort((a, b) => b.traffic.remaining - a.traffic.remaining)
);
const compareIds = computed(() => {
  const valid = compareSelection.value.filter((id) =>
    compareCandidates.value.some((x) => x.sub.id === id)
  );
  const ids = [...new Set(valid)];
  for (const candidate of compareCandidates.value) {
    if (ids.length >= 2) break;
    if (!ids.includes(candidate.sub.id)) ids.push(candidate.sub.id);
  }
  return ids.slice(0, 2);
});
const setCompareId = (slot, id) => {
  const ids = [...compareIds.value];
  const other = 1 - slot;
  if (ids[other] === id) ids[other] = ids[slot];
  ids[slot] = id;
  compareSelection.value = ids;
  localStorage.setItem('misubCompareSubs', JSON.stringify(ids));
};
const expiryText = (sub) => {
  const expire = sub?.userInfo?.expire;
  if (!expire) return '无到期信息';
  const days = Math.ceil((expire * 1000 - Date.now()) / 86400000);
  if (days > 3650) return '长期有效';
  const date = new Date(expire * 1000);
  const label = `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日`;
  return days < 0 ? `${label}（已过期）` : `${label}（剩 ${days} 天）`;
};
const compareData = computed(() => {
  const [idA, idB] = compareIds.value;
  if (!idA || !idB) return null;
  const series = buildCompareSeries(props.history, idA, idB, compareDays.value);
  const W = 320, H = 150, padL = 6, padR = 10, padT = 16, padB = 20;
  const scaleMax = Math.max(series.max * 1.15, 1);
  const x = (i) => series.dates.length === 1 ? W / 2 : padL + (i / (series.dates.length - 1)) * (W - padL - padR);
  const y = (v) => padT + (1 - (v || 0) / scaleMax) * (H - padT - padB);
  const toPoints = (values) => values.map((v, i) => ({ x: x(i), y: y(v), bytes: v }));
  const forecastById = new Map(forecasts.value.map((row) => [row.id, row]));
  const sides = [idA, idB].map((id, idx) => {
    const candidate = compareCandidates.value.find((x) => x.sub.id === id);
    const summary = idx === 0 ? series.summaryA : series.summaryB;
    const points = toPoints(idx === 0 ? series.a : series.b);
    return {
      id,
      color: COMPARE_COLORS[idx],
      sub: candidate?.sub || null,
      traffic: candidate?.traffic || null,
      expiry: expiryText(candidate?.sub),
      avgDaily: forecastById.get(id)?.avgDaily || summary.avgDaily,
      periodTotal: summary.total,
      coveredDays: summary.coveredDays,
      points,
      polyline: points.map((pt) => `${pt.x.toFixed(1)},${pt.y.toFixed(1)}`).join(' '),
    };
  });
  return {
    dates: series.dates,
    labels: series.dates.map((date) => date.slice(5).replace('-', '/')),
    sides,
    max: series.max,
    baseY: y(0),
    gridLabel: series.max > 0 ? formatBytes(series.max) : '',
    gridY: y(series.max),
  };
});
const selectedCompareIndex = ref(null);
const activeCompareIndex = computed(() => {
  const count = compareData.value?.dates.length || 0;
  if (!count) return null;
  const idx = selectedCompareIndex.value;
  return idx !== null && idx >= 0 && idx < count ? idx : count - 1;
});
const onCompareScrub = (event) => {
  const data = compareData.value;
  if (!data?.dates.length) return;
  const rect = event.currentTarget.getBoundingClientRect();
  const vx = ((event.clientX - rect.left) / rect.width) * 320;
  let nearest = 0;
  data.sides[0].points.forEach((pt, i) => {
    if (Math.abs(pt.x - vx) < Math.abs(data.sides[0].points[nearest].x - vx)) nearest = i;
  });
  selectedCompareIndex.value = nearest;
};

// Cloudflare 额度小部件：打开概览只读一次缓存，点刷新才查 Cloudflare 并写缓存
const cfQuota = ref(null); // { configured, cached, limits, resetAt }
const cfQuotaLoading = ref(false);
const cfQuotaError = ref('');
const fetchCfQuota = async (refresh = false) => {
  if (cfQuotaLoading.value) return;
  cfQuotaLoading.value = true;
  if (refresh) cfQuotaError.value = '';
  try {
    const res = await fetch(refresh ? '/api/cf_quota?refresh=1' : '/api/cf_quota');
    const data = await res.json().catch(() => null);
    if (!res.ok || !data?.success) {
      if (refresh) cfQuotaError.value = data?.message || `查询失败（HTTP ${res.status}）`;
      return;
    }
    cfQuota.value = data;
  } catch {
    if (refresh) cfQuotaError.value = '查询失败：网络错误';
  } finally {
    cfQuotaLoading.value = false;
  }
};
onMounted(() => { fetchCfQuota(false); });
const CF_QUOTA_ROWS = [
  { key: 'read', label: 'KV 读取' },
  { key: 'write', label: 'KV 写入' },
  { key: 'delete', label: 'KV 删除' },
  { key: 'list', label: 'KV 列出' },
];
const cfQuotaRows = computed(() => {
  const operations = cfQuota.value?.cached?.operations;
  if (!operations) return [];
  return CF_QUOTA_ROWS.map((row) => ({ ...row, ...(operations[row.key] || { used: 0, limit: 0, percent: 0 }) }));
});
const cfQuotaStale = computed(() => {
  const date = cfQuota.value?.cached?.date;
  if (!date) return false;
  const now = new Date();
  const todayUtc = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}-${String(now.getUTCDate()).padStart(2, '0')}`;
  return date !== todayUtc;
});
const formatBeijingDateTime = (timestamp) => {
  if (!timestamp) return '';
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date(timestamp));
};
const cfQuotaBarColor = (percent) =>
  percent >= 95 ? 'bg-red-500' : percent >= 80 ? 'bg-amber-500' : 'bg-teal-500';

// 24 小时用量图：今日/昨日逐小时柱（数据来自时段统计同一次请求）
const hourlyUsage = computed(() => props.periodUsage?.hourly || null);
const hourlyMaxBytes = computed(() =>
  Math.max(
    ...(hourlyUsage.value?.today?.hours || []).map((slot) => slot.bytes),
    ...(hourlyUsage.value?.yesterday?.hours || []).map((slot) => slot.bytes),
    1,
  )
);
const selectedHour = ref(null);
const activeHour = computed(() => {
  if (selectedHour.value !== null) return selectedHour.value;
  return hourlyUsage.value?.today?.peakHour ?? hourlyUsage.value?.yesterday?.peakHour ?? null;
});
const activeHourDetail = computed(() => {
  const hour = activeHour.value;
  if (hour === null || !hourlyUsage.value) return null;
  return {
    hour,
    today: hourlyUsage.value.today?.hours?.[hour] || null,
    yesterday: hourlyUsage.value.yesterday?.hours?.[hour] || null,
  };
});

// 二级内容折叠状态（记住展开了哪几项）
const openSections = ref(JSON.parse(localStorage.getItem('overviewOpenSections') || '{}'));
const toggleSection = (key) => {
  openSections.value = { ...openSections.value, [key]: !openSections.value[key] };
  localStorage.setItem('overviewOpenSections', JSON.stringify(openSections.value));
};

// 概览模式：仪表盘（小部件网格全展开）/ 简洁（折叠列表），默认仪表盘
const overviewMode = ref(localStorage.getItem('misubOverviewMode') || 'dashboard');
const isDashboard = computed(() => overviewMode.value === 'dashboard');
const setOverviewMode = (mode) => {
  overviewMode.value = mode;
  localStorage.setItem('misubOverviewMode', mode);
};

// 概览布局自定义：折叠项排序/隐藏 + 流量大数字优先看已用还是剩余（存 localStorage）
const SECTION_DEFS = [
  { key: 'usage', label: '各订阅流量使用率' },
  { key: 'trend', label: '每日流量用量' },
  { key: 'periods', label: '时段流量消耗' },
  { key: 'compare', label: '用量环比' },
  { key: 'ranking', label: '订阅流量排行' },
  { key: 'subCompare', label: '双机场对比' },
  { key: 'heatmap', label: '流量日历' },
  { key: 'forecast', label: '流量耗尽预测' },
  { key: 'cfQuota', label: 'Cloudflare 额度' },
];
const DEFAULT_LAYOUT = { order: SECTION_DEFS.map((d) => d.key), hidden: [], trafficFirst: 'used' };
const loadLayout = () => {
  try {
    const saved = JSON.parse(localStorage.getItem('overviewLayoutV1') || 'null');
    if (!saved) return { ...DEFAULT_LAYOUT };
    const known = new Set(SECTION_DEFS.map((d) => d.key));
    const order = (Array.isArray(saved.order) ? saved.order : []).filter((k) => known.has(k));
    for (const d of SECTION_DEFS) {
      if (order.includes(d.key)) continue;
      if (d.key === 'periods') {
        const trendIndex = order.indexOf('trend');
        if (trendIndex >= 0) order.splice(trendIndex + 1, 0, d.key);
        else order.push(d.key);
      } else {
        order.push(d.key);
      }
    }
    const hidden = (Array.isArray(saved.hidden) ? saved.hidden : []).filter((k) => known.has(k));
    return { order, hidden, trafficFirst: saved.trafficFirst === 'remaining' ? 'remaining' : 'used' };
  } catch {
    return { ...DEFAULT_LAYOUT };
  }
};
const layout = ref(loadLayout());
const showLayoutPanel = ref(false);
const persistLayout = () => localStorage.setItem('overviewLayoutV1', JSON.stringify(layout.value));
const sectionOrderIndex = (key) => layout.value.order.indexOf(key);
const isSectionHidden = (key) => layout.value.hidden.includes(key);
const visibleSectionCount = computed(() => SECTION_DEFS.length - layout.value.hidden.length);
const orderedSectionDefs = computed(() =>
  layout.value.order.map((key) => SECTION_DEFS.find((d) => d.key === key)).filter(Boolean)
);
const moveSection = (key, dir) => {
  const order = [...layout.value.order];
  const i = order.indexOf(key);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= order.length) return;
  [order[i], order[j]] = [order[j], order[i]];
  layout.value = { ...layout.value, order };
  persistLayout();
};
const toggleSectionHidden = (key) => {
  const hidden = isSectionHidden(key)
    ? layout.value.hidden.filter((k) => k !== key)
    : [...layout.value.hidden, key];
  layout.value = { ...layout.value, hidden };
  persistLayout();
};
const setTrafficFirst = (mode) => {
  layout.value = { ...layout.value, trafficFirst: mode };
  persistLayout();
};
const resetLayout = () => {
  layout.value = { order: [...DEFAULT_LAYOUT.order], hidden: [], trafficFirst: 'used' };
  persistLayout();
};
const remainingFirst = computed(() => layout.value.trafficFirst === 'remaining');

const sectionSummaries = computed(() => ({
  usage: usageBars.value.length ? `最高 ${Math.max(...usageBars.value.map((x) => x.traffic.percent)).toFixed(0)}%` : '',
  trend: trend.value.avgDaily > 0
    ? `日均 ${formatBytes(trend.value.avgDaily)}${trend.value.estDate ? ` · 预计 ${trend.value.estDate} 耗尽` : ''}`
    : `已记录 ${trend.value.recordedDays} 天`,
  periods: todayPeriod.value?.total > 0
    ? `今日 ${formatBytes(todayPeriod.value.total)}`
    : (props.periodUsage?.entryCount ? '记录中' : '等待首次记录'),
  compare: comparisons.value.length && comparisons.value[0].pct !== null
    ? `日环比 ${comparisons.value[0].pct >= 0 ? '+' : ''}${comparisons.value[0].pct.toFixed(0)}%`
    : '数据记录中',
  ranking: dailyRankings.value.length
    ? `${dailyRankings.value[0].rows[0].name} ${formatBytes(dailyRankings.value[0].rows[0].bytes)}`
    : '数据记录中',
  heatmap: heatmap.value.weekTotal > 0 ? `近7天 ${formatBytes(heatmap.value.weekTotal)}` : '数据记录中',
  forecast: forecasts.value.length && forecasts.value[0].estDate
    ? `${forecasts.value[0].name} 预计 ${forecasts.value[0].estDate} 耗尽`
    : '数据记录中',
  subCompare: compareData.value
    ? compareData.value.sides.map((side) => side.sub?.name || '未命名订阅').join(' vs ')
    : '暂无可对比订阅',
  cfQuota: cfQuotaRows.value.length
    ? `写入 ${cfQuotaRows.value.find((row) => row.key === 'write')?.percent.toFixed(1)}%`
    : cfQuota.value && !cfQuota.value.configured
      ? '未配置令牌'
      : '点刷新查询',
}));

const barColor = (percent) =>
  percent >= 95 ? 'bg-red-500' : percent >= 80 ? 'bg-amber-500' : 'bg-emerald-500';


// 总流量大数字滚动动画
const animatedBytes = ref(0);
let countUpRaf = null;
watch(
  () => (remainingFirst.value ? totalTraffic.value.remaining : totalTraffic.value.used),
  (target) => {
    const from = animatedBytes.value;
    const start = performance.now();
    cancelAnimationFrame(countUpRaf);
    const tick = (now) => {
      const t = Math.min(1, (now - start) / 800);
      animatedBytes.value = from + (target - from) * (1 - (1 - t) ** 3);
      if (t < 1) countUpRaf = requestAnimationFrame(tick);
    };
    countUpRaf = requestAnimationFrame(tick);
  },
  { immediate: true }
);
</script>

<template>
  <section class="mx-auto mb-8 w-full space-y-4 sm:space-y-5" :class="isDashboard ? 'max-w-none' : 'max-w-3xl'">
    <!-- 状态一句话 + 更新时间 -->
    <div class="flex items-center justify-between gap-3 rounded-full bg-white/80 py-2 pl-4 pr-4 ring-1 ring-black/5 dark:bg-gray-900/70 dark:ring-white/5">
      <p class="flex min-w-0 items-center gap-2 text-sm font-medium" :class="statusLine.ok ? 'text-gray-700 dark:text-gray-200' : 'text-amber-600 dark:text-amber-400'">
        <span class="h-2 w-2 shrink-0 rounded-full" :class="statusLine.ok ? 'bg-emerald-500' : 'bg-amber-500'"></span>
        <span class="truncate">{{ statusLine.text }}</span>
      </p>
      <p v-if="updatedText" class="shrink-0 text-xs tabular-nums text-gray-500 dark:text-gray-400">{{ updatedText }}</p>
    </div>

    <div :class="isDashboard ? 'grid gap-4 lg:grid-cols-3' : 'space-y-4 sm:space-y-5'">
    <!-- 总流量：大数字 + 细进度条，一眼看清 -->
    <div class="relative overflow-hidden rounded-3xl bg-white/90 shadow-sm dark:bg-gray-900/70 ring-1 ring-black/5 dark:ring-white/5 px-5 py-5 sm:px-6" :class="isDashboard ? 'lg:col-span-2' : ''">
      <div class="absolute inset-x-0 top-0 h-[3px] bg-teal-500/70"></div>
      <div class="flex items-center justify-between">
        <p class="text-sm font-medium text-gray-500 dark:text-gray-400">{{ remainingFirst ? '剩余总流量' : '总流量' }}</p>
        <p v-if="totalTraffic.hasData && !isDashboard" class="rounded-full bg-emerald-50 px-2.5 py-0.5 text-sm font-semibold tabular-nums text-emerald-700 dark:bg-emerald-500/10 dark:text-emerald-300">
          {{ (remainingFirst ? 100 - totalTraffic.percent : totalTraffic.percent).toFixed(1) }}%
        </p>
      </div>
      <template v-if="totalTraffic.hasData">
        <div class="mt-2 flex items-center justify-between gap-4">
          <p class="min-w-0 tabular-nums text-gray-900 dark:text-white">
            <span class="text-[38px] font-semibold leading-none tracking-tight sm:text-5xl">{{ formatBytes(animatedBytes) }}</span>
            <span class="mt-1 block text-sm font-medium text-gray-400 sm:ml-1.5 sm:mt-0 sm:inline sm:text-base">/ {{ formatBytes(totalTraffic.total) }}</span>
          </p>
          <div v-if="isDashboard" class="relative shrink-0">
            <svg width="80" height="80" viewBox="0 0 88 88" class="-rotate-90 sm:h-[88px] sm:w-[88px]">
              <circle cx="44" cy="44" r="36" fill="none" stroke-width="9" class="stroke-emerald-100 dark:stroke-emerald-500/15" />
              <circle
                cx="44" cy="44" r="36" fill="none" stroke-width="9" stroke-linecap="round"
                class="stroke-emerald-500 transition-all duration-500"
                :stroke-dasharray="`${Math.max(remainingFirst ? 100 - totalTraffic.percent : totalTraffic.percent, 1) / 100 * 226.2} 226.2`"
              />
            </svg>
            <div class="absolute inset-0 flex flex-col items-center justify-center">
              <span class="text-lg font-bold tabular-nums leading-none text-gray-900 dark:text-white">{{ (remainingFirst ? 100 - totalTraffic.percent : totalTraffic.percent).toFixed(1) }}%</span>
              <span class="mt-1 text-[10px] text-gray-400">{{ remainingFirst ? '剩余' : '已用' }}</span>
            </div>
          </div>
        </div>
        <div class="mt-4 h-2.5 overflow-hidden rounded-full bg-emerald-100 dark:bg-emerald-500/15">
          <div
            class="h-full rounded-full transition-all duration-500"
            :class="barColor(totalTraffic.percent)"
            :style="{ width: Math.max(totalTraffic.percent, 1) + '%' }"
          ></div>
        </div>
        <div class="mt-4 grid grid-cols-2 gap-3">
          <div class="rounded-2xl bg-gray-50 px-3.5 py-2.5 dark:bg-white/5">
            <p class="text-xs text-gray-500 dark:text-gray-400">已用流量</p>
            <p class="mt-0.5 text-base font-semibold tabular-nums text-gray-800 dark:text-gray-100">{{ formatBytes(totalTraffic.used) }}</p>
          </div>
          <div class="rounded-2xl bg-emerald-50/80 px-3.5 py-2.5 dark:bg-emerald-500/10">
            <p class="text-xs text-emerald-600 dark:text-emerald-400">剩余流量</p>
            <p class="mt-0.5 text-base font-semibold tabular-nums text-emerald-700 dark:text-emerald-300">{{ formatBytes(totalTraffic.remaining) }}</p>
          </div>
        </div>
      </template>
      <p v-else class="mt-2 text-sm text-gray-400">
        暂无流量数据，刷新订阅后这里会显示总用量与剩余。
      </p>
    </div>

    <!-- 关键数字 -->
    <div class="grid grid-cols-2 gap-4" :class="isDashboard ? '' : 'lg:grid-cols-4'">
      <div
        v-for="stat in stats"
        :key="stat.label"
        class="rounded-3xl bg-white/90 shadow-sm dark:bg-gray-900/70 ring-1 ring-black/5 dark:ring-white/5 px-5 py-4"
      >
        <p class="text-xs font-semibold tracking-wider text-gray-500 dark:text-gray-400">{{ stat.label }}</p>
        <p
          class="mt-1 text-[28px] font-semibold leading-tight tabular-nums tracking-tight sm:text-[32px]"
          :class="stat.warn ? 'text-amber-600 dark:text-amber-400' : 'text-gray-900 dark:text-white'"
        >
          {{ stat.value }}
        </p>
        <p class="mt-1 truncate text-xs text-gray-500 dark:text-gray-400">{{ stat.sub }}</p>
      </div>
    </div>
    </div>

    <!-- 布局自定义入口 -->
    <div class="flex items-center justify-between gap-3 px-1">
      <div class="inline-flex rounded-full bg-gray-100 p-0.5 dark:bg-gray-800">
        <button
          v-for="mode in [{ key: 'dashboard', label: '仪表盘' }, { key: 'simple', label: '简洁' }]"
          :key="mode.key"
          class="rounded-full px-3.5 py-1 text-xs transition-colors"
          :class="overviewMode === mode.key ? 'bg-white font-medium text-gray-800 shadow-sm dark:bg-gray-700 dark:text-white' : 'text-gray-500 dark:text-gray-400'"
          @click="setOverviewMode(mode.key)"
        >{{ mode.label }}</button>
      </div>
      <button
        @click="showLayoutPanel = !showLayoutPanel"
        class="flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs text-gray-500 ring-1 ring-black/5 transition-colors hover:text-teal-600 dark:text-gray-400 dark:ring-white/10 dark:hover:text-teal-400"
      >
        <svg xmlns="http://www.w3.org/2000/svg" class="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h13M21 18h-1" /><circle cx="16" cy="6" r="2" /><circle cx="10" cy="12" r="2" /><circle cx="19" cy="18" r="2" /></svg>
        自定义布局
      </button>
    </div>

    <!-- 布局自定义面板 -->
    <div v-if="showLayoutPanel" class="rounded-3xl bg-white/80 px-5 py-5 ring-1 ring-black/5 dark:bg-gray-900/70 dark:ring-white/5 sm:px-6">
      <div class="flex items-center justify-between gap-3">
        <p class="text-sm font-medium text-gray-700 dark:text-gray-200">概览布局</p>
        <button @click="showLayoutPanel = false" class="rounded-full bg-teal-500 px-3 py-1 text-xs font-medium text-white transition-colors hover:bg-teal-600">完成</button>
      </div>

      <p class="mt-4 text-xs text-gray-400">流量大数字优先看</p>
      <div class="mt-2 flex rounded-full bg-gray-100 p-1 dark:bg-white/5">
        <button
          @click="setTrafficFirst('used')"
          class="flex-1 rounded-full py-1.5 text-xs transition-colors"
          :class="!remainingFirst ? 'bg-white font-medium text-gray-800 shadow-xs dark:bg-gray-700 dark:text-white' : 'text-gray-500 dark:text-gray-400'"
        >已用优先</button>
        <button
          @click="setTrafficFirst('remaining')"
          class="flex-1 rounded-full py-1.5 text-xs transition-colors"
          :class="remainingFirst ? 'bg-white font-medium text-gray-800 shadow-xs dark:bg-gray-700 dark:text-white' : 'text-gray-500 dark:text-gray-400'"
        >剩余优先</button>
      </div>

      <p class="mt-5 text-xs text-gray-400">下方折叠项顺序与显示</p>
      <div class="mt-2 divide-y divide-gray-100 dark:divide-white/5">
        <div
          v-for="(def, idx) in orderedSectionDefs"
          :key="def.key"
          class="flex items-center gap-2 py-2.5"
          :class="{ 'opacity-45': isSectionHidden(def.key) }"
        >
          <span class="min-w-0 flex-1 truncate text-sm text-gray-700 dark:text-gray-200">{{ def.label }}</span>
          <button
            @click="moveSection(def.key, -1)"
            :disabled="idx === 0"
            class="rounded-full p-1.5 text-gray-400 transition-colors hover:text-teal-600 disabled:opacity-30 dark:hover:text-teal-400"
            title="上移"
          >
            <svg xmlns="http://www.w3.org/2000/svg" class="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M5 15l7-7 7 7" /></svg>
          </button>
          <button
            @click="moveSection(def.key, 1)"
            :disabled="idx === orderedSectionDefs.length - 1"
            class="rounded-full p-1.5 text-gray-400 transition-colors hover:text-teal-600 disabled:opacity-30 dark:hover:text-teal-400"
            title="下移"
          >
            <svg xmlns="http://www.w3.org/2000/svg" class="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M19 9l-7 7-7-7" /></svg>
          </button>
          <button
            @click="toggleSectionHidden(def.key)"
            class="rounded-full p-1.5 transition-colors"
            :class="isSectionHidden(def.key) ? 'text-gray-300 hover:text-teal-600 dark:text-gray-600' : 'text-teal-600 hover:text-gray-400 dark:text-teal-400'"
            :title="isSectionHidden(def.key) ? '显示' : '隐藏'"
          >
            <svg v-if="!isSectionHidden(def.key)" xmlns="http://www.w3.org/2000/svg" class="h-4.5 w-4.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" /><path stroke-linecap="round" stroke-linejoin="round" d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z" /></svg>
            <svg v-else xmlns="http://www.w3.org/2000/svg" class="h-4.5 w-4.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M13.875 18.825A10.05 10.05 0 0112 19c-4.478 0-8.268-2.943-9.543-7a10.5 10.5 0 014.168-4.33M9.88 9.88a3 3 0 104.24 4.24M9.88 9.88L3 3m6.88 6.88L21 21" /></svg>
          </button>
        </div>
      </div>

      <div class="mt-4 flex items-center justify-between">
        <p class="text-[11px] text-gray-400">改动立即生效并记住，下次打开保持</p>
        <button @click="resetLayout" class="text-xs text-gray-500 transition-colors hover:text-red-500 dark:text-gray-400">恢复默认</button>
      </div>
    </div>

    <!-- 二级内容：折叠展示，默认收起（顺序/隐藏按布局设置） -->
    <div v-show="visibleSectionCount > 0" :class="isDashboard ? 'dashboard-grid' : 'flex flex-col overflow-hidden rounded-3xl bg-white/90 shadow-sm ring-1 ring-black/5 dark:bg-gray-900/70 dark:ring-white/5'">
      <div v-show="!isSectionHidden('usage')" :style="{ order: sectionOrderIndex('usage') }" class="section-wide border-t border-gray-100 first:border-t-0 dark:border-white/5">
        <button class="flex w-full items-center gap-3 px-5 py-4 text-left sm:px-6" @click="toggleSection('usage')">
          <span class="text-[15px] font-semibold tracking-tight text-gray-800 dark:text-gray-100 sm:text-base">各订阅流量使用率</span>
          <span class="ml-auto truncate text-[13px] font-medium tabular-nums text-teal-700 dark:text-teal-300 sm:text-sm">{{ sectionSummaries.usage }}</span>
          <svg class="h-4 w-4 shrink-0 text-gray-400 transition-transform duration-300 dark:text-gray-500" :class="{ 'rotate-180': openSections.usage }" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M19 9l-7 7-7-7" /></svg>
        </button>
        <div v-show="isDashboard || openSections.usage" class="px-5 pb-5 sm:px-6">
        <div v-if="usageBars.length" class="mt-4 space-y-4">
          <div v-for="{ sub, traffic } in usageBars" :key="sub.id">
            <div class="flex items-baseline justify-between gap-3 text-sm">
              <span class="truncate font-medium text-gray-800 dark:text-gray-100">{{ sub.name || '未命名订阅' }}</span>
              <span class="shrink-0 tabular-nums text-gray-400">
                {{ remainingFirst ? `剩余 ${formatBytes(traffic.remaining)}` : formatBytes(traffic.used) }} / {{ formatBytes(traffic.total) }}
                <span class="ml-1 font-semibold text-gray-700 dark:text-gray-200">{{ (remainingFirst ? 100 - traffic.percent : traffic.percent).toFixed(1) }}%</span>
              </span>
            </div>
            <div class="mt-1.5 h-2 overflow-hidden rounded-full bg-emerald-100 dark:bg-emerald-500/15">
              <div
                class="h-full rounded-full transition-all duration-500"
                :class="barColor(traffic.percent)"
                :style="{ width: Math.max(traffic.percent, 1) + '%' }"
              ></div>
            </div>
          </div>
        </div>
        <p v-else class="mt-4 text-sm text-gray-400">暂无数据</p>
        </div>
      </div>
      <div v-show="!isSectionHidden('trend')" :style="{ order: sectionOrderIndex('trend') }" class="section-wide border-t border-gray-100 first:border-t-0 dark:border-white/5">
        <button class="flex w-full items-center gap-3 px-5 py-4 text-left sm:px-6" @click="toggleSection('trend')">
          <span class="text-[15px] font-semibold tracking-tight text-gray-800 dark:text-gray-100 sm:text-base">每日流量用量</span>
          <span class="ml-auto truncate text-[13px] font-medium tabular-nums text-teal-700 dark:text-teal-300 sm:text-sm">{{ sectionSummaries.trend }}</span>
          <svg class="h-4 w-4 shrink-0 text-gray-400 transition-transform duration-300 dark:text-gray-500" :class="{ 'rotate-180': openSections.trend }" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M19 9l-7 7-7-7" /></svg>
        </button>
        <div v-show="isDashboard || openSections.trend" class="px-5 pb-5 sm:px-6">
        <div v-if="trend.points.length" class="mt-3 flex items-center justify-between gap-3">
          <button
            class="rounded-full px-3 py-1 text-xs font-medium transition-colors"
            :class="showSubLines ? 'bg-teal-600 text-white' : 'bg-gray-100 text-gray-500 hover:bg-gray-200 dark:bg-gray-800 dark:text-gray-400'"
            @click="toggleSubLines"
          >各机场分线</button>
          <span class="text-[11px] text-gray-400">在图上拖动可查看每天数据</span>
        </div>
        <svg
          v-if="trend.points.length"
          viewBox="0 0 320 160"
          class="mx-auto mt-1 block w-full max-w-2xl touch-pan-y select-none"
          role="img" aria-label="每日流量用量折线图"
          @pointerdown="onTrendScrub"
          @pointermove="onTrendScrub"
        >
          <g v-for="g in trend.grid" :key="g.label">
            <line x1="6" x2="310" :y1="g.y" :y2="g.y" stroke-dasharray="3 3" class="stroke-gray-200 dark:stroke-white/10" stroke-width="1" />
            <text x="6" :y="g.y - 3" font-size="9" class="fill-gray-400">{{ g.label }}</text>
          </g>
          <line x1="6" x2="310" :y1="trend.baseY" :y2="trend.baseY" class="stroke-gray-200 dark:stroke-white/10" stroke-width="1" />
          <polygon v-if="trend.area" :points="trend.area" class="fill-emerald-400/15 dark:fill-emerald-500/10" />
          <g v-if="showSubLines">
            <polyline
              v-for="line in trendSubLines"
              :key="line.id"
              :points="line.polyline"
              fill="none"
              :stroke="line.color"
              :stroke-width="highlightedLine === line.id ? 2.5 : 1.5"
              :opacity="highlightedLine && highlightedLine !== line.id ? 0.15 : 0.85"
              stroke-linejoin="round"
              stroke-linecap="round"
              class="transition-opacity duration-300"
            />
          </g>
          <g v-if="trend.avgY !== null">
            <line x1="6" x2="310" :y1="trend.avgY" :y2="trend.avgY" stroke-dasharray="5 4" class="stroke-gray-400/70" stroke-width="1" />
            <text x="310" :y="trend.avgY - 3" font-size="9" text-anchor="end" class="fill-gray-400">日均 {{ formatBytes(trend.avgDaily) }}</text>
          </g>
          <line
            v-if="activeTrendPoint"
            :x1="activeTrendPoint.x" :x2="activeTrendPoint.x"
            y1="14" :y2="trend.baseY"
            stroke-dasharray="3 3"
            class="stroke-teal-500/50"
            stroke-width="1"
          />
          <polyline
            v-if="trend.points.length > 1"
            :points="trend.polyline"
            fill="none"
            class="stroke-teal-600 dark:stroke-teal-400"
            stroke-width="3"
            stroke-linejoin="round"
            stroke-linecap="round"
          />
          <g v-for="(pt, i) in trend.points" :key="pt.date">
            <text
              v-if="trend.showValues || pt.bytes === trend.maxBytes || i === trend.points.length - 1"
              :x="pt.x" :y="pt.y - 9"
              font-size="10.5" font-weight="600" text-anchor="middle"
              class="fill-gray-700 dark:fill-gray-200"
              style="paint-order: stroke; stroke: rgba(255,255,255,0.85); stroke-width: 3px"
            >{{ formatBytes(pt.bytes) }}</text>
            <circle
              :cx="pt.x" :cy="pt.y"
              :r="activeTrendPoint && pt.date === activeTrendPoint.date ? 5.5 : pt.anomaly ? 4.5 : 3.5"
              :class="pt.anomaly ? 'fill-amber-500' : 'fill-teal-600 dark:fill-teal-400'"
              stroke="white" stroke-width="1.5"
            />
            <circle
              :cx="pt.x" :cy="pt.y" r="15"
              fill="transparent"
              class="cursor-pointer"
              @click="selectedTrendDate = pt.date"
            >
              <title>{{ pt.date }}：{{ formatBytes(pt.bytes) }}{{ pt.anomaly ? '（异常偏高）' : '' }}</title>
            </circle>
          </g>
          <text
            v-for="(xl, i) in trend.xLabels"
            :key="i"
            :x="xl.x"
            y="156"
            font-size="9"
            text-anchor="middle"
            class="fill-gray-400"
          >{{ xl.label }}</text>
        </svg>
        <div v-if="showSubLines && trendSubLines.length" class="mt-1 flex flex-wrap gap-1.5">
          <button
            v-for="line in trendSubLines"
            :key="line.id"
            class="flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs transition-colors"
            :class="highlightedLine === line.id ? 'bg-teal-50 font-medium text-teal-700 ring-1 ring-teal-600/30 dark:bg-teal-500/10 dark:text-teal-300' : 'bg-gray-50 text-gray-600 hover:bg-gray-100 dark:bg-white/5 dark:text-gray-300'"
            @click="highlightedLine = highlightedLine === line.id ? null : line.id"
          >
            <span class="h-2 w-2 shrink-0 rounded-full" :style="{ background: line.color }"></span>
            <span class="max-w-28 truncate">{{ line.name }}</span>
          </button>
        </div>
        <div v-if="activeTrendPoint" class="mt-2 flex flex-wrap items-center gap-x-2 gap-y-0.5 rounded-2xl bg-teal-50/80 px-3.5 py-2.5 dark:bg-teal-500/10">
          <span class="text-sm font-semibold tabular-nums text-gray-800 dark:text-gray-100">{{ activeTrendPoint.label }}</span>
          <span class="text-base font-bold tabular-nums text-teal-700 dark:text-teal-300">{{ formatBytes(activeTrendPoint.bytes) }}</span>
          <span v-if="trend.avgDaily > 0" class="text-xs tabular-nums" :class="activeTrendPoint.bytes > trend.avgDaily ? 'text-amber-600 dark:text-amber-400' : 'text-emerald-600 dark:text-emerald-400'">
            {{ activeTrendPoint.bytes >= trend.avgDaily ? '比日均高' : '比日均低' }} {{ formatBytes(Math.abs(activeTrendPoint.bytes - trend.avgDaily)) }}（{{ Math.abs(Math.round((activeTrendPoint.bytes / trend.avgDaily - 1) * 100)) }}%）
          </span>
          <span v-if="activeTrendPoint.anomaly" class="text-xs font-medium text-amber-600 dark:text-amber-400">异常偏高</span>
          <span class="ml-auto text-[11px] text-gray-400">拖动折线切换日期</span>
        </div>
        <p v-if="trend.points.length && trend.estDate" class="mt-2 text-xs tabular-nums text-gray-400">
          近 7 天日均 {{ formatBytes(trend.avgDaily) }} · 剩余 {{ formatBytes(totalTraffic.remaining) }} · 预计 {{ trend.estDate }} 耗尽（约 {{ trend.estDays }} 天后）<span v-if="trend.points.some((pt) => pt.anomaly)"> · 橙色点为异常偏高</span>
        </p>
        <p v-if="!trend.points.length" class="mt-4 text-sm leading-relaxed text-gray-400">
          趋势数据记录中（已记录 {{ trend.recordedDays }} 天）。每天自动记一条，明天起这里会显示每日用量折线图和剩余可用天数估算。
        </p>
        </div>
      </div>
      <div v-show="!isSectionHidden('periods')" :style="{ order: sectionOrderIndex('periods') }" class="border-t border-gray-100 first:border-t-0 dark:border-white/5">
        <button class="flex w-full items-center gap-3 px-5 py-4 text-left sm:px-6" @click="toggleSection('periods')">
          <span class="text-[15px] font-semibold tracking-tight text-gray-800 dark:text-gray-100 sm:text-base">时段流量消耗</span>
          <span class="ml-auto truncate text-[13px] font-medium tabular-nums text-teal-700 dark:text-teal-300 sm:text-sm">{{ sectionSummaries.periods }}</span>
          <svg class="h-4 w-4 shrink-0 text-gray-400 transition-transform duration-300 dark:text-gray-500" :class="{ 'rotate-180': openSections.periods }" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M19 9l-7 7-7-7" /></svg>
        </button>
        <div v-show="isDashboard || openSections.periods" class="px-5 pb-5 sm:px-6">
          <template v-if="activePeriod">
            <div class="inline-flex max-w-full overflow-x-auto rounded-full bg-gray-100 p-0.5 dark:bg-gray-800">
              <button
                v-for="range in periodUsage.ranges"
                :key="range.key"
                class="shrink-0 rounded-full px-3.5 py-1 text-xs transition-colors"
                :class="periodRange === range.key ? 'bg-white font-medium text-gray-800 shadow-sm dark:bg-gray-700 dark:text-white' : 'text-gray-500 dark:text-gray-400'"
                :aria-pressed="periodRange === range.key"
                @click="setPeriodRange(range.key)"
              >{{ range.label }}</button>
            </div>

            <div class="mt-4 flex flex-wrap items-baseline gap-x-2 gap-y-1">
              <span class="text-sm text-gray-500 dark:text-gray-400">{{ activePeriod.label }}共消耗</span>
              <span class="text-2xl font-bold tabular-nums tracking-tight text-gray-900 dark:text-white">{{ formatBytes(activePeriod.total) }}</span>
              <span v-if="activePeriod.peakBucketKey" class="text-xs font-medium text-teal-700 dark:text-teal-300">
                {{ activePeriod.buckets.find((bucket) => bucket.key === activePeriod.peakBucketKey)?.label }}用得最多
              </span>
            </div>

            <p v-if="activePeriod.recordedHours === 0" class="mt-3 rounded-2xl bg-teal-50/80 px-3.5 py-2.5 text-sm leading-relaxed text-teal-800 dark:bg-teal-500/10 dark:text-teal-200">
              <template v-if="!periodUsage.entryCount">每小时的第 10 分钟自动记录，打开页面刷新也会记一次；攒到两次记录后这里开始统计。</template>
              <template v-else-if="periodUsage.entryCount < 2">已记下当前基线，下一次整点记录后就能算出这一时段用了多少。</template>
              <template v-else>这个范围还没有足够的小时记录，数据会从现在开始积累。</template>
            </p>

            <div class="mt-4 space-y-3.5">
              <div v-for="bucket in activePeriod.buckets" :key="bucket.key">
                <div class="flex items-baseline gap-2">
                  <span class="text-sm font-semibold text-gray-700 dark:text-gray-200">{{ bucket.label }}</span>
                  <span class="text-[11px] tabular-nums text-gray-400">{{ bucket.range }}</span>
                  <span v-if="bucket.hasData" class="ml-auto shrink-0 text-sm font-semibold tabular-nums text-gray-800 dark:text-gray-100">
                    {{ formatBytes(bucket.bytes) }}
                    <span class="ml-1 text-xs font-medium text-gray-400">{{ bucket.share.toFixed(1) }}%</span>
                  </span>
                  <span v-else class="ml-auto shrink-0 text-xs text-gray-400">未记录</span>
                </div>
                <div class="mt-1.5 h-2 overflow-hidden rounded-full bg-gray-100 dark:bg-gray-800">
                  <div
                    class="h-full rounded-full transition-all duration-500"
                    :style="{
                      width: bucket.hasData ? Math.max(2, (bucket.bytes / periodMaxBytes) * 100) + '%' : '0%',
                      backgroundColor: periodBucketColors[bucket.key],
                      opacity: activePeriod.peakBucketKey === bucket.key ? 1 : 0.72,
                    }"
                  ></div>
                </div>
                <p
                  v-if="bucket.hasData && ((activePeriod.key === 'last7' || activePeriod.key === 'last30') ? bucket.dailyAverageBytes : bucket.recordedHours < 6)"
                  class="mt-1 text-[11px] tabular-nums text-gray-400"
                >
                  <template v-if="activePeriod.key === 'last7' || activePeriod.key === 'last30'">日均 {{ formatBytes(bucket.dailyAverageBytes) }} · </template>已记录 {{ bucket.recordedHours }} 小时
                </p>
              </div>
            </div>

            <!-- 24 小时用量：今日/昨日逐小时柱，点任意小时看数值 -->
            <div v-if="hourlyUsage" class="mt-5 border-t border-gray-100 pt-4 dark:border-white/5">
              <div class="flex flex-wrap items-center gap-x-3 gap-y-1">
                <span class="text-sm font-semibold text-gray-700 dark:text-gray-200">24 小时用量</span>
                <span class="flex items-center gap-1.5 text-[11px] text-gray-500 dark:text-gray-400">
                  <span class="h-2 w-2 rounded-full bg-teal-600"></span>今日 {{ formatBytes(hourlyUsage.today.total) }}
                </span>
                <span class="flex items-center gap-1.5 text-[11px] text-gray-500 dark:text-gray-400">
                  <span class="h-2 w-2 rounded-full bg-gray-300 dark:bg-gray-600"></span>昨日 {{ formatBytes(hourlyUsage.yesterday.total) }}
                </span>
                <span v-if="hourlyUsage.today.peakHour !== null" class="ml-auto text-[11px] font-medium tabular-nums text-teal-700 dark:text-teal-300">
                  今日峰值 {{ hourlyUsage.today.peakHour }} 时 · {{ formatBytes(hourlyUsage.today.peakBytes) }}
                </span>
              </div>
              <div class="mt-3 flex h-28 items-end gap-[2px]" role="img" aria-label="今日与昨日 24 小时用量柱状图">
                <button
                  v-for="hour in 24"
                  :key="hour - 1"
                  class="flex h-full min-w-0 flex-1 items-end justify-center gap-[1px] rounded-sm"
                  :class="activeHour === hour - 1 ? 'bg-teal-50 dark:bg-teal-500/10' : ''"
                  :title="`${hour - 1} 时：今日 ${hourlyUsage.today.hours[hour - 1].hasData ? formatBytes(hourlyUsage.today.hours[hour - 1].bytes) : '未记录'} · 昨日 ${hourlyUsage.yesterday.hours[hour - 1].hasData ? formatBytes(hourlyUsage.yesterday.hours[hour - 1].bytes) : '未记录'}`"
                  @click="selectedHour = hour - 1"
                  @mouseenter="selectedHour = hour - 1"
                >
                  <span
                    class="w-[42%] rounded-t-[2px] bg-teal-600 transition-all duration-500"
                    :style="{ height: hourlyUsage.today.hours[hour - 1].hasData ? Math.max(2, (hourlyUsage.today.hours[hour - 1].bytes / hourlyMaxBytes) * 100) + '%' : '0%' }"
                  ></span>
                  <span
                    class="w-[42%] rounded-t-[2px] bg-gray-300 transition-all duration-500 dark:bg-gray-600"
                    :style="{ height: hourlyUsage.yesterday.hours[hour - 1].hasData ? Math.max(2, (hourlyUsage.yesterday.hours[hour - 1].bytes / hourlyMaxBytes) * 100) + '%' : '0%' }"
                  ></span>
                </button>
              </div>
              <div class="mt-1 flex justify-between text-[10px] tabular-nums text-gray-400">
                <span>0时</span><span>6时</span><span>12时</span><span>18时</span><span>23时</span>
              </div>
              <p v-if="activeHourDetail" class="mt-2 rounded-2xl bg-teal-50/80 px-3.5 py-2.5 text-sm tabular-nums text-gray-700 dark:bg-teal-500/10 dark:text-gray-200">
                <span class="font-semibold">{{ activeHourDetail.hour }} 时</span>
                · 今日 <span class="font-semibold text-teal-700 dark:text-teal-300">{{ activeHourDetail.today?.hasData ? formatBytes(activeHourDetail.today.bytes) : '未记录' }}</span>
                · 昨日 {{ activeHourDetail.yesterday?.hasData ? formatBytes(activeHourDetail.yesterday.bytes) : '未记录' }}
                <span class="ml-1 text-[11px] text-gray-400">点柱子切换小时</span>
              </p>
            </div>

            <p class="mt-4 text-[11px] leading-relaxed tabular-nums text-gray-400">
              已记录 {{ activePeriod.recordedHours }} 小时 · 覆盖约 {{ activePeriod.coveragePercent.toFixed(0) }}%
              <span v-if="periodUsage.lastRecordAt"> · 最近记录 {{ formatPeriodRecordTime(periodUsage.lastRecordAt) }}</span>
              <span v-if="activePeriod.coveragePercent < 80"> · 数据刚开始积累，覆盖率会慢慢变高</span>
            </p>
          </template>
          <p v-else class="text-sm leading-relaxed text-gray-400">时段数据加载中，每小时的第 10 分钟会自动记录一次。</p>
        </div>
      </div>
      <div v-show="!isSectionHidden('compare')" :style="{ order: sectionOrderIndex('compare') }" class="border-t border-gray-100 first:border-t-0 dark:border-white/5">
        <button class="flex w-full items-center gap-3 px-5 py-4 text-left sm:px-6" @click="toggleSection('compare')">
          <span class="text-[15px] font-semibold tracking-tight text-gray-800 dark:text-gray-100 sm:text-base">用量环比</span>
          <span class="ml-auto truncate text-[13px] font-medium tabular-nums text-teal-700 dark:text-teal-300 sm:text-sm">{{ sectionSummaries.compare }}</span>
          <svg class="h-4 w-4 shrink-0 text-gray-400 transition-transform duration-300 dark:text-gray-500" :class="{ 'rotate-180': openSections.compare }" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M19 9l-7 7-7-7" /></svg>
        </button>
        <div v-show="isDashboard || openSections.compare" class="px-5 pb-5 sm:px-6">
          <div v-if="comparisons.length" class="space-y-4 pt-1">
            <div v-for="row in comparisons" :key="row.key">
              <div class="flex items-baseline gap-3">
                <span class="min-w-0 flex-1 text-sm font-semibold text-gray-700 dark:text-gray-200">{{ row.label }}</span>
                <span
                  v-if="row.pct !== null"
                  class="shrink-0 text-lg font-bold tabular-nums leading-none"
                  :class="row.pct > 0 ? 'text-amber-600 dark:text-amber-400' : row.pct < 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-gray-400'"
                >{{ row.pct > 0 ? '▲' : row.pct < 0 ? '▼' : '—' }} {{ row.pct >= 0 ? '+' : '' }}{{ row.pct.toFixed(1) }}%</span>
                <span v-else class="shrink-0 text-sm text-gray-400">数据不足</span>
              </div>
              <div class="mt-2 space-y-1.5">
                <div class="flex items-center gap-2">
                  <span class="w-14 shrink-0 text-[11px] text-gray-400">{{ row.curLabel }}</span>
                  <div class="h-2 flex-1 overflow-hidden rounded-full bg-gray-100 dark:bg-gray-800">
                    <div
                      class="h-full rounded-full transition-all duration-500"
                      :class="row.pct !== null && row.pct > 0 ? 'bg-amber-500' : 'bg-emerald-500'"
                      :style="{ width: Math.max(2, (row.cur / Math.max(row.cur, row.prev, 1)) * 100) + '%' }"
                    ></div>
                  </div>
                  <span class="w-24 shrink-0 text-right text-xs font-semibold tabular-nums text-gray-700 dark:text-gray-200">{{ formatBytes(row.cur) }}</span>
                </div>
                <div class="flex items-center gap-2">
                  <span class="w-14 shrink-0 text-[11px] text-gray-400">{{ row.prevLabel }}</span>
                  <div class="h-2 flex-1 overflow-hidden rounded-full bg-gray-100 dark:bg-gray-800">
                    <div
                      class="h-full rounded-full bg-gray-300 transition-all duration-500 dark:bg-gray-600"
                      :style="{ width: row.prevCovered ? Math.max(2, (row.prev / Math.max(row.cur, row.prev, 1)) * 100) + '%' : '0%' }"
                    ></div>
                  </div>
                  <span class="w-24 shrink-0 text-right text-xs tabular-nums text-gray-400">{{ row.prevCovered ? formatBytes(row.prev) : '暂无数据' }}</span>
                </div>
              </div>
              <p v-if="row.pct === null" class="mt-1.5 text-[11px] text-gray-400">上期已记录 {{ row.prevCovered }}/{{ row.days }} 天，攒够后自动算环比</p>
            </div>
          </div>
          <p v-else class="text-sm leading-relaxed text-gray-400">环比数据记录中，攒够两天快照后这里会显示日、周环比。</p>
        </div>
      </div>
      <div v-show="!isSectionHidden('ranking')" :style="{ order: sectionOrderIndex('ranking') }" class="border-t border-gray-100 first:border-t-0 dark:border-white/5">
        <button class="flex w-full items-center gap-3 px-5 py-4 text-left sm:px-6" @click="toggleSection('ranking')">
          <span class="text-[15px] font-semibold tracking-tight text-gray-800 dark:text-gray-100 sm:text-base">订阅流量排行</span>
          <span class="ml-auto truncate text-[13px] font-medium tabular-nums text-teal-700 dark:text-teal-300 sm:text-sm">{{ sectionSummaries.ranking }}</span>
          <svg class="h-4 w-4 shrink-0 text-gray-400 transition-transform duration-300 dark:text-gray-500" :class="{ 'rotate-180': openSections.ranking }" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M19 9l-7 7-7-7" /></svg>
        </button>
        <div v-show="isDashboard || openSections.ranking" class="px-5 pb-5 sm:px-6">
          <template v-if="activeRanking">
            <div class="mb-3 inline-flex rounded-full bg-gray-100 p-0.5 dark:bg-gray-800">
              <button
                v-for="mode in [{ key: 'day', label: '日榜' }, { key: 'week', label: '周榜' }, { key: 'month', label: '月榜' }]"
                :key="mode.key"
                class="rounded-full px-3.5 py-1 text-xs transition-colors"
                :class="rankMode === mode.key ? 'bg-white font-medium text-gray-800 shadow-sm dark:bg-gray-700 dark:text-white' : 'text-gray-500 dark:text-gray-400'"
                @click="rankMode = mode.key"
              >{{ mode.label }}</button>
            </div>
            <div v-if="rankMode === 'day'" class="flex items-center gap-1.5 overflow-x-auto pb-1 [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
              <button
                v-for="day in dailyRankings.slice(0, 7)"
                :key="day.date"
                class="shrink-0 rounded-full px-3 py-1 text-xs tabular-nums transition-colors"
                :class="day.date === activeRanking.date ? 'bg-teal-600 text-white' : 'bg-gray-100 text-gray-500 hover:bg-gray-200 dark:bg-gray-800 dark:text-gray-400'"
                @click="selectedRankDate = day.date"
              >{{ day.label }}</button>
            </div>
            <p class="mt-2 text-xs tabular-nums text-gray-400">
              {{ rankMode === 'day' ? '当日共用' : activeRanking.label + '共用' }} {{ formatBytes(activeRanking.total) }}<span v-if="activeRanking.gapDays > 1"> · 隔 {{ activeRanking.gapDays }} 天，取日均</span>
            </p>
            <div class="mt-3 space-y-1">
              <div
                v-for="row in activeRanking.rows"
                :key="row.id"
                class="rounded-2xl px-3 py-2.5"
                :class="row.rank === 1 ? 'bg-teal-50/80 dark:bg-teal-500/10' : ''"
              >
                <div class="flex items-baseline gap-2.5">
                  <span
                    class="flex h-5 w-5 shrink-0 translate-y-0.5 items-center justify-center rounded-full text-[11px] tabular-nums"
                    :class="row.rank === 1 ? 'bg-teal-600 font-semibold text-white' : 'bg-gray-100 text-gray-400 dark:bg-gray-800'"
                  >{{ row.rank }}</span>
                  <span class="min-w-0 flex-1 truncate text-sm text-gray-700 dark:text-gray-200" :title="row.name">{{ row.name }}</span>
                  <span class="shrink-0 tabular-nums text-gray-900 dark:text-white" :class="row.rank === 1 ? 'text-base font-medium' : 'text-sm'">{{ formatBytes(row.bytes) }}</span>
                  <span class="w-10 shrink-0 text-right text-xs tabular-nums text-gray-400">{{ row.share }}%</span>
                </div>
                <div class="ml-[30px] mt-2 h-2 overflow-hidden rounded-full bg-gray-100 dark:bg-gray-800">
                  <div class="h-full rounded-full transition-all duration-500" :class="row.rank === 1 ? 'bg-teal-500' : 'bg-emerald-400/70'" :style="{ width: row.width + '%' }"></div>
                </div>
              </div>
            </div>
          </template>
          <p v-else class="text-sm leading-relaxed text-gray-400">排行数据记录中，攒够两天快照后这里会按天显示各订阅用了多少流量。</p>
        </div>
      </div>
      <div v-show="!isSectionHidden('heatmap')" :style="{ order: sectionOrderIndex('heatmap') }" class="border-t border-gray-100 first:border-t-0 dark:border-white/5">
        <button class="flex w-full items-center gap-3 px-5 py-4 text-left sm:px-6" @click="toggleSection('heatmap')">
          <span class="text-[15px] font-semibold tracking-tight text-gray-800 dark:text-gray-100 sm:text-base">流量日历</span>
          <span class="ml-auto truncate text-[13px] font-medium tabular-nums text-teal-700 dark:text-teal-300 sm:text-sm">{{ sectionSummaries.heatmap }}</span>
          <svg class="h-4 w-4 shrink-0 text-gray-400 transition-transform duration-300 dark:text-gray-500" :class="{ 'rotate-180': openSections.heatmap }" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M19 9l-7 7-7-7" /></svg>
        </button>
        <div v-show="isDashboard || openSections.heatmap" class="px-5 pb-5 sm:px-6">
          <div class="flex gap-1.5 overflow-x-auto pb-1">
            <div v-for="(week, wi) in heatmap.weeks" :key="wi" class="flex shrink-0 flex-col gap-1.5">
              <div
                v-for="cell in week"
                :key="cell.key"
                class="h-4 w-4 rounded-[5px]"
                :class="[
                  cell.future ? 'bg-transparent' :
                  cell.level === -1 ? 'bg-gray-100 dark:bg-gray-800/60' :
                  cell.level === 0 ? 'bg-gray-200 dark:bg-gray-700' :
                  cell.level === 1 ? 'bg-emerald-200 dark:bg-emerald-500/30' :
                  cell.level === 2 ? 'bg-emerald-300 dark:bg-emerald-500/50' :
                  cell.level === 3 ? 'bg-emerald-400 dark:bg-emerald-500/70' : 'bg-emerald-600',
                  cell.anomaly ? 'ring-2 ring-amber-500 ring-offset-1 dark:ring-offset-gray-900' : ''
                ]"
                :title="cell.bytes !== undefined ? `${cell.label}：${formatBytes(cell.bytes)}${cell.anomaly ? '（异常偏高）' : ''}` : `${cell.label}：无数据`"
              ></div>
            </div>
          </div>
          <div class="mt-3 flex items-center gap-1.5 text-[11px] text-gray-400">
            <span>少</span>
            <span class="h-3 w-3 rounded-[3px] bg-gray-200 dark:bg-gray-700"></span>
            <span class="h-3 w-3 rounded-[3px] bg-emerald-200 dark:bg-emerald-500/30"></span>
            <span class="h-3 w-3 rounded-[3px] bg-emerald-300 dark:bg-emerald-500/50"></span>
            <span class="h-3 w-3 rounded-[3px] bg-emerald-400 dark:bg-emerald-500/70"></span>
            <span class="h-3 w-3 rounded-[3px] bg-emerald-600"></span>
            <span>多</span>
            <span class="ml-3 flex items-center gap-1.5"><span class="h-3 w-3 rounded-[3px] bg-emerald-300 ring-2 ring-amber-500"></span>异常偏高</span>
            <span class="ml-auto">近 30 天</span>
          </div>
        </div>
      </div>
      <div v-show="!isSectionHidden('forecast')" :style="{ order: sectionOrderIndex('forecast') }" class="border-t border-gray-100 first:border-t-0 dark:border-white/5">
        <button class="flex w-full items-center gap-3 px-5 py-4 text-left sm:px-6" @click="toggleSection('forecast')">
          <span class="text-[15px] font-semibold tracking-tight text-gray-800 dark:text-gray-100 sm:text-base">流量耗尽预测</span>
          <span class="ml-auto truncate text-[13px] font-medium tabular-nums text-teal-700 dark:text-teal-300 sm:text-sm">{{ sectionSummaries.forecast }}</span>
          <svg class="h-4 w-4 shrink-0 text-gray-400 transition-transform duration-300 dark:text-gray-500" :class="{ 'rotate-180': openSections.forecast }" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M19 9l-7 7-7-7" /></svg>
        </button>
        <div v-show="isDashboard || openSections.forecast" class="px-5 pb-5 sm:px-6">
          <div v-if="forecasts.length" class="space-y-1">
            <div
              v-for="row in forecasts"
              :key="row.id"
              class="rounded-2xl px-3 py-2.5"
              :class="row.estDays !== null && row.estDays <= 7 ? 'bg-amber-50/80 dark:bg-amber-500/10' : ''"
            >
              <div class="flex items-baseline gap-3">
                <span class="min-w-0 flex-1 truncate text-sm font-semibold text-gray-700 dark:text-gray-200" :title="row.name">{{ row.name }}</span>
                <span
                  v-if="row.estDays !== null"
                  class="shrink-0 tabular-nums leading-none"
                  :class="row.estDays <= 3 ? 'text-red-500' : row.estDays <= 7 ? 'text-amber-600 dark:text-amber-400' : row.estDays <= 30 ? 'text-teal-600 dark:text-teal-400' : 'text-emerald-600 dark:text-emerald-400'"
                ><span class="text-xl font-bold">{{ row.estDays }}</span> <span class="text-xs font-medium">天</span></span>
                <span v-else class="shrink-0 text-sm text-gray-400">{{ row.note || '近期无用量' }}</span>
              </div>
              <div v-if="row.estDays !== null" class="mt-2 h-1.5 overflow-hidden rounded-full bg-gray-100 dark:bg-gray-800">
                <div
                  class="h-full rounded-full transition-all duration-500"
                  :class="row.estDays <= 3 ? 'bg-red-500' : row.estDays <= 7 ? 'bg-amber-500' : row.estDays <= 30 ? 'bg-teal-500' : 'bg-emerald-500'"
                  :style="{ width: Math.min(100, Math.max(3, row.estDays / 1.8)) + '%' }"
                ></div>
              </div>
              <p class="mt-1.5 text-xs tabular-nums text-gray-400">
                <template v-if="row.estDays !== null">预计 {{ row.estDate }} 耗尽 · </template>剩余 {{ formatBytes(row.remaining) }}<template v-if="row.avgDaily > 0"> · 日均 {{ formatBytes(row.avgDaily) }}（近 {{ row.spanDays }} 天）</template><template v-else-if="row.note === '数据不足'"> · 攒够两天快照后预测</template><template v-else-if="row.note === '流量已重置'"> · 重新积累后预测</template>
              </p>
            </div>
          </div>
          <p v-else class="text-sm leading-relaxed text-gray-400">预测数据记录中，攒够两天快照后这里会按各订阅日均用量估算耗尽日期。</p>
        </div>
      </div>
      <div v-show="!isSectionHidden('subCompare')" :style="{ order: sectionOrderIndex('subCompare') }" class="section-wide border-t border-gray-100 first:border-t-0 dark:border-white/5">
        <button class="flex w-full items-center gap-3 px-5 py-4 text-left sm:px-6" @click="toggleSection('subCompare')">
          <span class="text-[15px] font-semibold tracking-tight text-gray-800 dark:text-gray-100 sm:text-base">双机场对比</span>
          <span class="ml-auto truncate text-[13px] font-medium tabular-nums text-teal-700 dark:text-teal-300 sm:text-sm">{{ sectionSummaries.subCompare }}</span>
          <svg class="h-4 w-4 shrink-0 text-gray-400 transition-transform duration-300 dark:text-gray-500" :class="{ 'rotate-180': openSections.subCompare }" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M19 9l-7 7-7-7" /></svg>
        </button>
        <div v-show="isDashboard || openSections.subCompare" class="px-5 pb-5 sm:px-6">
          <template v-if="compareData">
            <div class="flex flex-wrap items-center gap-2">
              <select
                v-for="(side, slot) in compareData.sides"
                :key="slot"
                class="min-w-0 flex-1 rounded-full bg-gray-100 px-3 py-1.5 text-sm font-medium text-gray-800 outline-none dark:bg-gray-800 dark:text-gray-100 sm:flex-none"
                :value="side.id"
                :aria-label="slot === 0 ? '对比机场一' : '对比机场二'"
                @change="setCompareId(slot, $event.target.value)"
              >
                <option v-for="candidate in compareCandidates" :key="candidate.sub.id" :value="candidate.sub.id">
                  {{ candidate.sub.name || '未命名订阅' }}
                </option>
              </select>
              <div class="ml-auto inline-flex rounded-full bg-gray-100 p-0.5 dark:bg-gray-800">
                <button
                  v-for="days in [7, 30]"
                  :key="days"
                  class="rounded-full px-3.5 py-1 text-xs transition-colors"
                  :class="compareDays === days ? 'bg-white font-medium text-gray-800 shadow-sm dark:bg-gray-700 dark:text-white' : 'text-gray-500 dark:text-gray-400'"
                  :aria-pressed="compareDays === days"
                  @click="compareDays = days; selectedCompareIndex = null"
                >近{{ days }}天</button>
              </div>
            </div>

            <div class="mt-4 grid grid-cols-2 gap-3">
              <div v-for="side in compareData.sides" :key="side.id" class="min-w-0 rounded-2xl bg-gray-50 px-3.5 py-3 dark:bg-white/5">
                <p class="flex items-center gap-1.5 text-sm font-semibold text-gray-800 dark:text-gray-100">
                  <span class="h-2.5 w-2.5 shrink-0 rounded-full" :style="{ background: side.color }"></span>
                  <span class="truncate" :title="side.sub?.name">{{ side.sub?.name || '未命名订阅' }}</span>
                </p>
                <p class="mt-2 text-[11px] text-gray-400">剩余</p>
                <p class="truncate text-xl font-bold tabular-nums tracking-tight text-gray-900 dark:text-white">{{ formatBytes(side.traffic.remaining) }}</p>
                <dl class="mt-2 space-y-1 text-xs tabular-nums text-gray-500 dark:text-gray-400">
                  <div class="flex justify-between gap-2"><dt>总流量</dt><dd class="font-medium text-gray-700 dark:text-gray-200">{{ formatBytes(side.traffic.total) }}</dd></div>
                  <div class="flex justify-between gap-2"><dt>已用</dt><dd class="font-medium text-gray-700 dark:text-gray-200">{{ formatBytes(side.traffic.used) }} · {{ side.traffic.percent.toFixed(1) }}%</dd></div>
                  <div class="flex justify-between gap-2"><dt>日均</dt><dd class="font-medium text-gray-700 dark:text-gray-200">{{ side.avgDaily > 0 ? formatBytes(side.avgDaily) : '—' }}</dd></div>
                  <div class="flex justify-between gap-2"><dt>近{{ compareDays }}天共用</dt><dd class="font-medium text-gray-700 dark:text-gray-200">{{ formatBytes(side.periodTotal) }}</dd></div>
                </dl>
                <p class="mt-2 text-[11px] leading-relaxed text-gray-400">到期 {{ side.expiry }}</p>
              </div>
            </div>

            <template v-if="compareData.dates.length">
              <svg
                viewBox="0 0 320 150"
                class="mx-auto mt-2 block w-full max-w-2xl touch-pan-y select-none"
                role="img" aria-label="两个机场每日用量对比折线图"
                @pointerdown="onCompareScrub"
                @pointermove="onCompareScrub"
              >
                <line x1="6" x2="310" :y1="compareData.gridY" :y2="compareData.gridY" stroke-dasharray="3 3" class="stroke-gray-200 dark:stroke-white/10" stroke-width="1" />
                <text x="6" :y="compareData.gridY - 3" font-size="9" class="fill-gray-400">{{ compareData.gridLabel }}</text>
                <line x1="6" x2="310" :y1="compareData.baseY" :y2="compareData.baseY" class="stroke-gray-200 dark:stroke-white/10" stroke-width="1" />
                <line
                  v-if="activeCompareIndex !== null"
                  :x1="compareData.sides[0].points[activeCompareIndex].x"
                  :x2="compareData.sides[0].points[activeCompareIndex].x"
                  y1="10" :y2="compareData.baseY"
                  stroke-dasharray="3 3" class="stroke-teal-500/50" stroke-width="1"
                />
                <polyline
                  v-for="side in compareData.sides"
                  :key="side.id"
                  :points="side.polyline"
                  fill="none"
                  :stroke="side.color"
                  stroke-width="2.5"
                  stroke-linejoin="round"
                  stroke-linecap="round"
                />
                <g v-for="side in compareData.sides" :key="side.id + '-points'">
                  <circle
                    v-for="(pt, i) in side.points"
                    :key="i"
                    :cx="pt.x" :cy="pt.y"
                    :r="i === activeCompareIndex ? 4.5 : 2.5"
                    :fill="side.color"
                    stroke="white" stroke-width="1.2"
                  />
                </g>
                <text x="6" y="146" font-size="9" class="fill-gray-400">{{ compareData.labels[0] }}</text>
                <text x="310" y="146" font-size="9" text-anchor="end" class="fill-gray-400">{{ compareData.labels[compareData.labels.length - 1] }}</text>
              </svg>
              <p v-if="activeCompareIndex !== null" class="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 rounded-2xl bg-teal-50/80 px-3.5 py-2.5 text-sm tabular-nums text-gray-700 dark:bg-teal-500/10 dark:text-gray-200">
                <span class="font-semibold">{{ compareData.labels[activeCompareIndex] }}</span>
                <span v-for="side in compareData.sides" :key="side.id" class="flex items-center gap-1.5">
                  <span class="h-2 w-2 rounded-full" :style="{ background: side.color }"></span>
                  {{ side.sub?.name || '未命名订阅' }}
                  <span class="font-semibold">{{ side.points[activeCompareIndex].bytes === null ? '无数据' : formatBytes(side.points[activeCompareIndex].bytes) }}</span>
                </span>
                <span class="ml-auto text-[11px] text-gray-400">拖动折线切换日期</span>
              </p>
            </template>
            <p v-else class="mt-4 text-sm leading-relaxed text-gray-400">每日用量数据记录中，攒够两天快照后这里会显示两个机场的用量折线。</p>
          </template>
          <p v-else class="text-sm leading-relaxed text-gray-400">至少要有两个带流量信息的启用订阅，才能做双机场对比。</p>
        </div>
      </div>
      <div v-show="!isSectionHidden('cfQuota')" :style="{ order: sectionOrderIndex('cfQuota') }" class="border-t border-gray-100 first:border-t-0 dark:border-white/5">
        <button class="flex w-full items-center gap-3 px-5 py-4 text-left sm:px-6" @click="toggleSection('cfQuota')">
          <span class="text-[15px] font-semibold tracking-tight text-gray-800 dark:text-gray-100 sm:text-base">Cloudflare 额度</span>
          <span class="ml-auto truncate text-[13px] font-medium tabular-nums text-teal-700 dark:text-teal-300 sm:text-sm">{{ sectionSummaries.cfQuota }}</span>
          <svg class="h-4 w-4 shrink-0 text-gray-400 transition-transform duration-300 dark:text-gray-500" :class="{ 'rotate-180': openSections.cfQuota }" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M19 9l-7 7-7-7" /></svg>
        </button>
        <div v-show="isDashboard || openSections.cfQuota" class="px-5 pb-5 sm:px-6">
          <div class="flex items-center justify-between gap-3">
            <p class="text-xs leading-relaxed text-gray-400">
              今日 KV 免费额度（北京时间 08:00 重置）<span v-if="cfQuota?.cached"> · 查询于 {{ formatBeijingDateTime(cfQuota.cached.fetchedAt) }}</span>
            </p>
            <button
              class="shrink-0 rounded-full bg-teal-600 px-3.5 py-1.5 text-xs font-medium text-white transition-colors hover:bg-teal-700 disabled:opacity-50"
              :disabled="cfQuotaLoading"
              @click="fetchCfQuota(true)"
            >{{ cfQuotaLoading ? '查询中…' : '刷新额度' }}</button>
          </div>

          <p v-if="cfQuotaError" class="mt-3 rounded-2xl bg-amber-50/80 px-3.5 py-2.5 text-sm leading-relaxed text-amber-700 dark:bg-amber-500/10 dark:text-amber-300">{{ cfQuotaError }}</p>

          <template v-if="cfQuotaRows.length">
            <p v-if="cfQuotaStale" class="mt-3 text-xs text-amber-600 dark:text-amber-400">这是 {{ cfQuota.cached.date }}（UTC）的数据，已跨过重置时间，点「刷新额度」查今天的。</p>
            <div class="mt-4 space-y-3.5">
              <div v-for="row in cfQuotaRows" :key="row.key">
                <div class="flex items-baseline gap-2">
                  <span class="text-sm font-semibold text-gray-700 dark:text-gray-200">{{ row.label }}</span>
                  <span class="ml-auto shrink-0 text-sm font-semibold tabular-nums text-gray-800 dark:text-gray-100">
                    {{ row.used.toLocaleString('en-US') }} / {{ row.limit.toLocaleString('en-US') }}
                    <span class="ml-1 text-xs font-medium" :class="row.percent >= 80 ? 'text-amber-600 dark:text-amber-400' : 'text-gray-400'">{{ row.percent.toFixed(1) }}%</span>
                  </span>
                </div>
                <div class="mt-1.5 h-2 overflow-hidden rounded-full bg-gray-100 dark:bg-gray-800">
                  <div
                    class="h-full rounded-full transition-all duration-500"
                    :class="cfQuotaBarColor(row.percent)"
                    :style="{ width: Math.min(100, Math.max(row.used > 0 ? 2 : 0, row.percent)) + '%' }"
                  ></div>
                </div>
              </div>
            </div>
            <p class="mt-4 text-[11px] leading-relaxed text-gray-400">
              下次重置 {{ formatBeijingDateTime(cfQuota.cached.resetAt || cfQuota.resetAt) }}（北京时间）· 只在点刷新时查询并缓存，不自动轮询
            </p>
          </template>
          <div v-else-if="cfQuota && !cfQuota.configured" class="mt-3 rounded-2xl bg-teal-50/80 px-3.5 py-3 text-sm leading-relaxed text-teal-900 dark:bg-teal-500/10 dark:text-teal-100">
            <p class="font-semibold">还没配置查询令牌</p>
            <p class="mt-1 text-teal-800/80 dark:text-teal-200/80">
              在 Cloudflare 创建一个只读的 Account Analytics API 令牌，然后到 Pages 项目 misub 的设置里添加两个变量：
              <span class="font-mono text-[13px]">CF_ANALYTICS_TOKEN</span>（选 Secret 类型）和
              <span class="font-mono text-[13px]">CF_ACCOUNT_ID</span>（你的账号 ID），保存并重新部署后，回来点「刷新额度」即可。
            </p>
          </div>
          <p v-else class="mt-3 text-sm leading-relaxed text-gray-400">
            {{ cfQuotaLoading ? '正在读取上次查询结果…' : '还没有查询记录，点「刷新额度」查一次今天的 KV 用量。' }}
          </p>
        </div>
      </div>
    </div>

  </section>
</template>

<style scoped>
/* 仪表盘模式：折叠项变小部件卡片网格 */
.dashboard-grid {
  display: grid;
  gap: 1rem;
  align-items: stretch;
}
@media (min-width: 768px) {
  .dashboard-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .dashboard-grid > .section-wide {
    grid-column: 1 / -1;
  }
}
.dashboard-grid > div {
  border: 1px solid rgb(0 0 0 / 0.05);
  border-radius: 1.25rem;
  background: rgb(255 255 255 / 0.92);
  box-shadow: 0 1px 3px rgb(15 23 42 / 0.04);
  overflow: hidden;
}
:global(.dark) .dashboard-grid > div {
  border-color: rgb(255 255 255 / 0.05);
  background: rgb(17 24 39 / 0.7);
}
/* 部件入场动画 */
@keyframes widget-in {
  from { opacity: 0; transform: translateY(6px); }
  to { opacity: 1; transform: translateY(0); }
}
.dashboard-grid > div {
  animation: widget-in 0.35s ease both;
}
.dashboard-grid > div:nth-child(2) { animation-delay: 0.05s; }
.dashboard-grid > div:nth-child(3) { animation-delay: 0.1s; }
.dashboard-grid > div:nth-child(4) { animation-delay: 0.15s; }
.dashboard-grid > div:nth-child(5) { animation-delay: 0.2s; }
.dashboard-grid > div:nth-child(6) { animation-delay: 0.25s; }
.dashboard-grid > div:nth-child(7) { animation-delay: 0.3s; }
.dashboard-grid > div:nth-child(8) { animation-delay: 0.35s; }
.dashboard-grid > div:nth-child(9) { animation-delay: 0.4s; }
.dashboard-grid > div:nth-child(10) { animation-delay: 0.45s; }
.dashboard-grid > div:nth-child(11) { animation-delay: 0.5s; }
@media (prefers-reduced-motion: reduce) {
  .dashboard-grid > div { animation: none; }
}
/* 仪表盘全展开，隐藏折叠箭头 */
.dashboard-grid > div > button > svg:last-child {
  display: none;
}
.dashboard-grid > div > button {
  cursor: default;
  padding-bottom: 0.5rem;
}
.dashboard-grid > div > button > span:first-child {
  position: relative;
  padding-left: 0.65rem;
}
.dashboard-grid > div > button > span:first-child::before {
  content: '';
  position: absolute;
  left: 0;
  top: 12%;
  height: 76%;
  width: 3px;
  border-radius: 99px;
  background: #14b8a6;
}
.dashboard-grid > div > button > span:nth-child(2) {
  background: rgb(248 250 252);
  padding: 0.15rem 0.6rem;
  border-radius: 99px;
}
:global(.dark) .dashboard-grid > div > button > span:nth-child(2) {
  background: rgb(20 184 166 / 0.12);
}
</style>
