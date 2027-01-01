<script setup>
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import {
  ANOMALY_THRESHOLDS,
  computeAnomalyDates,
  detectResetsByDate,
  normalizeAnomalyThreshold,
} from '../../../lib/chartMarks.js';
import { computeForecastInterval } from '../../../lib/forecastInterval.js';
import { buildForecastPoints } from '../../../lib/trendForecast.js';
import { getSubColor } from '../../../lib/subColors.js';
import { computeDailyQuantileBand, computeHolidayCompare, computeMonthForecast } from '../../../lib/trafficAnalysis.js';
import { remainingTitle } from '../../../lib/pageTitle.js';
import CardTitleIcon from '../../ui/CardTitleIcon.vue';

const props = defineProps({
  subscriptions: { type: Array, default: () => [] },
  manualNodeCount: { type: Number, default: 0 },
  profileCount: { type: Number, default: 0 },
  history: { type: Array, default: () => [] },
  periodUsage: { type: Object, default: null },
  lastUpdated: { type: Number, default: null },
  isRefreshing: { type: Boolean, default: false },
  page: { type: String, default: 'home' },
});


const REASONABLE_LIMIT = 10 * 1024 ** 5; // 10 PB，超过视为无限流量不计入

// 平滑折线路径（Catmull-Rom 转三次贝塞尔，只改呈现，数据点不变）
const smoothPath = (pts) => {
  if (!pts.length) return '';
  if (pts.length < 3) return `M${pts.map((pt) => `${pt.x.toFixed(1)},${pt.y.toFixed(1)}`).join(' L')}`;
  let d = `M${pts[0].x.toFixed(1)},${pts[0].y.toFixed(1)}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[Math.min(pts.length - 1, i + 2)];
    const c1x = p1.x + (p2.x - p0.x) / 6;
    const c1y = p1.y + (p2.y - p0.y) / 6;
    const c2x = p2.x - (p3.x - p1.x) / 6;
    const c2y = p2.y - (p3.y - p1.y) / 6;
    d += ` C${c1x.toFixed(1)},${c1y.toFixed(1)} ${c2x.toFixed(1)},${c2y.toFixed(1)} ${p2.x.toFixed(1)},${p2.y.toFixed(1)}`;
  }
  return d;
};

const formatBytes = (bytes) => {
  if (!bytes || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
  let i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  let value = bytes / 1024 ** i;
  if (value >= 999.9995 && i < units.length - 1) { value /= 1024; i += 1; }
  return i === 0 ? `${Math.round(value)} B` : `${value.toFixed(3)} ${units[i]}`;
};

// 速率表专用：统一换算成 MB 数值（表头注明单位），避免每格带单位挤爆手机列宽
const formatRateMB = (bytes) => {
  if (bytes === null || bytes === undefined) return '—';
  return (bytes / 1024 ** 2).toFixed(3);
};

// 预计可用时长：一年以内报天数，超过一年报年数，避免 23290 天这种没意义的大数字
const formatEstDays = (days) => {
  if (days === null || days === undefined) return '';
  if (days < 365) return `${days} 天`;
  const years = days / 365;
  return years < 10 ? `约 ${years.toFixed(1)} 年` : `约 ${Math.round(years)} 年`;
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

// 标签页标题显示总剩余，离开概览（登出/切页卸载）恢复默认
watch(
  () => [totalTraffic.value.remaining, totalTraffic.value.hasData],
  ([remaining, hasData]) => { document.title = remainingTitle(remaining, hasData); },
  { immediate: true },
);
onUnmounted(() => { document.title = 'MISUB'; });

// 总流量卡波浪填充高度：随已用百分比，至少留一点可见波浪
const waveHeight = computed(() => Math.max(8, Math.min(90, totalTraffic.value.percent)));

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

// 上次更新时间：以订阅实际上报时间（lastLocalReportAt）为准，
// 没有本地上报时退回页面刷新时间。某个订阅超过 1 小时没上报时单独标注。
const lastDataUpdate = computed(() => {
  const times = enabledSubs.value
    .map((sub) => Number(sub.lastLocalReportAt || 0))
    .filter((t) => t > 0);
  if (!times.length) return { latest: props.lastUpdated || null, staleCount: 0 };
  const latest = Math.max(...times);
  const staleCount = times.filter((t) => latest - t > 60 * 60 * 1000).length;
  return { latest, staleCount };
});

const updatedStale = computed(() => {
  const { latest, staleCount } = lastDataUpdate.value;
  return staleCount > 0 || (latest && Date.now() - latest > 40 * 60 * 1000);
});

const updatedText = computed(() => {
  if (props.isRefreshing) return '正在更新…';
  const { latest, staleCount } = lastDataUpdate.value;
  if (!latest) return '';
  const d = new Date(latest);
  const now = new Date();
  const hhmm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  const sameDay = d.toDateString() === now.toDateString();
  const yesterday = new Date(now); yesterday.setDate(now.getDate() - 1);
  const dayLabel = sameDay ? '' : (d.toDateString() === yesterday.toDateString()
    ? '昨天 ' : `${d.getMonth() + 1}月${d.getDate()}日 `);
  const ageMin = Math.max(0, Math.floor((Date.now() - latest) / 60000));
  const ageText = ageMin < 1 ? '刚刚' : ageMin < 120 ? `${ageMin} 分钟前` : '';
  const staleText = staleCount > 0 ? ` · ${staleCount} 个订阅上报延迟` : '';
  return `上次更新 ${dayLabel}${hhmm}${ageText ? `（${ageText}）` : ''}${staleText}`;
});

// 流量重置日：某订阅已用在相邻两天快照间变小，折线图上用菱形标记并注明是哪个机场
const resetsByDate = computed(() => detectResetsByDate(props.history));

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
  const last7 = daily.slice(-7);
  const avgDaily = last7.length ? last7.reduce((a, d) => a + d.bytes, 0) / last7.length : 0;
  // 预测延伸：未来 7 天虚线（近 7 天日均），数据不足 3 天不画
  const forecastRaw = buildForecastPoints(daily, avgDaily, 7);
  const quantile = computeDailyQuantileBand(props.history);
  const max = Math.max(...recent.map((d) => d.bytes), avgDaily, quantile.sufficient ? quantile.p90 : 0, 1);
  const estDays = avgDaily > 0 && totalTraffic.value.remaining > 0
    ? Math.floor(totalTraffic.value.remaining / avgDaily)
    : null;
  // 折线图几何：viewBox 320x160，顶部留白放数值标签
  const W = 320, H = 160, padL = 6, padR = 10, padT = 20, padB = 20;
  const scaleMax = max * 1.15;
  const totalSlots = recent.length + forecastRaw.length;
  const x = (i) => totalSlots === 1 ? W / 2 : padL + (i / (totalSlots - 1)) * (W - padL - padR);
  const y = (v) => padT + (1 - v / scaleMax) * (H - padT - padB);
  const chartPoints = recent.map((d, i) => ({
    ...d,
    label: d.date.slice(5).replace('-', '/'),
    anomaly: anomalyDates.value.has(d.date),
    resets: resetsByDate.value.get(d.date) || [],
    x: x(i),
    y: y(d.bytes),
  }));
  const baseY = y(0);
  const forecastPoints = forecastRaw.map((d, i) => ({
    ...d,
    x: x(recent.length + i),
    y: y(d.bytes),
  }));
  return {
    points: chartPoints,
    forecastPoints,
    forecastPolyline: chartPoints.length && forecastPoints.length
      ? [chartPoints[chartPoints.length - 1], ...forecastPoints]
          .map((pt) => `${pt.x.toFixed(1)},${pt.y.toFixed(1)}`).join(' ')
      : '',
    polyline: chartPoints.map((pt) => `${pt.x.toFixed(1)},${pt.y.toFixed(1)}`).join(' '),
    linePath: smoothPath(chartPoints),
    forecastPath: chartPoints.length && forecastPoints.length
      ? smoothPath([chartPoints[chartPoints.length - 1], ...forecastPoints])
      : '',
    areaPath: chartPoints.length > 1
      ? `${smoothPath(chartPoints)} L${chartPoints[chartPoints.length - 1].x.toFixed(1)},${baseY.toFixed(1)} L${chartPoints[0].x.toFixed(1)},${baseY.toFixed(1)} Z`
      : '',
    area: chartPoints.length > 1
      ? `${chartPoints[0].x.toFixed(1)},${baseY.toFixed(1)} ${chartPoints.map((pt) => `${pt.x.toFixed(1)},${pt.y.toFixed(1)}`).join(' ')} ${chartPoints[chartPoints.length - 1].x.toFixed(1)},${baseY.toFixed(1)}`
      : '',
    quantile,
    band: quantile.sufficient
      ? { yTop: y(quantile.p75), yBottom: y(quantile.p25), p90Y: y(quantile.p90) }
      : null,
    grid: [max, max / 2].map((v) => ({ y: y(v), label: formatBytes(v) })),
    avgY: avgDaily > 0 ? y(avgDaily) : null,
    baseY,
    showValues: recent.length <= 7,
    xLabels: recent.length === 0
      ? []
      : [
          { x: chartPoints[0].x, label: chartPoints[0].label },
          ...(chartPoints.length > 1
            ? [{ x: chartPoints[chartPoints.length - 1].x, label: chartPoints[chartPoints.length - 1].label }]
            : []),
          ...(forecastPoints.length
            ? [{ x: forecastPoints[forecastPoints.length - 1].x, label: forecastPoints[forecastPoints.length - 1].label }]
            : []),
        ].filter((v, i, a) => a.findIndex((o) => o.x === v.x) === i),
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
  [...trend.value.points, ...trend.value.forecastPoints]
    .find((pt) => pt.date === selectedTrendDate.value)
  || trend.value.points[trend.value.points.length - 1]
  || null
);
// 折线图拖动/悬停查看：按指针横坐标找最近的点
const onTrendScrub = (event) => {
  const pts = [...trend.value.points, ...trend.value.forecastPoints];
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
      color: getSubColor(sub.id, SUB_LINE_COLORS[idx]),
      path: smoothPath(trend.value.points.map((pt) => ({
        x: pt.x,
        y: 20 + (1 - (byDate.get(pt.date)?.[sub.id]?.bytes || 0) / trend.value.scaleMax) * 120,
      }))),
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

// 用量异常：单日超过中位日用量 N 倍（阈值可调，默认 3 倍，至少攒够 4 天才判断）
// 同一阈值同时作用于每日折线图异常点、流量日历橙框和顶部状态行提醒
const anomalyThreshold = ref(normalizeAnomalyThreshold(localStorage.getItem('misubAnomalyThreshold')));
const setAnomalyThreshold = (value) => {
  anomalyThreshold.value = normalizeAnomalyThreshold(value);
  localStorage.setItem('misubAnomalyThreshold', String(anomalyThreshold.value));
};
const anomalyDates = computed(() => computeAnomalyDates(dailySeries.value, anomalyThreshold.value));

// 用量环比：日（最近一天 vs 前一天）/ 周（近7天 vs 前7天）；每日记录只保留33天，不再做月环比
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
      earliestDate: null,
      latestDate: null,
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
    // 预测区间：近 7 天逐日用量率均值 ± 1 倍标准差（样本不足/无波动时为 null，只显示预计日期）
    const interval = computeForecastInterval(points, sub.id, {
      remaining: traffic.remaining,
      avgDaily,
      cutoff,
    });
    rows.push({
      ...base,
      avgDaily,
      estDays,
      estDate: formatEstDate(estDays),
      earliestDate: interval ? formatEstDate(interval.earliestDays) : null,
      latestDate: interval ? formatEstDate(interval.latestDays) : null,
      spanDays,
      note: avgDaily > 0 ? null : '近期无用量',
    });
  }
  return rows.sort((a, b) => (a.estDays ?? Infinity) - (b.estDays ?? Infinity));
});

// 今日用量曲线：本日逐小时实际用量（不用近7天平均，复用时段统计同一次请求）
const todayCurveData = computed(() => props.periodUsage?.todayCurve || null);
const typicalChart = computed(() => {
  const data = todayCurveData.value;
  if (!data || !data.hours?.some((slot) => slot.hasData)) return null;
  const W = 320, H = 140, padL = 6, padR = 10, padT = 18, padB = 20;
  const max = Math.max(...data.hours.map((slot) => slot.bytes), 1);
  const scaleMax = max * 1.15;
  const x = (hour) => padL + (hour / 23) * (W - padL - padR);
  const y = (v) => padT + (1 - v / scaleMax) * (H - padT - padB);
  const points = data.hours.map((slot) => ({ ...slot, x: x(slot.hour), y: y(slot.bytes) }));
  // 只连已记录的小时，未到的小时不画假线
  const recorded = points.filter((pt) => pt.hasData);
  const baseY = y(0);
  return {
    points,
    linePath: smoothPath(recorded),
    areaPath: recorded.length > 1
      ? `${smoothPath(recorded)} L${recorded[recorded.length - 1].x.toFixed(1)},${baseY.toFixed(1)} L${recorded[0].x.toFixed(1)},${baseY.toFixed(1)} Z`
      : '',
    polyline: recorded.map((pt) => `${pt.x.toFixed(1)},${pt.y.toFixed(1)}`).join(' '),
    area: recorded.length
      ? `${recorded[0].x.toFixed(1)},${baseY.toFixed(1)} ${recorded.map((pt) => `${pt.x.toFixed(1)},${pt.y.toFixed(1)}`).join(' ')} ${recorded[recorded.length - 1].x.toFixed(1)},${baseY.toFixed(1)}`
      : '',
    baseY,
    grid: [max, max / 2].map((v) => ({ y: y(v), label: formatBytes(v) })),
    peakHour: data.peakHour,
    latestHour: recorded.length ? recorded[recorded.length - 1].hour : null,
    peakBytes: data.peakBytes,
    totalBytes: data.totalBytes,
    recordedMinutes: data.recordedMinutes,
    xLabels: [0, 6, 12, 18, 23].map((hour) => ({ x: x(hour), label: `${hour}时` })),
  };
});
const selectedTypicalHour = ref(null);
// 默认跟随最新记录的小时（数据刷新出新小时自动跳过去）；手动拖动后停在所选小时，
// 切回今日曲线页签时恢复跟随
const typicalFollowLatest = ref(true);
const activeTypicalPoint = computed(() => {
  if (!typicalChart.value) return null;
  const hour = typicalFollowLatest.value
    ? (typicalChart.value.latestHour ?? 0)
    : (selectedTypicalHour.value ?? typicalChart.value.latestHour ?? 0);
  return typicalChart.value.points[hour] || null;
});
const onTypicalScrub = (event) => {
  if (!typicalChart.value) return;
  const rect = event.currentTarget.getBoundingClientRect();
  const vx = ((event.clientX - rect.left) / rect.width) * 320;
  let nearest = typicalChart.value.points[0];
  for (const pt of typicalChart.value.points) {
    if (Math.abs(pt.x - vx) < Math.abs(nearest.x - vx)) nearest = pt;
  }
  selectedTypicalHour.value = nearest.hour;
  typicalFollowLatest.value = false;
};
// 今日峰值小时（速率表用，后端内部计算，不再返回 24 小时柱数据）
const todayPeak = computed(() => props.periodUsage?.todayPeak || null);

// 用量速率表：最近 1 / 3 小时平均速率 + 今日峰值小时（复用时段统计数据，零额外请求）
const usageRates = computed(() => props.periodUsage?.rates || null);
// 逐订阅速率明细：今日累计横条 + 近1小时速率，箭头表示近1小时比近3小时平均更快/更慢
const ratePerSub = computed(() => {
  const rows = usageRates.value?.perSub || [];
  const maxToday = Math.max(...rows.map((r) => r.todayBytes), 1);
  return rows.map((row) => ({
    ...row,
    width: Math.max(2, Math.round((row.todayBytes / maxToday) * 100)),
    trend: !row.last3hBytesPerHour || row.last1hBytesPerHour === null
      ? 'flat'
      : row.last1hBytesPerHour > row.last3hBytesPerHour * 1.2 ? 'up'
        : row.last1hBytesPerHour < row.last3hBytesPerHour * 0.8 ? 'down' : 'flat',
  }));
});

// 本月用量预测：纯前端，本月已用 + 近 7 个完整日日均 × 本月剩余天数（零额度）
const monthForecast = computed(() => computeMonthForecast(props.history));
const holidayCompare = computed(() => computeHolidayCompare(props.history));
const monthBarWidth = (row) => {
  const max = Math.max(...monthForecast.value.rows.map((r) => r.share), 1);
  return Math.max(3, Math.round((row.share / max) * 100));
};

// 速率表抽屉：点近1/3/6小时才展开该时段的共用量与逐订阅明细，默认全收起
const openRateKey = ref(null);
// 用量高峰时段画像：后端搭现有小时快照算近 33 天 0–23 时平均用量（零额外请求）
const peakProfile = computed(() => props.periodUsage?.peakProfile || null);
const rateTab = ref('rates');
const selectedPeakHour = ref(null);
const peakMaxAvg = computed(() => Math.max(...(peakProfile.value?.hours || []).map((h) => h.avgBytes || 0), 1));
const peakBarHeight = (slot) => (slot.avgBytes ? Math.max(3, Math.round((slot.avgBytes / peakMaxAvg.value) * 100)) : 0);
const peakDetail = computed(() => {
  const hours = peakProfile.value?.hours || [];
  const hour = selectedPeakHour.value ?? peakProfile.value?.peakHour;
  return hours.find((h) => h.hour === hour) || null;
});
// 详情当前显示的小时（未点选时为最忙时段）：柱子描边与横轴标签同步高亮，保证上下对得上
const peakShownHour = computed(() => selectedPeakHour.value ?? peakProfile.value?.peakHour ?? null);

// 合并部件的页签：排行/环比、预测/日历、时段/今日曲线
const rankCompareTab = ref('ranking');
const forecastHeatTab = ref('forecast');
const periodTab = ref('buckets');
watch(periodTab, (tab) => { if (tab === 'curve') typicalFollowLatest.value = true; });
const toggleRateDrawer = (key) => {
  openRateKey.value = openRateKey.value === key ? null : key;
};
const rateField = { last1h: 'last1hBytesPerHour', last3h: 'last3hBytesPerHour', last6h: 'last6hBytesPerHour' };
const rateRowsFor = (key) => {
  const field = rateField[key];
  const rows = ratePerSub.value.filter((r) => r[field] !== null && r[field] !== undefined);
  const max = Math.max(...rows.map((r) => r[field]), 1);
  return [...rows]
    .sort((a, b) => b[field] - a[field])
    .map((r) => ({ ...r, rateValue: r[field], rateWidth: Math.max(2, Math.round((r[field] / max) * 100)) }));
};

const rateCards = computed(() => [
  {
    key: 'last1h',
    label: '近1小时',
    rate: usageRates.value?.last1h || null,
  },
  {
    key: 'last3h',
    label: '近3小时',
    rate: usageRates.value?.last3h || null,
  },
  {
    key: 'last6h',
    label: '近6小时',
    rate: usageRates.value?.last6h || null,
  },
]);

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
  { key: 'rate', label: '用量速率表' },
  { key: 'ranking', label: '排行与环比' },
  { key: 'forecast', label: '预测与日历' },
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
// 首页只留核心部件，分析类部件（排行/环比/日历/预测/速率表）在「流量分析」导航页
const PAGE_SECTIONS = {
  home: ['usage', 'trend', 'periods'],
  analysis: ['ranking', 'forecast', 'rate'],
};
const inPage = (key) => (PAGE_SECTIONS[props.page] || PAGE_SECTIONS.home).includes(key);
const isSectionHidden = (key) => layout.value.hidden.includes(key);
const visibleSectionCount = computed(() =>
  SECTION_DEFS.filter((d) => inPage(d.key) && !isSectionHidden(d.key)).length
);
const orderedSectionDefs = computed(() =>
  layout.value.order
    .map((key) => SECTION_DEFS.find((d) => d.key === key))
    .filter((d) => d && inPage(d.key))
);
const moveSection = (key, dir) => {
  const order = [...layout.value.order];
  const i = order.indexOf(key);
  // 只和同页相邻部件交换位置，不串到另一页
  let j = i + dir;
  while (j >= 0 && j < order.length && !inPage(order[j])) j += dir;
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

// 仪表盘双列瀑布流排版：按每个部件的实际高度分配行跨度，
// 矮卡片下面不再留一整行空白（普通 grid 行高由最高的那张决定）
const dashboardGridRef = ref(null);
let masonryObserver = null;
let masonryQueued = false;
const layoutMasonry = () => {
  masonryQueued = false;
  const grid = dashboardGridRef.value;
  if (!grid || typeof window === 'undefined') return;
  const enabled = isDashboard.value && window.innerWidth >= 768;
  for (const child of grid.children) {
    if (!enabled || child.offsetParent === null) {
      if (child.style.gridRowEnd) child.style.gridRowEnd = '';
      continue;
    }
    const h = child.getBoundingClientRect().height;
    if (!h) continue;
    // 行高 8px + 间距 16px 为一个单位
    const span = Math.max(1, Math.ceil((h + 16) / 24));
    const value = `span ${span}`;
    if (child.style.gridRowEnd !== value) child.style.gridRowEnd = value;
  }
};
const queueMasonry = () => {
  if (masonryQueued) return;
  masonryQueued = true;
  requestAnimationFrame(layoutMasonry);
};
onMounted(() => {
  queueMasonry();
  window.addEventListener('resize', queueMasonry);
  if (typeof ResizeObserver !== 'undefined' && dashboardGridRef.value) {
    masonryObserver = new ResizeObserver(queueMasonry);
    for (const child of dashboardGridRef.value.children) masonryObserver.observe(child);
  }
});
onUnmounted(() => {
  window.removeEventListener('resize', queueMasonry);
  masonryObserver?.disconnect();
});
watch([isDashboard, layout, () => props.page], () => nextTick(queueMasonry));

const sectionSummaries = computed(() => ({
  usage: usageBars.value.length ? `最高 ${Math.max(...usageBars.value.map((x) => x.traffic.percent)).toFixed(0)}%` : '',
  trend: trend.value.avgDaily > 0
    ? `日均 ${formatBytes(trend.value.avgDaily)}${trend.value.estDate ? ` · 预计 ${trend.value.estDate} 耗尽` : ''}`
    : `已记录 ${trend.value.recordedDays} 天`,
  periods: todayPeriod.value?.total > 0
    ? `今日 ${formatBytes(todayPeriod.value.total)}`
    : (props.periodUsage?.entryCount ? '记录中' : '等待首次记录'),
  rate: usageRates.value?.last1h
    ? `近1小时 ${formatBytes(usageRates.value.last1h.bytesPerHour)}/小时`
    : '数据积累中',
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
  <section class="mx-auto mb-8 w-full space-y-3 sm:space-y-4" :class="isDashboard ? 'max-w-none' : 'max-w-3xl'">
    <!-- 流量分析页页眉：模式切换与自定义布局 -->
    <div v-if="page === 'analysis'" class="flex items-center justify-between gap-2 rounded-3xl bg-white/90 px-4 py-3 shadow-sm ring-1 ring-black/5 dark:bg-gray-900/70 dark:ring-white/5 sm:px-6">
      <p class="text-sm text-gray-500 dark:text-gray-400">排行与环比 · 预测与日历 · 速率表</p>
      <div class="flex shrink-0 items-center gap-2">
        <div class="flex rounded-full bg-gray-100 p-0.5 text-xs font-medium dark:bg-white/10">
          <button class="press-feedback rounded-full px-2.5 py-1 transition-colors" :class="isDashboard ? 'bg-white text-teal-700 shadow-sm dark:bg-gray-800 dark:text-teal-300' : 'text-gray-500 dark:text-gray-400'" @click="setOverviewMode('dashboard')">仪表盘</button>
          <button class="press-feedback rounded-full px-2.5 py-1 transition-colors" :class="!isDashboard ? 'bg-white text-teal-700 shadow-sm dark:bg-gray-800 dark:text-teal-300' : 'text-gray-500 dark:text-gray-400'" @click="setOverviewMode('simple')">简洁</button>
        </div>
        <button aria-label="自定义布局" class="rounded-full bg-gray-100 px-2.5 py-1.5 text-xs font-medium text-gray-600 transition-colors hover:bg-gray-200 dark:bg-white/10 dark:text-gray-300 dark:hover:bg-white/15" @click="showLayoutPanel = !showLayoutPanel">自定义布局</button>
      </div>
    </div>

    <!-- 总流量：状态行、模式切换与关键数字都收进这一张卡，首屏不再叠三层 -->
    <div v-if="page === 'home'" class="relative overflow-hidden rounded-3xl bg-white/90 shadow-sm dark:bg-gray-900/70 ring-1 ring-black/5 dark:ring-white/5 px-4 py-4 sm:px-6 sm:py-5">
      <div class="absolute inset-x-0 top-0 h-[3px] bg-teal-500/70"></div>
      <div v-if="totalTraffic.hasData" class="total-wave" aria-hidden="true" :style="{ height: waveHeight + '%' }">
        <svg class="total-wave-svg wave-back" viewBox="0 0 600 24" preserveAspectRatio="none"><path d="M0 12 Q75 2 150 12 T300 12 T450 12 T600 12 V24 H0 Z" /></svg>
        <svg class="total-wave-svg" viewBox="0 0 600 24" preserveAspectRatio="none"><path d="M0 12 Q75 2 150 12 T300 12 T450 12 T600 12 V24 H0 Z" /></svg>
      </div>
      <div class="relative">

      <!-- 状态一句话 + 更新时间 -->
      <div class="flex items-center justify-between gap-3">
        <p class="flex min-w-0 items-center gap-2 text-[13px] font-medium sm:text-sm" :class="statusLine.ok ? 'text-gray-700 dark:text-gray-200' : 'text-amber-600 dark:text-amber-400'">
          <span class="h-2 w-2 shrink-0 rounded-full" :class="statusLine.ok ? 'bg-emerald-500' : 'bg-amber-500'"></span>
          <span class="min-w-0 break-words">{{ statusLine.text }}</span>
        </p>
        <p v-if="updatedText" class="shrink-0 text-xs tabular-nums" :class="updatedStale ? 'font-medium text-amber-600 dark:text-amber-400' : 'text-gray-500 dark:text-gray-400'">{{ updatedText }}</p>
      </div>

      <!-- 标题 + 模式切换 / 自定义布局（右上角小控件） -->
      <div class="mt-3 flex items-center justify-between gap-2">
        <p class="flex min-w-0 items-center gap-2 text-sm font-medium text-gray-500 dark:text-gray-400">
          <CardTitleIcon name="total" />
          <span class="shrink-0">{{ remainingFirst ? '剩余总流量' : '总流量' }}</span>
          <span v-if="totalTraffic.hasData && !isDashboard" class="rounded-full bg-emerald-50 px-2 py-0.5 text-xs font-semibold tabular-nums text-emerald-700 dark:bg-emerald-500/10 dark:text-emerald-300">
            {{ (remainingFirst ? 100 - totalTraffic.percent : totalTraffic.percent).toFixed(1) }}%
          </span>
        </p>
        <div class="flex shrink-0 items-center gap-1.5">
          <div class="inline-flex rounded-full bg-gray-100 p-0.5 dark:bg-gray-800">
            <button
              v-for="mode in [{ key: 'dashboard', label: '仪表盘' }, { key: 'simple', label: '简洁' }]"
              :key="mode.key"
              class="rounded-full px-2.5 py-1 text-xs transition-colors sm:px-3.5"
              :class="overviewMode === mode.key ? 'bg-white font-medium text-gray-800 shadow-sm dark:bg-gray-700 dark:text-white' : 'text-gray-500 dark:text-gray-400'"
              @click="setOverviewMode(mode.key)"
            >{{ mode.label }}</button>
          </div>
          <button
            @click="showLayoutPanel = !showLayoutPanel"
            class="flex items-center gap-1.5 rounded-full px-2.5 py-1.5 text-xs text-gray-500 ring-1 ring-black/5 transition-colors hover:text-teal-600 dark:text-gray-400 dark:ring-white/10 dark:hover:text-teal-400"
            title="自定义布局"
            aria-label="自定义布局"
          >
            <svg xmlns="http://www.w3.org/2000/svg" class="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h13M21 18h-1" /><circle cx="16" cy="6" r="2" /><circle cx="10" cy="12" r="2" /><circle cx="19" cy="18" r="2" /></svg>
            <span class="hidden sm:inline">自定义布局</span>
          </button>
        </div>
      </div>

      <template v-if="totalTraffic.hasData">
        <div class="mt-2 flex items-center justify-between gap-4">
          <p class="min-w-0 tabular-nums text-gray-900 dark:text-white">
            <span class="text-[32px] font-semibold leading-none tracking-tight sm:text-5xl">{{ formatBytes(animatedBytes) }}</span>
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
        <div class="mt-3.5 h-2.5 overflow-hidden rounded-full bg-emerald-100 dark:bg-emerald-500/15">
          <div
            class="chart-bar h-full rounded-full transition-all duration-500"
            :class="barColor(totalTraffic.percent)"
            :style="{ width: Math.max(totalTraffic.percent, 1) + '%' }"
          ></div>
        </div>
        <p class="mt-2.5 flex flex-wrap gap-x-4 gap-y-1 text-[13px] tabular-nums text-gray-500 dark:text-gray-400">
          <span>已用 <span class="font-semibold text-gray-800 dark:text-gray-100">{{ formatBytes(totalTraffic.used) }}</span></span>
          <span>剩余 <span class="font-semibold text-emerald-700 dark:text-emerald-300">{{ formatBytes(totalTraffic.remaining) }}</span></span>
          <span>总量 <span class="font-semibold text-gray-800 dark:text-gray-100">{{ formatBytes(totalTraffic.total) }}</span></span>
        </p>
      </template>
      <p v-else class="mt-2 text-sm text-gray-400">
        暂无流量数据，刷新订阅后这里会显示总用量与剩余。
      </p>

      <!-- 关键数字：一条横排小数字，不再占四张大卡 -->
      <div class="mt-4 grid grid-cols-4 divide-x divide-gray-100 border-t border-gray-100 pt-3 dark:divide-white/5 dark:border-white/5">
        <div v-for="stat in stats" :key="stat.label" class="min-w-0 px-2.5 first:pl-0 last:pr-0 sm:px-4">
          <p class="truncate text-[11px] font-semibold tracking-wider text-gray-500 dark:text-gray-400 sm:text-xs">{{ stat.label }}</p>
          <p
            class="mt-0.5 truncate text-base font-semibold leading-tight tabular-nums tracking-tight sm:text-xl"
            :class="stat.warn ? 'text-amber-600 dark:text-amber-400' : 'text-gray-900 dark:text-white'"
          >{{ stat.value }}</p>
          <p class="mt-0.5 truncate text-[11px] text-gray-500 dark:text-gray-400 sm:text-xs" :title="stat.sub">{{ stat.sub }}</p>
        </div>
      </div>
      </div>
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
    <div ref="dashboardGridRef" v-show="visibleSectionCount > 0" :class="isDashboard ? 'dashboard-grid' : 'flex flex-col overflow-hidden rounded-3xl bg-white/90 shadow-sm ring-1 ring-black/5 dark:bg-gray-900/70 dark:ring-white/5'">
      <div v-show="inPage('usage') && !isSectionHidden('usage')" :style="{ order: sectionOrderIndex('usage') }" class="section-wide border-t border-gray-100 first:border-t-0 dark:border-white/5">
        <button class="flex w-full items-center gap-2 px-4 py-3 text-left sm:gap-3 sm:px-5 sm:py-3.5" @click="toggleSection('usage')">
          <CardTitleIcon name="usage" />
          <span class="shrink-0 whitespace-nowrap text-[15px] font-semibold tracking-tight text-gray-800 dark:text-gray-100 sm:text-base">各订阅流量使用率</span>
          <span class="ml-auto min-w-0 break-words text-right text-[13px] font-medium tabular-nums text-teal-700 dark:text-teal-300 sm:text-sm">{{ sectionSummaries.usage }}</span>
          <svg class="h-4 w-4 shrink-0 text-gray-400 transition-transform duration-300 dark:text-gray-500" :class="{ 'rotate-180': openSections.usage }" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M19 9l-7 7-7-7" /></svg>
        </button>
        <div v-show="isDashboard || openSections.usage" class="px-4 pb-4 sm:px-5">
        <div v-if="usageBars.length" class="mt-4 grid gap-x-8 gap-y-4 md:grid-cols-2">
          <div v-for="{ sub, traffic } in usageBars" :key="sub.id">
            <div class="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 text-sm">
              <span class="flex min-w-0 items-center gap-1.5 font-medium text-gray-800 dark:text-gray-100">
                <span v-if="getSubColor(sub)" class="h-2 w-2 shrink-0 rounded-full" :style="{ background: getSubColor(sub) }"></span>
                <span class="min-w-0 truncate">{{ sub.name || '未命名订阅' }}</span>
              </span>
              <span class="shrink-0 text-[13px] tabular-nums text-gray-400 sm:text-sm">
                {{ remainingFirst ? `剩余 ${formatBytes(traffic.remaining)}` : formatBytes(traffic.used) }} / {{ formatBytes(traffic.total) }}
                <span class="ml-1 font-semibold text-gray-700 dark:text-gray-200">{{ (remainingFirst ? 100 - traffic.percent : traffic.percent).toFixed(1) }}%</span>
              </span>
            </div>
            <div class="mt-1.5 h-2 overflow-hidden rounded-full bg-emerald-100 dark:bg-emerald-500/15">
              <div
                class="chart-bar h-full rounded-full transition-all duration-500"
                :class="getSubColor(sub) ? '' : barColor(traffic.percent)"
                :style="{ width: Math.max(traffic.percent, 1) + '%', backgroundColor: getSubColor(sub) || undefined }"
              ></div>
            </div>
          </div>
        </div>
        <p v-else class="mt-4 text-sm text-gray-400">暂无数据</p>
        </div>
      </div>
      <div v-show="inPage('trend') && !isSectionHidden('trend')" :style="{ order: sectionOrderIndex('trend') }" class="section-wide border-t border-gray-100 first:border-t-0 dark:border-white/5">
        <button class="flex w-full items-center gap-2 px-4 py-3 text-left sm:gap-3 sm:px-5 sm:py-3.5" @click="toggleSection('trend')">
          <CardTitleIcon name="trend" />
          <span class="shrink-0 whitespace-nowrap text-[15px] font-semibold tracking-tight text-gray-800 dark:text-gray-100 sm:text-base">每日流量用量</span>
          <span class="ml-auto min-w-0 break-words text-right text-[13px] font-medium tabular-nums text-teal-700 dark:text-teal-300 sm:text-sm">{{ sectionSummaries.trend }}</span>
          <svg class="h-4 w-4 shrink-0 text-gray-400 transition-transform duration-300 dark:text-gray-500" :class="{ 'rotate-180': openSections.trend }" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M19 9l-7 7-7-7" /></svg>
        </button>
        <div v-show="isDashboard || openSections.trend" class="px-4 pb-4 sm:px-5">
        <div v-if="trend.points.length" class="mt-3 flex items-center justify-between gap-3">
          <button
            class="press-feedback rounded-full px-3 py-1 text-xs font-medium transition-colors"
            :class="showSubLines ? 'bg-teal-600 text-white' : 'bg-gray-100 text-gray-500 hover:bg-gray-200 dark:bg-gray-800 dark:text-gray-400'"
            @click="toggleSubLines"
          >各机场分线</button>
          <label class="flex items-center gap-1.5 text-[11px] text-gray-400">
            异常阈值
            <select
              class="rounded-full bg-gray-100 px-2 py-1 text-xs font-medium text-gray-700 outline-none dark:bg-gray-800 dark:text-gray-200"
              :value="anomalyThreshold"
              aria-label="用量异常阈值"
              @change="setAnomalyThreshold($event.target.value)"
            >
              <option v-for="factor in ANOMALY_THRESHOLDS" :key="factor" :value="factor">{{ factor }} 倍</option>
            </select>
          </label>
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
            <line x1="6" x2="310" :y1="g.y" :y2="g.y" stroke-dasharray="3 3" class="chart-grid-line" />
            <text x="6" :y="g.y - 3" class="chart-axis-label">{{ g.label }}</text>
          </g>
          <line x1="6" x2="310" :y1="trend.baseY" :y2="trend.baseY" class="chart-baseline" />
          <defs>
            <linearGradient id="trendAreaGrad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" style="stop-color: var(--color-teal-400)" stop-opacity="0.28" />
              <stop offset="100%" style="stop-color: var(--color-teal-400)" stop-opacity="0.02" />
            </linearGradient>
          </defs>
          <g v-if="trend.band" class="quantile-band">
            <rect x="6" width="304" :y="trend.band.yTop" :height="Math.max(0, trend.band.yBottom - trend.band.yTop)" class="fill-teal-500/10 dark:fill-teal-400/10" />
            <line x1="6" x2="310" :y1="trend.band.p90Y" :y2="trend.band.p90Y" stroke-dasharray="2 4" class="stroke-teal-600/40 dark:stroke-teal-300/40" stroke-width="1" />
          </g>
          <path v-if="trend.areaPath" :d="trend.areaPath" fill="url(#trendAreaGrad)" />
          <g v-if="showSubLines">
            <path
              v-for="line in trendSubLines"
              :key="line.id"
              :d="line.path"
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
            <line x1="6" x2="310" :y1="trend.avgY" :y2="trend.avgY" stroke-dasharray="5 4" class="chart-avg-line" />
            <text x="310" :y="trend.avgY - 3" text-anchor="end" class="chart-axis-label">日均 {{ formatBytes(trend.avgDaily) }}</text>
          </g>
          <line
            v-if="activeTrendPoint"
            :x1="activeTrendPoint.x" :x2="activeTrendPoint.x"
            y1="14" :y2="trend.baseY"
            stroke-dasharray="3 3"
            class="stroke-teal-500/50"
            stroke-width="1"
          />
          <path
            v-if="trend.points.length > 1"
            :d="trend.linePath"
            fill="none"
            class="stroke-teal-600 dark:stroke-teal-400"
            stroke-width="3"
            stroke-linejoin="round"
            stroke-linecap="round"
          />
          <path
            v-if="trend.forecastPoints.length"
            :d="trend.forecastPath"
            fill="none"
            stroke-dasharray="5 4"
            class="stroke-teal-600/60 dark:stroke-teal-400/60"
            stroke-width="2.5"
            stroke-linejoin="round"
            stroke-linecap="round"
          />
          <g v-for="pt in trend.forecastPoints" :key="'f-' + pt.date">
            <circle :cx="pt.x" :cy="pt.y" r="3" class="fill-white stroke-teal-600 dark:fill-gray-900 dark:stroke-teal-400" stroke-width="1.5" />
            <circle :cx="pt.x" :cy="pt.y" r="13" fill="transparent" class="cursor-pointer" @click="selectedTrendDate = pt.date">
              <title>{{ pt.date }} 预测用量：{{ formatBytes(pt.bytes) }}</title>
            </circle>
          </g>
          <text
            v-if="trend.forecastPoints.length"
            :x="trend.forecastPoints[trend.forecastPoints.length - 1].x"
            :y="trend.forecastPoints[trend.forecastPoints.length - 1].y - 9"
            font-size="10.5" font-weight="600" text-anchor="end"
            class="fill-teal-700 dark:fill-teal-300"
            style="paint-order: stroke; stroke: rgba(255,255,255,0.85); stroke-width: 3px"
          >预测 {{ formatBytes(trend.forecastPoints[trend.forecastPoints.length - 1].bytes) }}</text>
          <g v-for="(pt, i) in trend.points" :key="pt.date">
            <text
              v-if="pt.bytes === trend.maxBytes || i === trend.points.length - 1"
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
            <polygon
              v-if="pt.resets.length"
              :points="`${pt.x},${pt.y + 8} ${pt.x + 5},${pt.y + 13} ${pt.x},${pt.y + 18} ${pt.x - 5},${pt.y + 13}`"
              class="fill-sky-600 dark:fill-sky-400"
              stroke="white" stroke-width="1.2"
            >
              <title>{{ pt.date }}：{{ pt.resets.join('、') }} 流量已重置</title>
            </polygon>
            <circle
              :cx="pt.x" :cy="pt.y" r="15"
              fill="transparent"
              class="cursor-pointer"
              @click="selectedTrendDate = pt.date"
            >
              <title>{{ pt.date }}：{{ formatBytes(pt.bytes) }}{{ pt.anomaly ? '（异常偏高）' : '' }}{{ pt.resets.length ? `（${pt.resets.join('、')} 流量已重置）` : '' }}</title>
            </circle>
          </g>
          <text
            v-for="(xl, i) in trend.xLabels"
            :key="i"
            :x="xl.x"
            y="156"
            :text-anchor="trend.xLabels.length > 1 && i === 0 ? 'start' : trend.xLabels.length > 1 && i === trend.xLabels.length - 1 ? 'end' : 'middle'"
            class="chart-axis-label"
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
          <span v-if="activeTrendPoint.isForecast" class="text-xs font-medium text-teal-700 dark:text-teal-300">预测用量（近 7 天日均）</span>
          <span v-else-if="trend.avgDaily > 0" class="text-xs tabular-nums" :class="activeTrendPoint.bytes > trend.avgDaily ? 'text-amber-600 dark:text-amber-400' : 'text-emerald-600 dark:text-emerald-400'">
            {{ activeTrendPoint.bytes >= trend.avgDaily ? '比日均高' : '比日均低' }} {{ formatBytes(Math.abs(activeTrendPoint.bytes - trend.avgDaily)) }}（{{ Math.abs(Math.round((activeTrendPoint.bytes / trend.avgDaily - 1) * 100)) }}%）
          </span>
          <span v-if="!activeTrendPoint.isForecast && activeTrendPoint.anomaly" class="text-xs font-medium text-amber-600 dark:text-amber-400">异常偏高</span>
          <span v-if="!activeTrendPoint.isForecast && activeTrendPoint.resets.length" class="text-xs font-medium text-sky-700 dark:text-sky-300">{{ activeTrendPoint.resets.join('、') }} 流量已重置</span>
          <span class="ml-auto text-[11px] text-gray-400">拖动折线切换日期</span>
        </div>
        <p v-if="trend.forecastPoints.length" class="mt-1.5 text-[11px] text-gray-400">虚线为未来 7 天预测用量（按近 7 天日均），点虚线上的点可看预计值</p>
        <p v-if="trend.points.length && trend.quantile.sufficient" class="quantile-caption mt-1.5 text-[11px] leading-relaxed tabular-nums text-gray-400">
          淡色带为正常区间 {{ formatBytes(trend.quantile.p25) }}–{{ formatBytes(trend.quantile.p75) }}/天（近 {{ trend.quantile.days }} 个完整日中间一半）· 点虚线为 90% 的日子不超过 {{ formatBytes(trend.quantile.p90) }}<template v-if="trend.quantile.todayBytes !== null"> · 今天目前累计 {{ formatBytes(trend.quantile.todayBytes) }}，{{ trend.quantile.todayStatus === 'high' ? '已高于正常区间上限' : trend.quantile.todayStatus === 'low' ? '还在正常区间下限以下（今天还没过完）' : '在正常区间内（今天还没过完）' }}</template>
        </p>
        <p v-else-if="trend.points.length" class="quantile-caption mt-1.5 text-[11px] text-gray-400">正常区间积累中（完整日 {{ trend.quantile.days }}/7 天，攒够后显示分位数带）</p>
        <p v-if="trend.points.length && trend.estDate" class="mt-2 text-xs tabular-nums text-gray-400">
          近 7 天日均 {{ formatBytes(trend.avgDaily) }} · 剩余 {{ formatBytes(totalTraffic.remaining) }} · 预计 {{ trend.estDate }} 耗尽（{{ formatEstDays(trend.estDays) }}后）<span v-if="trend.points.some((pt) => pt.anomaly)"> · 橙色点为异常偏高</span>
        </p>
        <p v-if="!trend.points.length" class="mt-4 text-sm leading-relaxed text-gray-400">
          趋势数据记录中（已记录 {{ trend.recordedDays }} 天）。每天自动记一条，明天起这里会显示每日用量折线图和剩余可用天数估算。
        </p>
        </div>
      </div>
      <div v-show="inPage('periods') && !isSectionHidden('periods')" :style="{ order: sectionOrderIndex('periods') }" class="border-t border-gray-100 first:border-t-0 dark:border-white/5">
        <button class="flex w-full items-center gap-2 px-4 py-3 text-left sm:gap-3 sm:px-5 sm:py-3.5" @click="toggleSection('periods')">
          <CardTitleIcon name="periods" />
          <span class="shrink-0 whitespace-nowrap text-[15px] font-semibold tracking-tight text-gray-800 dark:text-gray-100 sm:text-base">时段流量消耗</span>
          <span class="ml-auto min-w-0 break-words text-right text-[13px] font-medium tabular-nums text-teal-700 dark:text-teal-300 sm:text-sm">{{ sectionSummaries.periods }}</span>
          <svg class="h-4 w-4 shrink-0 text-gray-400 transition-transform duration-300 dark:text-gray-500" :class="{ 'rotate-180': openSections.periods }" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M19 9l-7 7-7-7" /></svg>
        </button>
        <div v-show="isDashboard || openSections.periods" class="min-w-0 px-4 pb-5 sm:px-6">
          <template v-if="activePeriod">
            <div class="mb-3 inline-flex rounded-full bg-gray-100 p-0.5 dark:bg-gray-800">
              <button class="press-feedback rounded-full px-3.5 py-1 text-xs transition-colors" :class="periodTab === 'buckets' ? 'bg-white font-medium text-gray-800 shadow-sm dark:bg-gray-700 dark:text-white' : 'text-gray-500 dark:text-gray-400'" @click="periodTab = 'buckets'">四时段</button>
              <button class="press-feedback rounded-full px-3.5 py-1 text-xs transition-colors" :class="periodTab === 'curve' ? 'bg-white font-medium text-gray-800 shadow-sm dark:bg-gray-700 dark:text-white' : 'text-gray-500 dark:text-gray-400'" @click="periodTab = 'curve'">今日曲线</button>
            </div>
            <div v-show="periodTab === 'buckets'" class="tab-panel">
            <div class="flex w-full max-w-full rounded-full bg-gray-100 p-0.5 dark:bg-gray-800 sm:inline-flex sm:w-auto">
              <button
                v-for="range in periodUsage.ranges"
                :key="range.key"
                class="min-w-0 flex-1 rounded-full px-1.5 py-1 text-xs transition-colors sm:flex-none sm:px-3.5"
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
              <div v-for="bucket in activePeriod.buckets" :key="bucket.key" class="min-w-0">
                <div class="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
                  <span class="shrink-0 text-sm font-semibold text-gray-700 dark:text-gray-200">{{ bucket.label }}</span>
                  <span class="min-w-0 text-[11px] tabular-nums text-gray-400">{{ bucket.range }}</span>
                  <span v-if="bucket.hasData" class="ml-auto shrink-0 text-sm font-semibold tabular-nums text-gray-800 dark:text-gray-100">
                    {{ formatBytes(bucket.bytes) }}
                    <span class="ml-1 text-xs font-medium text-gray-400">{{ bucket.share.toFixed(1) }}%</span>
                  </span>
                  <span v-else class="ml-auto shrink-0 text-xs text-gray-400">未记录</span>
                </div>
                <div class="mt-1.5 h-2 overflow-hidden rounded-full bg-gray-100 dark:bg-gray-800">
                  <div
                    class="chart-bar h-full rounded-full transition-all duration-500"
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

            </div>
            <!-- 今日用量曲线：本日逐小时实际用量 -->
            <div v-show="periodTab === 'curve'" class="tab-panel min-w-0">
              <div class="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
                <span class="text-sm font-semibold text-gray-700 dark:text-gray-200">今日用量曲线</span>
                <span class="text-[11px] text-gray-500 dark:text-gray-400">本日逐小时实际用量</span>
                <span v-if="typicalChart && typicalChart.peakHour !== null" class="min-w-0 text-[11px] font-medium tabular-nums text-teal-700 dark:text-teal-300 sm:ml-auto">
                  今日 {{ typicalChart.peakHour }} 时最忙 · 用了 {{ formatBytes(typicalChart.peakBytes) }}
                </span>
              </div>
              <template v-if="typicalChart">
                <svg
                  viewBox="0 0 320 140"
                  class="mx-auto mt-2 block w-full max-w-2xl touch-pan-y select-none"
                  role="img" aria-label="今日用量曲线"
                  @pointerdown="onTypicalScrub"
                  @pointermove="onTypicalScrub"
                >
                  <g v-for="g in typicalChart.grid" :key="g.label">
                    <line x1="6" x2="310" :y1="g.y" :y2="g.y" stroke-dasharray="3 3" class="chart-grid-line" />
                    <text x="6" :y="g.y - 3" class="chart-axis-label">{{ g.label }}</text>
                  </g>
                  <line x1="6" x2="310" :y1="typicalChart.baseY" :y2="typicalChart.baseY" class="chart-baseline" />
                  <defs>
                    <linearGradient id="typicalAreaGrad" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" style="stop-color: var(--color-teal-400)" stop-opacity="0.28" />
                      <stop offset="100%" style="stop-color: var(--color-teal-400)" stop-opacity="0.02" />
                    </linearGradient>
                  </defs>
                  <path v-if="typicalChart.areaPath" :d="typicalChart.areaPath" fill="url(#typicalAreaGrad)" />
                  <path :d="typicalChart.linePath" fill="none" class="stroke-teal-600 dark:stroke-teal-400" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round" />
                  <line
                    v-if="activeTypicalPoint"
                    :x1="activeTypicalPoint.x" :x2="activeTypicalPoint.x"
                    y1="10" :y2="typicalChart.baseY"
                    stroke-dasharray="3 3" class="stroke-teal-500/50" stroke-width="1"
                  />
                  <circle
                    v-if="activeTypicalPoint"
                    :cx="activeTypicalPoint.x" :cy="activeTypicalPoint.y" r="4.5"
                    class="fill-teal-600 dark:fill-teal-400" stroke="white" stroke-width="1.5"
                  />
                  <text
                    v-for="(xl, i) in typicalChart.xLabels" :key="i"
                    :x="xl.x" y="136"
                    :text-anchor="i === 0 ? 'start' : i === typicalChart.xLabels.length - 1 ? 'end' : 'middle'"
                    class="chart-axis-label"
                  >{{ xl.label }}</text>
                </svg>
                <p v-if="activeTypicalPoint" class="mt-1 rounded-2xl bg-teal-50/80 px-3.5 py-2.5 text-sm tabular-nums text-gray-700 dark:bg-teal-500/10 dark:text-gray-200">
                  <span class="font-semibold">{{ activeTypicalPoint.hour }} 时</span>
                  · 用了 <span class="font-semibold text-teal-700 dark:text-teal-300">{{ activeTypicalPoint.hasData ? formatBytes(activeTypicalPoint.bytes) : '未记录' }}</span>
                  <span v-if="activeTypicalPoint.hasData && activeTypicalPoint.recordedMinutes < 60" class="text-xs text-gray-400">（已记录 {{ activeTypicalPoint.recordedMinutes }} 分钟）</span>
                  <span class="ml-1 text-[11px] text-gray-400">拖动曲线切换小时</span>
                </p>
                <p class="mt-2 text-[11px] tabular-nums text-gray-400">今日共用 {{ formatBytes(typicalChart.totalBytes) }} · 已记录 {{ typicalChart.recordedMinutes }} 分钟，未到的小时不画线</p>
              </template>
              <p v-else class="mt-3 rounded-2xl bg-teal-50/80 px-3.5 py-2.5 text-sm leading-relaxed text-teal-800 dark:bg-teal-500/10 dark:text-teal-200">
                数据积累中：今天的小时记录还没攒出来，记录后这里显示本日逐小时用量曲线。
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
      <div v-show="inPage('rate') && !isSectionHidden('rate')" :style="{ order: sectionOrderIndex('rate') }" class="border-t border-gray-100 first:border-t-0 dark:border-white/5">
        <button class="flex w-full items-center gap-2 px-4 py-3 text-left sm:gap-3 sm:px-5 sm:py-3.5" @click="toggleSection('rate')">
          <CardTitleIcon name="rate" />
          <span class="shrink-0 whitespace-nowrap text-[15px] font-semibold tracking-tight text-gray-800 dark:text-gray-100 sm:text-base">用量速率表</span>
          <span class="ml-auto min-w-0 break-words text-right text-[13px] font-medium tabular-nums text-teal-700 dark:text-teal-300 sm:text-sm">{{ sectionSummaries.rate }}</span>
          <svg class="h-4 w-4 shrink-0 text-gray-400 transition-transform duration-300 dark:text-gray-500" :class="{ 'rotate-180': openSections.rate }" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M19 9l-7 7-7-7" /></svg>
        </button>
        <div v-show="isDashboard || openSections.rate" class="px-4 pb-4 sm:px-5">
          <div class="mb-3 inline-flex max-w-full overflow-x-auto rounded-full bg-gray-100 p-0.5 dark:bg-gray-800">
            <button class="press-feedback shrink-0 rounded-full px-3 py-1 text-xs transition-colors" :class="rateTab === 'rates' ? 'bg-white font-medium text-gray-800 shadow-sm dark:bg-gray-700 dark:text-white' : 'text-gray-500 dark:text-gray-400'" @click="rateTab = 'rates'">用量速率</button>
            <button class="press-feedback shrink-0 rounded-full px-3 py-1 text-xs transition-colors" :class="rateTab === 'peak' ? 'bg-white font-medium text-gray-800 shadow-sm dark:bg-gray-700 dark:text-white' : 'text-gray-500 dark:text-gray-400'" @click="rateTab = 'peak'">高峰时段</button>
          </div>
          <div v-show="rateTab === 'rates'" class="tab-panel">
          <div class="overflow-hidden rounded-2xl ring-1 ring-gray-100 dark:ring-white/5">
            <div v-for="card in rateCards" :key="card.key" class="border-b border-gray-100 last:border-b-0 dark:border-white/5">
              <button class="flex w-full items-center gap-2 bg-gray-50/70 px-3.5 py-3 text-left transition-colors hover:bg-gray-50 dark:bg-white/5 dark:hover:bg-white/10" @click="toggleRateDrawer(card.key)">
                <span class="text-sm font-semibold text-gray-800 dark:text-gray-100">{{ card.label }}</span>
                <span class="text-[11px] text-gray-400">平均速率</span>
                <span v-if="card.rate" class="ml-auto whitespace-nowrap text-[15px] font-bold tabular-nums tracking-tight text-gray-900 dark:text-white">
                  {{ formatRateMB(card.rate.bytesPerHour) }}<span class="text-[11px] font-medium text-gray-400"> MB/小时</span>
                </span>
                <span v-else class="ml-auto text-sm font-medium text-gray-400">数据积累中</span>
                <svg class="h-4 w-4 shrink-0 text-gray-400 transition-transform duration-300" :class="{ 'rotate-180': openRateKey === card.key }" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M19 9l-7 7-7-7" /></svg>
              </button>
              <div v-show="openRateKey === card.key" class="px-3.5 py-3">
                <template v-if="card.rate">
                  <p class="text-[12px] tabular-nums text-gray-500 dark:text-gray-400">
                    这段时间共用 <span class="font-semibold text-gray-800 dark:text-gray-100">{{ formatBytes(card.rate.totalBytes) }}</span> · 已记录 {{ card.rate.recordedMinutes }} 分钟
                  </p>
                  <div v-if="rateRowsFor(card.key).length" class="mt-2">
                    <div class="grid grid-cols-[minmax(56px,1fr)_92px_76px] items-center gap-x-2 border-b border-gray-100 pb-1.5 text-[11px] text-gray-400 dark:border-white/5">
                      <span>逐订阅</span>
                      <span class="text-right">速率 MB/小时</span>
                      <span class="text-right">今日累计</span>
                    </div>
                    <div v-for="row in rateRowsFor(card.key)" :key="row.id" class="relative grid grid-cols-[minmax(56px,1fr)_92px_76px] items-center gap-x-2 border-b border-gray-50 py-1.5 last:border-b-0 dark:border-white/5">
                      <span class="absolute inset-y-1 left-0 rounded-md opacity-10" :style="{ width: row.rateWidth + '%', backgroundColor: getSubColor(row.id) || '#0f766e' }"></span>
                      <span class="relative flex min-w-0 items-center gap-1.5">
                        <span v-if="getSubColor(row.id)" class="h-2 w-2 shrink-0 rounded-full" :style="{ background: getSubColor(row.id) }"></span>
                        <span class="truncate text-[13px] font-medium text-gray-700 dark:text-gray-200">{{ row.name || '未命名' }}</span>
                      </span>
                      <span class="relative whitespace-nowrap text-right text-[12px] font-semibold tabular-nums text-gray-800 dark:text-gray-100">
                        {{ formatRateMB(row.rateValue) }}<span v-if="card.key === 'last1h' && row.trend === 'up'" class="text-amber-600 dark:text-amber-400" title="比近3小时平均更快">↑</span><span v-else-if="card.key === 'last1h' && row.trend === 'down'" class="text-emerald-600 dark:text-emerald-400" title="比近3小时平均更慢">↓</span>
                      </span>
                      <span class="relative whitespace-nowrap text-right text-[12px] tabular-nums text-gray-500 dark:text-gray-400">{{ formatBytes(row.todayBytes) }}</span>
                    </div>
                  </div>
                  <p v-else class="mt-2 text-[12px] text-gray-400">逐订阅明细还在积累，记录满 20 分钟后显示。</p>
                </template>
                <p v-else class="text-[12px] text-gray-400">这个时段的记录还没攒够，攒够后自动计算。</p>
              </div>
            </div>
            <div class="flex items-center gap-2 bg-teal-50/70 px-3.5 py-3 dark:bg-teal-500/10">
              <span class="text-sm font-semibold text-gray-800 dark:text-gray-100">今日峰值小时</span>
              <span v-if="todayPeak?.peakHour !== null && todayPeak?.peakHour !== undefined" class="ml-auto whitespace-nowrap text-[15px] font-bold tabular-nums tracking-tight text-teal-700 dark:text-teal-300">
                {{ todayPeak.peakHour }} 时<span class="text-[11px] font-medium text-gray-400"> · 用了 {{ formatBytes(todayPeak.peakBytes) }}</span>
              </span>
              <span v-else class="ml-auto text-sm font-medium text-gray-400">数据积累中</span>
            </div>
          </div>
          <p class="mt-3 text-[11px] leading-relaxed tabular-nums text-gray-400">
            按每 25 分钟快照逐订阅做差计算（重置与新订阅存量不计）<span v-if="usageRates?.lastRecordAt"> · 最近记录 {{ formatPeriodRecordTime(usageRates.lastRecordAt) }}</span>
          </p>
          </div>
          <div v-show="rateTab === 'peak'" class="tab-panel peak-profile">
            <template v-if="peakProfile?.sufficient">
              <p class="text-[13px] tabular-nums text-gray-500 dark:text-gray-400">
                近 {{ peakProfile.days }} 天平均每小时用量 · 最忙
                <span class="font-semibold text-teal-700 dark:text-teal-300">{{ peakProfile.peakHour }} 时</span>
                （平均 {{ formatBytes(peakProfile.peakAvgBytes) }}/小时）· 深夜 0–5 时占
                <span class="font-semibold text-indigo-500 dark:text-indigo-300">{{ peakProfile.nightShare.toFixed(1) }}%</span>
              </p>
              <div class="mt-3 flex h-28 items-end gap-[2px]" role="img" aria-label="24 小时平均用量分布">
                <button
                  v-for="slot in peakProfile.hours"
                  :key="slot.hour"
                  class="peak-col group flex min-w-0 flex-1 flex-col items-center justify-end self-stretch"
                  :title="`${slot.hour} 时`"
                  @click="selectedPeakHour = slot.hour"
                >
                  <span
                    class="w-full rounded-t transition-all duration-500"
                    :class="[slot.hour === peakProfile.peakHour
                      ? 'bg-teal-600 dark:bg-teal-400'
                      : slot.hour < 6
                        ? 'bg-indigo-300/80 dark:bg-indigo-400/60'
                        : 'bg-teal-300/80 dark:bg-teal-500/50',
                      slot.hour === peakShownHour ? 'ring-2 ring-teal-700/70 dark:ring-teal-200/80' : '']"
                    :style="{ height: peakBarHeight(slot) + '%' }"
                  ></span>
                </button>
              </div>
              <div class="peak-axis mt-1 flex gap-[2px] text-[9px] tabular-nums text-gray-400">
                <span
                  v-for="slot in peakProfile.hours"
                  :key="slot.hour"
                  class="min-w-0 flex-1 text-center"
                  :class="slot.hour === peakShownHour ? 'font-bold text-teal-700 dark:text-teal-300' : ''"
                >{{ slot.hour % 3 === 0 || slot.hour === peakShownHour ? slot.hour : '' }}</span>
              </div>
              <p v-if="peakDetail" class="mt-2.5 text-[12px] tabular-nums text-gray-500 dark:text-gray-400">
                <span class="font-semibold text-gray-800 dark:text-gray-100">{{ peakDetail.hour }} 时</span>
                <template v-if="peakDetail.avgBytes !== null">平均 {{ formatBytes(peakDetail.avgBytes) }}/小时 · 占全天 {{ peakDetail.share.toFixed(1) }}%</template>
                <template v-else>这个时段记录还不足</template>
                <span v-if="peakDetail.hour < 6" class="ml-1 rounded-full bg-indigo-50 px-1.5 py-0.5 text-[10px] font-medium text-indigo-500 dark:bg-indigo-500/10 dark:text-indigo-300">深夜</span>
              </p>
              <p class="mt-1.5 flex items-center gap-3 text-[11px] text-gray-400">
                <span class="flex items-center gap-1"><span class="h-2 w-2 rounded-sm bg-teal-600 dark:bg-teal-400"></span>最忙时段</span>
                <span class="flex items-center gap-1"><span class="h-2 w-2 rounded-sm bg-indigo-300/80 dark:bg-indigo-400/60"></span>深夜 0–5 时</span>
                <span>点柱子看该时段</span>
              </p>
            </template>
            <p v-else class="text-sm text-gray-400">
              高峰时段画像需要至少 3 天的小时记录，目前已记录 {{ peakProfile?.days || 0 }} 天，攒够后自动显示。
            </p>
          </div>
        </div>
      </div>
      <div v-show="inPage('ranking') && !isSectionHidden('ranking')" :style="{ order: sectionOrderIndex('ranking') }" class="border-t border-gray-100 first:border-t-0 dark:border-white/5">
        <button class="flex w-full items-center gap-2 px-4 py-3 text-left sm:gap-3 sm:px-5 sm:py-3.5" @click="toggleSection('ranking')">
          <CardTitleIcon name="ranking" />
          <span class="shrink-0 whitespace-nowrap text-[15px] font-semibold tracking-tight text-gray-800 dark:text-gray-100 sm:text-base">排行与环比</span>
          <span class="ml-auto min-w-0 break-words text-right text-[13px] font-medium tabular-nums text-teal-700 dark:text-teal-300 sm:text-sm">{{ sectionSummaries.ranking }}</span>
          <svg class="h-4 w-4 shrink-0 text-gray-400 transition-transform duration-300 dark:text-gray-500" :class="{ 'rotate-180': openSections.ranking }" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M19 9l-7 7-7-7" /></svg>
        </button>
        <div v-show="isDashboard || openSections.ranking" class="px-4 pb-4 sm:px-5">
            <div class="mb-3 inline-flex max-w-full overflow-x-auto rounded-full bg-gray-100 p-0.5 dark:bg-gray-800">
              <button class="press-feedback shrink-0 rounded-full px-3 py-1 text-xs transition-colors" :class="rankCompareTab === 'ranking' ? 'bg-white font-medium text-gray-800 shadow-sm dark:bg-gray-700 dark:text-white' : 'text-gray-500 dark:text-gray-400'" @click="rankCompareTab = 'ranking'">订阅流量排行</button>
              <button class="press-feedback shrink-0 rounded-full px-3 py-1 text-xs transition-colors" :class="rankCompareTab === 'compare' ? 'bg-white font-medium text-gray-800 shadow-sm dark:bg-gray-700 dark:text-white' : 'text-gray-500 dark:text-gray-400'" @click="rankCompareTab = 'compare'">用量环比</button>
            </div>
            <div v-show="rankCompareTab === 'ranking'" class="tab-panel">
          <template v-if="activeRanking">
            <div class="mb-3 inline-flex rounded-full bg-gray-100 p-0.5 dark:bg-gray-800">
              <button
                v-for="mode in [{ key: 'day', label: '日榜' }, { key: 'week', label: '周榜' }, { key: 'month', label: '月榜' }]"
                :key="mode.key"
                class="press-feedback rounded-full px-3.5 py-1 text-xs transition-colors"
                :class="rankMode === mode.key ? 'bg-white font-medium text-gray-800 shadow-sm dark:bg-gray-700 dark:text-white' : 'text-gray-500 dark:text-gray-400'"
                @click="rankMode = mode.key"
              >{{ mode.label }}</button>
            </div>
            <div v-if="rankMode === 'day'" class="flex items-center gap-1.5 overflow-x-auto pb-1 [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
              <button
                v-for="day in dailyRankings.slice(0, 7)"
                :key="day.date"
                class="press-feedback shrink-0 rounded-full px-3 py-1 text-xs tabular-nums transition-colors"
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
                class="rounded-2xl px-3 py-2"
                :class="row.rank === 1 ? 'bg-teal-50/80 dark:bg-teal-500/10' : ''"
              >
                <div class="flex items-baseline gap-2.5">
                  <span
                    class="flex h-5 w-5 shrink-0 translate-y-0.5 items-center justify-center rounded-full text-[11px] tabular-nums"
                    :class="row.rank === 1 ? 'bg-teal-600 font-semibold text-white' : 'bg-gray-100 text-gray-400 dark:bg-gray-800'"
                  >{{ row.rank }}</span>
                  <span class="flex min-w-0 flex-1 items-center gap-1.5 text-sm text-gray-700 dark:text-gray-200">
                    <span v-if="getSubColor(row.id)" class="h-2 w-2 shrink-0 rounded-full" :style="{ background: getSubColor(row.id) }"></span>
                    <span class="min-w-0 truncate" :title="row.name">{{ row.name }}</span>
                  </span>
                  <span class="shrink-0 tabular-nums text-gray-900 dark:text-white" :class="row.rank === 1 ? 'text-base font-medium' : 'text-sm'">{{ formatBytes(row.bytes) }}</span>
                  <span class="w-10 shrink-0 text-right text-xs tabular-nums text-gray-400">{{ row.share }}%</span>
                </div>
                <div class="ml-[30px] mt-2 h-2 overflow-hidden rounded-full bg-gray-100 dark:bg-gray-800">
                  <div class="chart-bar h-full rounded-full transition-all duration-500" :class="getSubColor(row.id) ? '' : row.rank === 1 ? 'bg-teal-500' : 'bg-emerald-400/70'" :style="{ width: row.width + '%', backgroundColor: getSubColor(row.id) || undefined }"></div>
                </div>
              </div>
            </div>
          </template>
          <p v-else class="text-sm leading-relaxed text-gray-400">排行数据记录中，攒够两天快照后这里会按天显示各订阅用了多少流量。</p>
            </div>
            <div v-show="rankCompareTab === 'compare'" class="tab-panel">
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
                      class="chart-bar h-full rounded-full transition-all duration-500"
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
                      class="chart-bar h-full rounded-full bg-gray-300 transition-all duration-500 dark:bg-gray-600"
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
      </div>
      <div v-show="inPage('forecast') && !isSectionHidden('forecast')" :style="{ order: sectionOrderIndex('forecast') }" class="border-t border-gray-100 first:border-t-0 dark:border-white/5">
        <button class="flex w-full items-center gap-2 px-4 py-3 text-left sm:gap-3 sm:px-5 sm:py-3.5" @click="toggleSection('forecast')">
          <CardTitleIcon name="forecast" />
          <span class="shrink-0 whitespace-nowrap text-[15px] font-semibold tracking-tight text-gray-800 dark:text-gray-100 sm:text-base">预测与日历</span>
          <span class="ml-auto min-w-0 break-words text-right text-[13px] font-medium tabular-nums text-teal-700 dark:text-teal-300 sm:text-sm">{{ sectionSummaries.forecast }}</span>
          <svg class="h-4 w-4 shrink-0 text-gray-400 transition-transform duration-300 dark:text-gray-500" :class="{ 'rotate-180': openSections.forecast }" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M19 9l-7 7-7-7" /></svg>
        </button>
        <div v-show="isDashboard || openSections.forecast" class="px-4 pb-4 sm:px-5">
            <div class="mb-3 inline-flex max-w-full overflow-x-auto rounded-full bg-gray-100 p-0.5 dark:bg-gray-800">
              <button class="press-feedback shrink-0 rounded-full px-3 py-1 text-xs transition-colors" :class="forecastHeatTab === 'forecast' ? 'bg-white font-medium text-gray-800 shadow-sm dark:bg-gray-700 dark:text-white' : 'text-gray-500 dark:text-gray-400'" @click="forecastHeatTab = 'forecast'">流量耗尽预测</button>
              <button class="press-feedback shrink-0 rounded-full px-3 py-1 text-xs transition-colors" :class="forecastHeatTab === 'heatmap' ? 'bg-white font-medium text-gray-800 shadow-sm dark:bg-gray-700 dark:text-white' : 'text-gray-500 dark:text-gray-400'" @click="forecastHeatTab = 'heatmap'">流量日历</button>
              <button class="press-feedback shrink-0 rounded-full px-3 py-1 text-xs transition-colors" :class="forecastHeatTab === 'month' ? 'bg-white font-medium text-gray-800 shadow-sm dark:bg-gray-700 dark:text-white' : 'text-gray-500 dark:text-gray-400'" @click="forecastHeatTab = 'month'">本月预测</button>
              <button class="press-feedback shrink-0 rounded-full px-3 py-1 text-xs transition-colors" :class="forecastHeatTab === 'holiday' ? 'bg-white font-medium text-gray-800 shadow-sm dark:bg-gray-700 dark:text-white' : 'text-gray-500 dark:text-gray-400'" @click="forecastHeatTab = 'holiday'">节假日对比</button>
            </div>
            <div v-show="forecastHeatTab === 'forecast'" class="tab-panel">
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
                ><span class="text-lg font-bold">{{ formatEstDays(row.estDays) }}</span></span>
                <span v-else class="shrink-0 text-sm text-gray-400">{{ row.note || '近期无用量' }}</span>
              </div>
              <div v-if="row.estDays !== null" class="mt-1.5 h-1.5 overflow-hidden rounded-full bg-gray-100 dark:bg-gray-800">
                <div
                  class="chart-bar h-full rounded-full transition-all duration-500"
                  :class="row.estDays <= 3 ? 'bg-red-500' : row.estDays <= 7 ? 'bg-amber-500' : row.estDays <= 30 ? 'bg-teal-500' : 'bg-emerald-500'"
                  :style="{ width: Math.min(100, Math.max(3, row.estDays / 1.8)) + '%' }"
                ></div>
              </div>
              <p class="mt-1.5 text-xs tabular-nums text-gray-400">
                <template v-if="row.estDays !== null">预计 {{ row.estDate }} 耗尽 · </template>剩余 {{ formatBytes(row.remaining) }}<template v-if="row.avgDaily > 0"> · 日均 {{ formatBytes(row.avgDaily) }}（近 {{ row.spanDays }} 天）</template><template v-else-if="row.note === '数据不足'"> · 攒够两天快照后预测</template><template v-else-if="row.note === '流量已重置'"> · 重新积累后预测</template>
              </p>
              <p v-if="row.earliestDate" class="mt-0.5 text-xs tabular-nums text-gray-400">
                按近 7 天用量波动：快的话 {{ row.earliestDate }} · 慢的话 {{ row.latestDate }}
              </p>
            </div>
          </div>
          <p v-else class="text-sm leading-relaxed text-gray-400">预测数据记录中，攒够两天快照后这里会按各订阅日均用量估算耗尽日期。</p>
            </div>
            <div v-show="forecastHeatTab === 'heatmap'" class="tab-panel">
          <div class="flex justify-center gap-1.5 overflow-x-auto pb-1">
            <div v-for="(week, wi) in heatmap.weeks" :key="wi" class="flex shrink-0 flex-col gap-1.5">
              <div
                v-for="cell in week"
                :key="cell.key"
                class="h-[18px] w-[18px] rounded-[5px]"
                :class="[
                  cell.future ? 'bg-transparent' :
                  cell.level === -1 ? 'bg-gray-100 dark:bg-gray-800/60' :
                  cell.level === 0 ? 'heat-0' :
                  cell.level === 1 ? 'heat-1' :
                  cell.level === 2 ? 'heat-2' :
                  cell.level === 3 ? 'heat-3' : 'heat-4',
                  cell.anomaly ? 'ring-2 ring-amber-500 ring-offset-1 dark:ring-offset-gray-900' : ''
                ]"
                :title="cell.bytes !== undefined ? `${cell.label}：${formatBytes(cell.bytes)}${cell.anomaly ? '（异常偏高）' : ''}` : `${cell.label}：无数据`"
              ></div>
            </div>
          </div>
          <div class="mt-3 flex items-center gap-1.5 text-[11px] text-gray-400">
            <span>少</span>
            <span class="heat-0 h-3 w-3 rounded-[3px]"></span>
            <span class="heat-1 h-3 w-3 rounded-[3px]"></span>
            <span class="heat-2 h-3 w-3 rounded-[3px]"></span>
            <span class="heat-3 h-3 w-3 rounded-[3px]"></span>
            <span class="heat-4 h-3 w-3 rounded-[3px]"></span>
            <span>多</span>
            <span class="ml-3 flex items-center gap-1.5"><span class="heat-2 h-3 w-3 rounded-[3px] ring-2 ring-amber-500"></span>异常偏高</span>
            <span class="ml-auto">近 30 天</span>
          </div>
            </div>
            <div v-show="forecastHeatTab === 'month'" class="tab-panel">
              <template v-if="monthForecast.rows.length">
                <div class="grid grid-cols-2 gap-3">
                  <div class="min-w-0 rounded-2xl bg-gray-50 px-3.5 py-3 dark:bg-white/5">
                    <p class="text-[11px] text-gray-400">本月已用</p>
                    <p class="mt-1 whitespace-nowrap text-xl font-bold tabular-nums tracking-tight text-gray-900 dark:text-white">{{ formatBytes(monthForecast.totalMonthBytes) }}</p>
                  </div>
                  <div class="min-w-0 rounded-2xl bg-teal-50/70 px-3.5 py-3 dark:bg-teal-500/10">
                    <p class="text-[11px] text-gray-400">预计月底</p>
                    <p v-if="monthForecast.totalForecastBytes !== null" class="mt-1 whitespace-nowrap text-xl font-bold tabular-nums tracking-tight text-teal-700 dark:text-teal-300">{{ formatBytes(monthForecast.totalForecastBytes) }}</p>
                    <p v-else class="mt-1 text-base font-medium text-gray-400">数据不足</p>
                  </div>
                </div>
                <p class="mt-2 text-[11px] leading-relaxed tabular-nums text-gray-400">
                  <template v-if="monthForecast.totalForecastBytes !== null">{{ monthForecast.monthLabel }} · 按近 {{ monthForecast.sampleDays }} 个完整日日均 {{ formatBytes(monthForecast.totalAvgDaily) }} 推算 · 本月还剩约 {{ monthForecast.remainingDays.toFixed(1) }} 天（含今天剩余时间）</template>
                  <template v-else>{{ monthForecast.monthLabel }} · 完整日样本不足 3 天，攒够后自动预测月底用量</template>
                  <span v-if="monthForecast.coverageNote"> · {{ monthForecast.coverageNote }}</span>
                </p>
                <div class="mt-3 space-y-1">
                  <div v-for="row in monthForecast.rows" :key="row.id" class="rounded-2xl px-3 py-2.5">
                    <div class="flex items-center gap-2">
                      <span class="h-2 w-2 shrink-0 rounded-full" :style="{ background: getSubColor(row.id) || '#94a3b8' }"></span>
                      <span class="min-w-0 flex-1 truncate text-sm font-semibold text-gray-700 dark:text-gray-200" :title="row.name">{{ row.name }}</span>
                      <span class="shrink-0 text-xs tabular-nums text-gray-400">{{ row.share }}%</span>
                    </div>
                    <div class="ml-4 mt-2 h-2 overflow-hidden rounded-full bg-gray-100 dark:bg-gray-800">
                      <div class="chart-bar h-full rounded-full transition-all duration-500" :style="{ width: monthBarWidth(row) + '%', backgroundColor: getSubColor(row.id) || '#14b8a6' }"></div>
                    </div>
                    <p class="ml-4 mt-1.5 flex flex-wrap gap-x-4 gap-y-0.5 text-[12px] tabular-nums text-gray-500 dark:text-gray-400">
                      <span>已用 <span class="font-semibold text-gray-800 dark:text-gray-100">{{ formatBytes(row.monthBytes) }}</span></span>
                      <span v-if="row.forecastBytes !== null">预计 <span class="font-semibold text-teal-700 dark:text-teal-300">{{ formatBytes(row.forecastBytes) }}</span></span>
                      <span v-else>预计数据不足</span>
                    </p>
                  </div>
                </div>
              </template>
              <p v-else class="text-sm leading-relaxed text-gray-400">本月用量记录中，攒够快照后这里会显示本月已用与预计月底用量。</p>
            </div>
            <div v-show="forecastHeatTab === 'holiday'" class="tab-panel holiday-compare">
              <div class="space-y-1">
                <div v-for="row in holidayCompare.rows" :key="row.key" class="rounded-2xl px-3 py-2.5">
                  <div class="flex items-baseline gap-2">
                    <span class="min-w-0 flex-1 truncate text-sm font-semibold text-gray-700 dark:text-gray-200">{{ row.label }}</span>
                    <span class="shrink-0 text-xs tabular-nums text-gray-400">{{ row.days }} 天</span>
                    <span v-if="row.avgBytes !== null" class="shrink-0 text-sm font-bold tabular-nums text-gray-800 dark:text-gray-100">{{ formatBytes(row.avgBytes) }}/天</span>
                    <span v-else class="shrink-0 text-sm text-gray-400">暂无数据</span>
                  </div>
                  <div class="mt-2 h-2 overflow-hidden rounded-full bg-gray-100 dark:bg-gray-800">
                    <div class="chart-bar h-full rounded-full transition-all duration-500" :class="row.key === 'holiday' ? 'bg-amber-500' : row.key === 'weekend' ? 'bg-sky-500' : 'bg-teal-500'" :style="{ width: row.width + '%' }"></div>
                  </div>
                  <p class="mt-1.5 text-[12px] tabular-nums text-gray-400">
                    <template v-if="!row.sufficient">样本不足（不足 2 天），不下结论</template>
                    <template v-else-if="row.key === 'workday'">对比基准</template>
                    <template v-else-if="row.ratio !== null">约为工作日的 {{ row.ratio.toFixed(2) }} 倍</template>
                    <template v-else>工作日样本不足，暂不算倍数</template>
                  </p>
                </div>
              </div>
              <p class="mt-2 text-[11px] leading-relaxed text-gray-400">按完整日统计（不含今天），法定节假日含连休日期、调休上班日算工作日；节假日表覆盖 {{ holidayCompare.coverageYears.join('、') }} 年（国务院办公厅通知）</p>
            </div>
        </div>
      </div>
    </div>

  </section>
</template>

<style scoped>
/* 仪表盘模式：折叠项变小部件卡片网格 */
.dashboard-grid {
  display: grid;
  gap: 0.75rem;
  align-items: start;
  /* 手机端单列必须限定为 minmax(0,1fr)，否则隐式列按内容最大宽度
     撑开，时段等宽内容会把整卡撑出屏幕右侧被裁 */
  grid-template-columns: minmax(0, 1fr);
}
.dashboard-grid > div {
  min-width: 0;
}
@media (min-width: 768px) {
  .dashboard-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 1rem;
    /* 瀑布流：8px 小行高 + JS 按实际高度给每张卡分配行跨度 */
    grid-auto-rows: 8px;
    grid-auto-flow: dense;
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
