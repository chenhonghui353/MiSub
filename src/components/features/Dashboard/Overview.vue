<script setup>
import { computed, onUnmounted, ref } from 'vue';

const props = defineProps({
  subscriptions: { type: Array, default: () => [] },
  manualNodeCount: { type: Number, default: 0 },
  profileCount: { type: Number, default: 0 },
  history: { type: Array, default: () => [] },
  lastUpdated: { type: Number, default: null },
  isRefreshing: { type: Boolean, default: false },
  regionDistribution: { type: Object, default: null },
});

const emit = defineEmits(['requestRefresh']);

const REASONABLE_LIMIT = 10 * 1024 ** 5; // 10 PB，超过视为无限流量不计入

const formatBytes = (bytes) => {
  if (!bytes || bytes <= 0) return '0 B';
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB'];
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const value = bytes / 1024 ** i;
  return `${parseFloat(value.toFixed(value >= 100 ? 0 : value >= 10 ? 1 : 2))} ${units[i]}`;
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

// 流量趋势：每日用量 = 相邻两天总已用之差（重置/换套餐的负差忽略）
const trend = computed(() => {
  const points = [...props.history].sort((a, b) => a.date.localeCompare(b.date));
  const daily = [];
  for (let i = 1; i < points.length; i++) {
    const diff = points[i].totalUsed - points[i - 1].totalUsed;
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
  return {
    bars: recent.map((d) => ({
      ...d,
      label: d.date.slice(5).replace('-', '/'),
      height: Math.max(4, (d.bytes / max) * 100),
      anomaly: anomalyDates.value.has(d.date),
    })),
    avgDaily,
    estDays,
    recordedDays: points.length,
  };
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
    const diff = points[i].totalUsed - points[i - 1].totalUsed;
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

// 流量日历热力图：近 13 周，一格一天
const heatmap = computed(() => {
  const byDate = new Map(dailySeries.value.map((d) => [d.date, d.bytes]));
  const max = Math.max(...dailySeries.value.map((d) => d.bytes), 1);
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  // 从 12 周前的周一开始，共 13 列
  const start = new Date(today);
  start.setDate(start.getDate() - ((start.getDay() + 6) % 7) - 12 * 7);
  const weeks = [];
  for (let w = 0; w < 13; w++) {
    const week = [];
    for (let d = 0; d < 7; d++) {
      const date = new Date(start);
      date.setDate(start.getDate() + w * 7 + d);
      const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
      const bytes = byDate.get(key);
      const future = date > today;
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
const forecasts = computed(() => {
  const points = [...props.history].filter((h) => h.subs).sort((a, b) => a.date.localeCompare(b.date));
  if (points.length < 2) return [];
  const last = points[points.length - 1];
  const cutoff = new Date(last.date).getTime() - 7 * 86400000;
  const first = points.find((h) => new Date(h.date).getTime() >= cutoff) || points[0];
  const spanDays = Math.max(1, Math.round((new Date(last.date) - new Date(first.date)) / 86400000));
  if (first.date === last.date) return [];
  const rows = [];
  for (const sub of enabledSubs.value) {
    const cur = last.subs?.[sub.id];
    const prev = first.subs?.[sub.id];
    const info = sub.userInfo;
    if (!cur || !prev || !info?.total) continue;
    const usedDiff = cur.used - prev.used;
    const remaining = Math.max(0, info.total - ((info.upload || 0) + (info.download || 0)));
    const avgDaily = usedDiff > 0 ? usedDiff / spanDays : 0;
    const estDays = avgDaily > 0 ? Math.floor(remaining / avgDaily) : null;
    const estDate = estDays !== null
      ? new Date(Date.now() + estDays * 86400000).toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' })
      : null;
    rows.push({ id: sub.id, name: sub.name || '未命名订阅', remaining, avgDaily, estDays, estDate });
  }
  return rows.sort((a, b) => (a.estDays ?? Infinity) - (b.estDays ?? Infinity));
});

const regionRows = computed(() => {
  const data = props.regionDistribution;
  if (!data?.regions?.length) return [];
  const max = Math.max(...data.regions.map((r) => r.count), 1);
  return data.regions.map((r) => ({
    ...r,
    width: Math.max(3, (r.count / max) * 100),
    percent: data.totalNodes ? Math.round((r.count / data.totalNodes) * 100) : 0,
  }));
});

// 二级内容折叠状态（记住展开了哪几项）
const openSections = ref(JSON.parse(localStorage.getItem('overviewOpenSections') || '{}'));
const toggleSection = (key) => {
  openSections.value = { ...openSections.value, [key]: !openSections.value[key] };
  localStorage.setItem('overviewOpenSections', JSON.stringify(openSections.value));
};

// 概览布局自定义：折叠项排序/隐藏 + 流量大数字优先看已用还是剩余（存 localStorage）
const SECTION_DEFS = [
  { key: 'usage', label: '各订阅流量使用率' },
  { key: 'nodes', label: '节点分布（按订阅）' },
  { key: 'trend', label: '每日流量用量' },
  { key: 'ranking', label: '订阅流量排行' },
  { key: 'heatmap', label: '流量日历' },
  { key: 'forecast', label: '流量耗尽预测' },
  { key: 'region', label: '节点地区分布' },
];
const DEFAULT_LAYOUT = { order: SECTION_DEFS.map((d) => d.key), hidden: [], trafficFirst: 'used' };
const loadLayout = () => {
  try {
    const saved = JSON.parse(localStorage.getItem('overviewLayoutV1') || 'null');
    if (!saved) return { ...DEFAULT_LAYOUT };
    const known = new Set(SECTION_DEFS.map((d) => d.key));
    const order = (Array.isArray(saved.order) ? saved.order : []).filter((k) => known.has(k));
    for (const d of SECTION_DEFS) if (!order.includes(d.key)) order.push(d.key);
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
  nodes: donut.value.total ? `${donut.value.total} 个节点` : '',
  trend: trend.value.avgDaily > 0
    ? `日均 ${formatBytes(trend.value.avgDaily)}${trend.value.estDays !== null ? ` · 剩余约 ${trend.value.estDays} 天` : ''}`
    : `已记录 ${trend.value.recordedDays} 天`,
  ranking: dailyRankings.value.length
    ? `${dailyRankings.value[0].rows[0].name} ${formatBytes(dailyRankings.value[0].rows[0].bytes)}`
    : '数据记录中',
  heatmap: heatmap.value.weekTotal > 0 ? `近7天 ${formatBytes(heatmap.value.weekTotal)}` : '数据记录中',
  forecast: forecasts.value.length && forecasts.value[0].estDays !== null
    ? `${forecasts.value[0].name} 约 ${forecasts.value[0].estDays} 天后耗尽`
    : '数据记录中',
  region: regionRows.value.length
    ? `${regionRows.value[0].name}最多 · 共 ${props.regionDistribution.totalNodes} 个`
    : (props.regionDistribution ? '暂无数据' : '统计中…'),
}));

const barColor = (percent) =>
  percent >= 95 ? 'bg-red-500' : percent >= 80 ? 'bg-amber-500' : 'bg-emerald-500';


// 常显大字模式：全屏大数字 + 每 5 分钟自动刷新 + 防息屏（Wake Lock）
const displayMode = ref(false);
const clockText = ref('');
const dateText = ref('');
const wakeLockActive = ref(false);
const wakeLockSupported = typeof navigator !== 'undefined' && 'wakeLock' in navigator;
let wakeLockSentinel = null;
let clockTimer = null;
let refreshTimer = null;

const todayUsage = computed(() => {
  const today = new Date();
  const todayKey = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
  const prev = [...props.history]
    .filter((h) => h.date < todayKey)
    .sort((a, b) => a.date.localeCompare(b.date))
    .pop();
  if (!prev || !totalTraffic.value.hasData) return null;
  const diff = totalTraffic.value.used - prev.totalUsed;
  return diff >= 0 ? diff : null;
});

// 防烧屏：内容每分钟微移几像素
const pixelShift = computed(() => {
  const m = new Date().getMinutes();
  return { transform: `translate(${(m % 5) - 2}px, ${(Math.floor(m / 5) % 5) - 2}px)` };
});

const updateClock = () => {
  const now = new Date();
  clockText.value = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  dateText.value = `${now.getMonth() + 1}月${now.getDate()}日 星期${'日一二三四五六'[now.getDay()]}`;
};

const requestWakeLock = async () => {
  if (!wakeLockSupported) return;
  try {
    wakeLockSentinel = await navigator.wakeLock.request('screen');
    wakeLockActive.value = true;
    wakeLockSentinel.addEventListener('release', () => { wakeLockActive.value = false; });
  } catch {
    wakeLockActive.value = false;
  }
};

const onVisibilityChange = () => {
  if (displayMode.value && document.visibilityState === 'visible' && !wakeLockActive.value) {
    requestWakeLock();
  }
};
const onDisplayKeydown = (e) => {
  if (e.key === 'Escape' && displayMode.value) exitDisplayMode();
};

const enterDisplayMode = () => {
  displayMode.value = true;
  updateClock();
  emit('requestRefresh');
  requestWakeLock();
  clockTimer = setInterval(updateClock, 1000);
  refreshTimer = setInterval(() => emit('requestRefresh'), 5 * 60 * 1000);
  document.addEventListener('visibilitychange', onVisibilityChange);
  document.addEventListener('keydown', onDisplayKeydown);
};

const exitDisplayMode = () => {
  displayMode.value = false;
  if (clockTimer) clearInterval(clockTimer);
  if (refreshTimer) clearInterval(refreshTimer);
  clockTimer = null;
  refreshTimer = null;
  document.removeEventListener('visibilitychange', onVisibilityChange);
  document.removeEventListener('keydown', onDisplayKeydown);
  if (wakeLockSentinel) {
    wakeLockSentinel.release().catch(() => {});
    wakeLockSentinel = null;
  }
  wakeLockActive.value = false;
};

onUnmounted(() => {
  if (displayMode.value) exitDisplayMode();
});

// 节点分布（环形图）
const DONUT_COLORS = ['#0d9488', '#0ea5e9', '#10b981', '#06b6d4', '#84cc16', '#3b82f6', '#94a3b8'];
const donut = computed(() => {
  const items = props.subscriptions
    .filter((s) => (s.nodeCount || 0) > 0)
    .map((s) => ({ name: s.name || '未命名订阅', count: s.nodeCount }))
    .sort((a, b) => b.count - a.count);
  if (props.manualNodeCount > 0) items.push({ name: '手动节点', count: props.manualNodeCount });
  const total = items.reduce((a, x) => a + x.count, 0);
  const C = 2 * Math.PI * 42;
  let offset = 0;
  const segments = items.map((item, i) => {
    const fraction = total > 0 ? item.count / total : 0;
    const seg = {
      ...item,
      color: DONUT_COLORS[i % DONUT_COLORS.length],
      dash: `${Math.max(0, fraction * C - 2)} ${C}`,
      offset: -offset * C,
      percent: total > 0 ? (item.count / total) * 100 : 0,
    };
    offset += fraction;
    return seg;
  });
  return { segments, total };
});
</script>

<template>
  <section class="mb-8 space-y-4">
    <!-- 状态一句话 + 更新时间 -->
    <div class="flex items-center justify-between gap-3 px-1">
      <p class="flex items-center gap-2 text-sm" :class="statusLine.ok ? 'text-gray-500 dark:text-gray-400' : 'text-amber-600 dark:text-amber-400'">
        <span class="h-2 w-2 shrink-0 rounded-full" :class="statusLine.ok ? 'bg-emerald-500' : 'bg-amber-500'"></span>
        {{ statusLine.text }}
      </p>
      <p v-if="updatedText" class="shrink-0 text-xs tabular-nums text-gray-400">{{ updatedText }}</p>
    </div>

    <!-- 总流量：大数字 + 细进度条，一眼看清 -->
    <div class="rounded-3xl bg-white/80 dark:bg-gray-900/70 ring-1 ring-black/5 dark:ring-white/5 px-5 py-5 sm:px-6">
      <div class="flex items-baseline justify-between">
        <p class="text-sm text-gray-500 dark:text-gray-400">{{ remainingFirst ? '剩余总流量' : '总流量' }}</p>
        <p v-if="totalTraffic.hasData" class="text-sm tabular-nums text-gray-500 dark:text-gray-400">
          {{ (remainingFirst ? 100 - totalTraffic.percent : totalTraffic.percent).toFixed(1) }}%
        </p>
      </div>
      <template v-if="totalTraffic.hasData">
        <p class="mt-2 tabular-nums text-gray-900 dark:text-white">
          <span class="text-4xl font-light tracking-tight">{{ formatBytes(remainingFirst ? totalTraffic.remaining : totalTraffic.used) }}</span>
          <span class="ml-1 text-base text-gray-400">/ {{ formatBytes(totalTraffic.total) }}</span>
        </p>
        <div class="mt-4 h-1.5 overflow-hidden rounded-full bg-emerald-100 dark:bg-emerald-500/15">
          <div
            class="h-full rounded-full transition-all duration-500"
            :class="barColor(totalTraffic.percent)"
            :style="{ width: Math.max(totalTraffic.percent, 1) + '%' }"
          ></div>
        </div>
        <p class="mt-3 text-sm tabular-nums text-gray-400">
          {{ remainingFirst ? `已用流量：${formatBytes(totalTraffic.used)}` : `剩余流量：${formatBytes(totalTraffic.remaining)}` }}
        </p>
      </template>
      <p v-else class="mt-2 text-sm text-gray-400">
        暂无流量数据，刷新订阅后这里会显示总用量与剩余。
      </p>
    </div>

    <!-- 关键数字 -->
    <div class="grid grid-cols-2 gap-4 lg:grid-cols-4">
      <div
        v-for="stat in stats"
        :key="stat.label"
        class="rounded-3xl bg-white/80 dark:bg-gray-900/70 ring-1 ring-black/5 dark:ring-white/5 px-5 py-4"
      >
        <p class="text-sm text-gray-500 dark:text-gray-400">{{ stat.label }}</p>
        <p
          class="mt-1 text-3xl font-light tabular-nums tracking-tight"
          :class="stat.warn ? 'text-amber-600 dark:text-amber-400' : 'text-gray-900 dark:text-white'"
        >
          {{ stat.value }}
        </p>
        <p class="mt-1 truncate text-xs text-gray-400">{{ stat.sub }}</p>
      </div>
    </div>

    <!-- 布局自定义入口 -->
    <div class="flex justify-end gap-2 px-1">
      <button
        @click="enterDisplayMode"
        class="flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs text-gray-500 ring-1 ring-black/5 transition-colors hover:text-teal-600 dark:text-gray-400 dark:ring-white/10 dark:hover:text-teal-400"
      >
        <svg xmlns="http://www.w3.org/2000/svg" class="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M9.75 17L9 20l-1 1h8l-1-1-.75-3M3 13h18M5 17h14a2 2 0 002-2V5a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z" /></svg>
        常显模式
      </button>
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
    <div v-show="visibleSectionCount > 0" class="flex flex-col overflow-hidden rounded-3xl bg-white/80 ring-1 ring-black/5 dark:bg-gray-900/70 dark:ring-white/5">
      <div v-show="!isSectionHidden('usage')" :style="{ order: sectionOrderIndex('usage') }" class="border-t border-gray-100 first:border-t-0 dark:border-white/5">
        <button class="flex w-full items-center gap-3 px-5 py-4 text-left sm:px-6" @click="toggleSection('usage')">
          <span class="text-sm font-medium text-gray-700 dark:text-gray-200">各订阅流量使用率</span>
          <span class="ml-auto truncate text-xs tabular-nums text-gray-400">{{ sectionSummaries.usage }}</span>
          <svg class="h-4 w-4 shrink-0 text-gray-300 transition-transform duration-300 dark:text-gray-600" :class="{ 'rotate-180': openSections.usage }" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M19 9l-7 7-7-7" /></svg>
        </button>
        <div v-show="openSections.usage" class="px-5 pb-5 sm:px-6">
        <div v-if="usageBars.length" class="mt-4 space-y-4">
          <div v-for="{ sub, traffic } in usageBars" :key="sub.id">
            <div class="flex items-baseline justify-between gap-3 text-sm">
              <span class="truncate text-gray-700 dark:text-gray-200">{{ sub.name || '未命名订阅' }}</span>
              <span class="shrink-0 tabular-nums text-gray-400">
                {{ remainingFirst ? `剩余 ${formatBytes(traffic.remaining)}` : formatBytes(traffic.used) }} / {{ formatBytes(traffic.total) }}
                <span class="ml-1 text-gray-500 dark:text-gray-300">{{ (remainingFirst ? 100 - traffic.percent : traffic.percent).toFixed(1) }}%</span>
              </span>
            </div>
            <div class="mt-1.5 h-1.5 overflow-hidden rounded-full bg-emerald-100 dark:bg-emerald-500/15">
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
      <div v-show="!isSectionHidden('nodes')" :style="{ order: sectionOrderIndex('nodes') }" class="border-t border-gray-100 first:border-t-0 dark:border-white/5">
        <button class="flex w-full items-center gap-3 px-5 py-4 text-left sm:px-6" @click="toggleSection('nodes')">
          <span class="text-sm font-medium text-gray-700 dark:text-gray-200">节点分布（按订阅）</span>
          <span class="ml-auto truncate text-xs tabular-nums text-gray-400">{{ sectionSummaries.nodes }}</span>
          <svg class="h-4 w-4 shrink-0 text-gray-300 transition-transform duration-300 dark:text-gray-600" :class="{ 'rotate-180': openSections.nodes }" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M19 9l-7 7-7-7" /></svg>
        </button>
        <div v-show="openSections.nodes" class="px-5 pb-5 sm:px-6">
        <div v-if="donut.total > 0" class="mt-4 flex items-center gap-5">
          <div class="relative shrink-0">
            <svg width="112" height="112" viewBox="0 0 112 112" class="-rotate-90">
              <circle cx="56" cy="56" r="42" fill="none" stroke-width="14" class="stroke-gray-100 dark:stroke-gray-800" />
              <circle
                v-for="seg in donut.segments"
                :key="seg.name"
                cx="56" cy="56" r="42" fill="none" stroke-width="14"
                :stroke="seg.color"
                :stroke-dasharray="seg.dash"
                :stroke-dashoffset="seg.offset"
              />
            </svg>
            <div class="absolute inset-0 flex flex-col items-center justify-center">
              <span class="text-2xl font-light tabular-nums text-gray-900 dark:text-white">{{ donut.total }}</span>
              <span class="text-[11px] text-gray-400">节点</span>
            </div>
          </div>
          <ul class="min-w-0 flex-1 space-y-1.5 text-sm">
            <li v-for="seg in donut.segments.slice(0, 6)" :key="seg.name" class="flex items-center gap-2">
              <span class="h-2 w-2 shrink-0 rounded-full" :style="{ background: seg.color }"></span>
              <span class="truncate text-gray-600 dark:text-gray-300">{{ seg.name }}</span>
              <span class="ml-auto shrink-0 tabular-nums text-gray-400">{{ seg.count }} · {{ seg.percent.toFixed(0) }}%</span>
            </li>
            <li v-if="donut.segments.length > 6" class="text-xs text-gray-400">
              还有 {{ donut.segments.length - 6 }} 个…
            </li>
          </ul>
        </div>
        <p v-else class="mt-4 text-sm text-gray-400">暂无节点数据</p>

        </div>
      </div>
      <div v-show="!isSectionHidden('trend')" :style="{ order: sectionOrderIndex('trend') }" class="border-t border-gray-100 first:border-t-0 dark:border-white/5">
        <button class="flex w-full items-center gap-3 px-5 py-4 text-left sm:px-6" @click="toggleSection('trend')">
          <span class="text-sm font-medium text-gray-700 dark:text-gray-200">每日流量用量</span>
          <span class="ml-auto truncate text-xs tabular-nums text-gray-400">{{ sectionSummaries.trend }}</span>
          <svg class="h-4 w-4 shrink-0 text-gray-300 transition-transform duration-300 dark:text-gray-600" :class="{ 'rotate-180': openSections.trend }" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M19 9l-7 7-7-7" /></svg>
        </button>
        <div v-show="openSections.trend" class="px-5 pb-5 sm:px-6">
        <div v-if="trend.bars.length" class="mt-5 flex h-28 gap-1.5">
          <div v-for="bar in trend.bars" :key="bar.date" class="group flex h-full min-w-0 flex-1 flex-col items-center gap-1.5">
            <span class="text-[10px] tabular-nums text-gray-400">{{ formatBytes(bar.bytes) }}</span>
            <div class="flex w-full flex-1 items-end">
              <div class="w-full rounded-t-md transition-all duration-500" :class="bar.anomaly ? 'bg-amber-500' : 'bg-emerald-400/80 dark:bg-emerald-500/60'" :style="{ height: bar.height + '%' }" :title="`${bar.date}：${formatBytes(bar.bytes)}${bar.anomaly ? '（异常偏高）' : ''}`"></div>
            </div>
            <span class="text-[10px] tabular-nums text-gray-400">{{ bar.label }}</span>
          </div>
        </div>
        <p v-if="!trend.bars.length" class="mt-4 text-sm leading-relaxed text-gray-400">
          趋势数据记录中（已记录 {{ trend.recordedDays }} 天）。每天自动记一条，明天起这里会显示每日用量柱状图和剩余可用天数估算。
        </p>
        </div>
      </div>
      <div v-show="!isSectionHidden('ranking')" :style="{ order: sectionOrderIndex('ranking') }" class="border-t border-gray-100 first:border-t-0 dark:border-white/5">
        <button class="flex w-full items-center gap-3 px-5 py-4 text-left sm:px-6" @click="toggleSection('ranking')">
          <span class="text-sm font-medium text-gray-700 dark:text-gray-200">订阅流量排行</span>
          <span class="ml-auto truncate text-xs tabular-nums text-gray-400">{{ sectionSummaries.ranking }}</span>
          <svg class="h-4 w-4 shrink-0 text-gray-300 transition-transform duration-300 dark:text-gray-600" :class="{ 'rotate-180': openSections.ranking }" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M19 9l-7 7-7-7" /></svg>
        </button>
        <div v-show="openSections.ranking" class="px-5 pb-5 sm:px-6">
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
                <div class="ml-[30px] mt-2 h-1.5 overflow-hidden rounded-full bg-gray-100 dark:bg-gray-800">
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
          <span class="text-sm font-medium text-gray-700 dark:text-gray-200">流量日历</span>
          <span class="ml-auto truncate text-xs tabular-nums text-gray-400">{{ sectionSummaries.heatmap }}</span>
          <svg class="h-4 w-4 shrink-0 text-gray-300 transition-transform duration-300 dark:text-gray-600" :class="{ 'rotate-180': openSections.heatmap }" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M19 9l-7 7-7-7" /></svg>
        </button>
        <div v-show="openSections.heatmap" class="px-5 pb-5 sm:px-6">
          <div class="flex gap-1 overflow-x-auto pb-1">
            <div v-for="(week, wi) in heatmap.weeks" :key="wi" class="flex shrink-0 flex-col gap-1">
              <div
                v-for="cell in week"
                :key="cell.key"
                class="h-3.5 w-3.5 rounded-[4px]"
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
            <span class="ml-auto">近 13 周</span>
          </div>
        </div>
      </div>
      <div v-show="!isSectionHidden('forecast')" :style="{ order: sectionOrderIndex('forecast') }" class="border-t border-gray-100 first:border-t-0 dark:border-white/5">
        <button class="flex w-full items-center gap-3 px-5 py-4 text-left sm:px-6" @click="toggleSection('forecast')">
          <span class="text-sm font-medium text-gray-700 dark:text-gray-200">流量耗尽预测</span>
          <span class="ml-auto truncate text-xs tabular-nums text-gray-400">{{ sectionSummaries.forecast }}</span>
          <svg class="h-4 w-4 shrink-0 text-gray-300 transition-transform duration-300 dark:text-gray-600" :class="{ 'rotate-180': openSections.forecast }" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M19 9l-7 7-7-7" /></svg>
        </button>
        <div v-show="openSections.forecast" class="px-5 pb-5 sm:px-6">
          <div v-if="forecasts.length" class="space-y-1">
            <div
              v-for="row in forecasts"
              :key="row.id"
              class="flex items-baseline gap-3 rounded-2xl px-3 py-2.5"
              :class="row.estDays !== null && row.estDays <= 7 ? 'bg-amber-50/80 dark:bg-amber-500/10' : ''"
            >
              <span class="min-w-0 flex-1 truncate text-sm text-gray-700 dark:text-gray-200" :title="row.name">{{ row.name }}</span>
              <span class="hidden shrink-0 text-xs tabular-nums text-gray-400 sm:block">剩余 {{ formatBytes(row.remaining) }} · 日均 {{ formatBytes(row.avgDaily) }}</span>
              <span
                class="shrink-0 text-sm tabular-nums"
                :class="row.estDays === null ? 'text-gray-400' : row.estDays <= 3 ? 'font-medium text-red-500' : row.estDays <= 7 ? 'font-medium text-amber-600 dark:text-amber-400' : 'text-gray-700 dark:text-gray-200'"
              >{{ row.estDays === null ? '近期无用量' : `约 ${row.estDays} 天后耗尽 · ${row.estDate}` }}</span>
            </div>
          </div>
          <p v-else class="text-sm leading-relaxed text-gray-400">预测数据记录中，攒够两天快照后这里会按各订阅日均用量估算耗尽日期。</p>
        </div>
      </div>
      <div v-show="!isSectionHidden('region')" :style="{ order: sectionOrderIndex('region') }" class="border-t border-gray-100 first:border-t-0 dark:border-white/5">
        <button class="flex w-full items-center gap-3 px-5 py-4 text-left sm:px-6" @click="toggleSection('region')">
          <span class="text-sm font-medium text-gray-700 dark:text-gray-200">节点地区分布</span>
          <span class="ml-auto truncate text-xs tabular-nums text-gray-400">{{ sectionSummaries.region }}</span>
          <svg class="h-4 w-4 shrink-0 text-gray-300 transition-transform duration-300 dark:text-gray-600" :class="{ 'rotate-180': openSections.region }" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M19 9l-7 7-7-7" /></svg>
        </button>
        <div v-show="openSections.region" class="px-5 pb-5 sm:px-6">
        <div v-if="regionRows.length" class="mt-4 grid grid-cols-1 gap-x-8 gap-y-3 sm:grid-cols-2">
                <div v-for="row in regionRows" :key="row.name" class="flex items-center gap-3 text-sm">
                  <span class="w-16 shrink-0 text-gray-600 dark:text-gray-300">{{ row.name }}</span>
                  <div class="h-1.5 flex-1 overflow-hidden rounded-full bg-gray-100 dark:bg-gray-800">
                    <div class="h-full rounded-full transition-all duration-500" :class="row.name === '其他' ? 'bg-gray-300 dark:bg-gray-600' : 'bg-emerald-500'" :style="{ width: row.width + '%' }"></div>
                  </div>
                  <span class="w-16 shrink-0 text-right tabular-nums text-gray-500 dark:text-gray-400">{{ row.count }} · {{ row.percent }}%</span>
                </div>
              </div>
              <p v-else class="mt-4 text-sm text-gray-400">{{ regionDistribution ? '暂无节点数据' : '正在统计各订阅节点地区…' }}</p>

        </div>
      </div>
    </div>

    <!-- 常显大字模式 -->
    <div
      v-if="displayMode"
      class="fixed inset-0 z-50 flex flex-col overflow-hidden bg-[#f7fbfb] px-6 py-6 dark:bg-gray-950 sm:px-10"
    >
      <div class="pointer-events-none absolute -left-32 -top-32 h-96 w-96 rounded-full opacity-60 blur-3xl" style="background: var(--glow-1, rgba(45,212,191,0.35))"></div>
      <div class="pointer-events-none absolute -bottom-32 -right-32 h-96 w-96 rounded-full opacity-60 blur-3xl" style="background: var(--glow-2, rgba(56,189,248,0.35))"></div>

      <div class="relative flex items-start justify-between" :style="pixelShift">
        <div>
          <p class="text-4xl font-light tabular-nums tracking-tight text-gray-900 dark:text-white sm:text-5xl">{{ clockText }}</p>
          <p class="mt-1 text-sm text-gray-400">{{ dateText }}</p>
        </div>
        <button
          @click="exitDisplayMode"
          class="rounded-full px-4 py-2 text-sm text-gray-500 ring-1 ring-black/10 transition-colors hover:text-teal-600 dark:text-gray-400 dark:ring-white/15 dark:hover:text-teal-400"
        >退出常显</button>
      </div>

      <div class="relative flex flex-1 flex-col items-center justify-center text-center" :style="pixelShift">
        <p class="text-base text-gray-500 dark:text-gray-400">剩余总流量</p>
        <p v-if="totalTraffic.hasData" class="mt-2 tabular-nums leading-none text-gray-900 dark:text-white">
          <span class="text-[clamp(3.5rem,14vw,8rem)] font-light tracking-tight">{{ formatBytes(totalTraffic.remaining) }}</span>
        </p>
        <p v-else class="mt-2 text-4xl font-light text-gray-300 dark:text-gray-600">暂无数据</p>
        <p v-if="totalTraffic.hasData" class="mt-3 text-base tabular-nums text-gray-400">
          共 {{ formatBytes(totalTraffic.total) }} · 已用 {{ totalTraffic.percent.toFixed(1) }}%
        </p>
        <div v-if="totalTraffic.hasData" class="mt-6 h-2.5 w-full max-w-xl overflow-hidden rounded-full bg-emerald-100 dark:bg-emerald-500/15">
          <div
            class="h-full rounded-full transition-all duration-700"
            :class="barColor(totalTraffic.percent)"
            :style="{ width: Math.max(totalTraffic.percent, 1) + '%' }"
          ></div>
        </div>

        <div class="mt-10 grid w-full max-w-xl grid-cols-3 gap-4">
          <div>
            <p class="text-xs text-gray-400">今日用量（估算）</p>
            <p class="mt-1 text-2xl font-light tabular-nums text-gray-900 dark:text-white sm:text-3xl">{{ todayUsage !== null ? formatBytes(todayUsage) : '记录中' }}</p>
          </div>
          <div>
            <p class="text-xs text-gray-400">近7天日均</p>
            <p class="mt-1 text-2xl font-light tabular-nums text-gray-900 dark:text-white sm:text-3xl">{{ trend.avgDaily > 0 ? formatBytes(trend.avgDaily) : '记录中' }}</p>
          </div>
          <div>
            <p class="text-xs text-gray-400">最近到期</p>
            <p class="mt-1 text-2xl font-light tabular-nums sm:text-3xl" :class="nearestExpiry && nearestExpiry.days <= 7 ? 'text-amber-600 dark:text-amber-400' : 'text-gray-900 dark:text-white'">
              {{ nearestExpiry ? (nearestExpiry.days < 0 ? '已过期' : `${nearestExpiry.days} 天`) : '—' }}
            </p>
          </div>
        </div>
      </div>

      <div class="relative" :style="pixelShift">
        <p class="flex items-center justify-center gap-2 text-center text-base" :class="statusLine.ok ? 'text-gray-500 dark:text-gray-400' : 'text-amber-600 dark:text-amber-400'">
          <span class="h-2.5 w-2.5 shrink-0 rounded-full" :class="statusLine.ok ? 'bg-emerald-500' : 'bg-amber-500'"></span>
          {{ statusLine.text }}
        </p>
        <p class="mt-2 text-center text-xs tabular-nums text-gray-400">
          {{ updatedText || '等待首次更新' }} · 每 5 分钟自动刷新 · {{ wakeLockActive ? '防息屏已开启' : (wakeLockSupported ? '防息屏未开启' : '此浏览器不支持防息屏') }}
        </p>
      </div>
    </div>
  </section>
</template>
