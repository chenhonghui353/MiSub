<script setup>
import { computed, ref } from 'vue';
import { isLocalReportSubscription } from '../../lib/subscription-source.js';
import { computeForecastInterval } from '../../lib/forecastInterval.js';
import { SUB_COLOR_PALETTE, getSubColor, setSubColor, resetSubColor, subAvatarInitial, subAvatarGradient } from '../../lib/subColors.js';

const props = defineProps({
  misub: {
    type: Object,
    required: true
  },
  history: { type: Array, default: () => [] },
  regionInfo: { type: Object, default: null },
  compact: { type: Boolean, default: false }
});

const emit = defineEmits(['delete', 'change', 'update', 'edit', 'preview']);

const showDetail = ref(false);
const customColor = computed(() => getSubColor(props.misub));
const isLocalReport = computed(() => isLocalReportSubscription(props.misub));
const localReportStatus = computed(() => {
  if (!isLocalReport.value) return '';
  if (!props.misub.lastLocalReportAt) return '等待软路由首次上报';
  const ageMs = Date.now() - props.misub.lastLocalReportAt;
  if (ageMs < 2 * 60 * 1000) return '刚刚上报';
  if (ageMs < 60 * 60 * 1000) return `${Math.max(1, Math.round(ageMs / 60000))} 分钟前上报`;
  if (ageMs < 24 * 60 * 60 * 1000) return `${Math.round(ageMs / 3600000)} 小时前上报`;
  return `${Math.round(ageMs / 86400000)} 天前上报`;
});

const formatBytes = (bytes, decimals = 3) => {
  if (!+bytes || bytes <= 0) return '0 B';
  const k = 1024;
  const dm = decimals < 0 ? 0 : decimals;
  const sizes = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
  let i = Math.min(Math.floor(Math.log(bytes) / Math.log(k)), sizes.length - 1);
  let value = bytes / Math.pow(k, i);
  if (value >= 999.9995 && i < sizes.length - 1) { value /= k; i += 1; }
  return i === 0 ? `${Math.round(value)} B` : `${value.toFixed(dm)} ${sizes[i]}`;
};

// 预计耗尽日期：完整年月日，如 2027年1月15日（超过 100 年不再给具体日期）
const formatEstDate = (estDays) => {
  if (estDays === null || estDays === undefined) return null;
  if (estDays > 36500) return '100 年以后';
  const d = new Date(Date.now() + estDays * 86400000);
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`;
};

const trafficInfo = computed(() => {
  const info = props.misub.userInfo;
  const REASONABLE_TRAFFIC_LIMIT_BYTES = 10 * 1024 * 1024 * 1024 * 1024 * 1024; // 10 PB
  if (
    !info ||
    info.total === undefined ||
    info.download === undefined ||
    info.upload === undefined ||
    info.total >= REASONABLE_TRAFFIC_LIMIT_BYTES
  ) {
    return null;
  }
  const total = info.total;
  const used = info.download + info.upload;
  const percentage = total > 0 ? Math.min((used / total) * 100, 100) : 0;
  return {
    used: formatBytes(used),
    total: formatBytes(total),
    remaining: formatBytes(Math.max(0, total - used)),
    remainingBytes: Math.max(0, total - used),
    percentage: percentage,
  };
});

const expiryInfo = computed(() => {
    const expireTimestamp = props.misub.userInfo?.expire;
    if (!expireTimestamp) return null;
    const REASONABLE_EXPIRY_LIMIT_DAYS = 365 * 10;
    const expiryDate = new Date(expireTimestamp * 1000);
    const now = new Date();
    expiryDate.setHours(0, 0, 0, 0);
    now.setHours(0, 0, 0, 0);
    const diffDays = Math.ceil((expiryDate - now) / (1000 * 60 * 60 * 24));
    if (diffDays > REASONABLE_EXPIRY_LIMIT_DAYS) {
        return null;
    }
    let style = 'text-gray-500 dark:text-gray-400';
    if (diffDays < 0) style = 'text-red-500 font-bold';
    else if (diffDays <= 7) style = 'text-yellow-500 font-semibold';
    return {
        date: expiryDate.toLocaleDateString(),
        daysRemaining: diffDays < 0 ? '已过期' : (diffDays === 0 ? '今天到期' : `${diffDays} 天后`),
        style: style
    };
});

// 该订阅的每日用量（相邻快照作差，间隔多天取日均；用量回落视为流量重置，跳过）
const dailyUsage = computed(() => {
  const points = [...props.history]
    .filter((h) => h.subs && h.subs[props.misub.id])
    .sort((a, b) => a.date.localeCompare(b.date));
  const daily = [];
  for (let i = 1; i < points.length; i++) {
    const diff = points[i].subs[props.misub.id].used - points[i - 1].subs[props.misub.id].used;
    const gapDays = Math.max(1, Math.round((new Date(points[i].date) - new Date(points[i - 1].date)) / 86400000));
    if (diff >= 0) {
      daily.push({
        date: points[i].date,
        label: points[i].date.slice(5).replace('-', '/'),
        bytes: diff / gapDays,
        gapDays,
      });
    }
  }
  return daily;
});

const recentDaily = computed(() => dailyUsage.value.slice(-7));
const lastDaily = computed(() => recentDaily.value[recentDaily.value.length - 1] || null);
const avgDailyRecent = computed(() => {
  if (!recentDaily.value.length) return 0;
  const totalBytes = recentDaily.value.reduce((a, d) => a + d.bytes * d.gapDays, 0);
  const totalDays = recentDaily.value.reduce((a, d) => a + d.gapDays, 0);
  return totalDays ? totalBytes / totalDays : 0;
});
const maxDailyRecent = computed(() => Math.max(...recentDaily.value.map((d) => d.bytes), 1));

// 迷你趋势线（viewBox 100x28）
const spark = computed(() => {
  const data = recentDaily.value;
  if (!data.length) return null;
  const max = Math.max(...data.map((d) => d.bytes), 1);
  const coords = data.map((d, i) => {
    const x = data.length === 1 ? 50 : 2 + (i / (data.length - 1)) * 96;
    const y = 25 - (d.bytes / max) * 21;
    return [x, y];
  });
  return {
    points: coords.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' '),
    area: `M${coords.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' L')} L${coords[coords.length - 1][0].toFixed(1)},28 L${coords[0][0].toFixed(1)},28 Z`,
    last: coords[coords.length - 1],
    single: data.length === 1,
  };
});

// 耗尽预测（与概览页同口径：近 7 天窗口日均）
const forecast = computed(() => {
  const points = [...props.history]
    .filter((h) => h.subs && h.subs[props.misub.id])
    .sort((a, b) => a.date.localeCompare(b.date));
  if (points.length < 2 || !trafficInfo.value) return null;
  const last = points[points.length - 1];
  const cutoff = new Date(last.date).getTime() - 7 * 86400000;
  const first = points.find((h) => new Date(h.date).getTime() >= cutoff) || points[0];
  if (first.date === last.date) return null;
  const spanDays = Math.max(1, Math.round((new Date(last.date) - new Date(first.date)) / 86400000));
  const usedDiff = last.subs[props.misub.id].used - first.subs[props.misub.id].used;
  const avgDaily = usedDiff > 0 ? usedDiff / spanDays : 0;
  const remaining = trafficInfo.value.remainingBytes;
  const estDays = avgDaily > 0 ? Math.floor(remaining / avgDaily) : null;
  const estDate = formatEstDate(estDays);
  // 预测区间：近 7 天逐日用量率均值 ± 1 倍标准差（样本不足/无波动时不显示）
  const interval = computeForecastInterval(points, props.misub.id, { remaining, avgDaily, cutoff });
  return {
    avgDaily,
    remaining,
    estDays,
    estDate,
    earliestDate: interval ? formatEstDate(interval.earliestDays) : null,
    latestDate: interval ? formatEstDate(interval.latestDays) : null,
  };
});

// 该订阅的节点地区分布
const regionRows = computed(() => {
  const regions = props.regionInfo?.regions || [];
  if (!regions.length) return [];
  const max = Math.max(...regions.map((r) => r.count), 1);
  const total = props.regionInfo.totalNodes || regions.reduce((a, r) => a + r.count, 0);
  return regions.map((r) => ({
    ...r,
    width: Math.max(3, (r.count / max) * 100),
    percent: total ? Math.round((r.count / total) * 100) : 0,
  }));
});
</script>

<template>
  <div
    class="group flex h-full flex-col bg-white/90 shadow-sm transition-shadow duration-300 hover:shadow-md dark:bg-gray-900/70 ring-1 ring-black/5 dark:ring-white/5"
    :class="[compact ? 'rounded-2xl px-4 py-3.5' : 'rounded-3xl px-5 py-5', { 'opacity-55': !misub.enabled }]"
  >
    <!-- 名称 + 使用率 -->
    <div class="flex items-start justify-between gap-3">
      <div class="flex min-w-0 items-center gap-2.5">
        <span
          class="sub-avatar flex shrink-0 items-center justify-center rounded-xl font-semibold text-white shadow-sm"
          :class="compact ? 'h-8 w-8 text-sm' : 'h-9 w-9 text-[15px]'"
          :style="customColor ? `background:${customColor};background:${subAvatarGradient(customColor)}` : { background: subAvatarGradient(customColor) }"
          aria-hidden="true"
        >{{ subAvatarInitial(misub.name) }}</span>
        <div class="min-w-0">
        <p class="truncate text-[15px] font-semibold text-gray-800 dark:text-gray-100 sm:text-base" :title="misub.name || '未命名订阅'">{{ misub.name || '未命名订阅' }}</p>
        </div>
      </div>
      <div class="flex shrink-0 items-center gap-1">
        <span v-if="trafficInfo" class="mr-1 rounded-full px-2 py-0.5 text-[13px] font-semibold tabular-nums" :class="trafficInfo.percentage >= 95 ? 'bg-red-50 text-red-600 dark:bg-red-500/10 dark:text-red-400' : trafficInfo.percentage >= 80 ? 'bg-amber-50 text-amber-600 dark:bg-amber-500/10 dark:text-amber-400' : 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/10 dark:text-emerald-300'">
          {{ trafficInfo.percentage.toFixed(2) }}%
        </span>
        <button v-if="!isLocalReport" @click="emit('preview')" class="press-feedback rounded-full p-1.5 text-gray-300 hover:text-teal-600 dark:text-gray-600 dark:hover:text-teal-400" title="预览节点">
          <svg xmlns="http://www.w3.org/2000/svg" class="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2">
            <path stroke-linecap="round" stroke-linejoin="round" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
            <path stroke-linecap="round" stroke-linejoin="round" d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z" />
          </svg>
        </button>
        <button @click="emit('edit')" class="press-feedback rounded-full p-1.5 text-gray-300 hover:text-gray-600 dark:text-gray-600 dark:hover:text-gray-200" title="编辑">
          <svg xmlns="http://www.w3.org/2000/svg" class="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2">
            <path stroke-linecap="round" stroke-linejoin="round" d="M15.232 5.232l3.536 3.536m-2.036-5.036a2.5 2.5 0 113.536 3.536L6.5 21.036H3v-3.536L16.732 3.732z" />
          </svg>
        </button>
        <button @click="emit('delete')" class="press-feedback rounded-full p-1.5 text-gray-300 hover:text-red-500 dark:text-gray-600" title="删除">
          <svg xmlns="http://www.w3.org/2000/svg" class="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2">
            <path stroke-linecap="round" stroke-linejoin="round" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
          </svg>
        </button>
      </div>
    </div>

    <!-- 本地上报状态独占整行：放在卡头左侧会被右侧百分比徽标与图标按钮挤到只剩几十像素而截断 -->
    <p v-if="isLocalReport" class="local-report-status mt-1.5 whitespace-nowrap text-[11px] font-medium tabular-nums text-teal-700 dark:text-teal-300">
      本地上报 · {{ localReportStatus }}
    </p>

    <!-- 流量大数字 -->
    <div v-if="trafficInfo" class="mt-2 grow">
      <p class="tabular-nums text-gray-900 dark:text-white">
        <span class="font-semibold tracking-tight" :class="compact ? 'text-2xl' : 'text-[32px] leading-none'">{{ trafficInfo.used }}</span>
        <span class="ml-1 text-sm font-medium text-gray-400">/ {{ trafficInfo.total }}</span>
      </p>
      <div class="h-2 overflow-hidden rounded-full bg-emerald-100 dark:bg-emerald-500/15" :class="compact ? 'mt-2.5' : 'mt-4'">
        <div
          class="chart-bar h-full rounded-full transition-all duration-500"
          :class="customColor ? '' : trafficInfo.percentage >= 95 ? 'bg-red-500' : trafficInfo.percentage >= 80 ? 'bg-amber-500' : 'bg-emerald-500'"
          :style="{ width: Math.max(trafficInfo.percentage, 1) + '%', backgroundColor: customColor || undefined }"
        ></div>
      </div>
      <p class="tabular-nums" :class="compact ? 'mt-2 text-[13px]' : 'mt-3 text-sm'"><span class="text-gray-500 dark:text-gray-400">剩余流量</span> <span class="font-semibold text-emerald-700 dark:text-emerald-300">{{ trafficInfo.remaining }}</span></p>
    </div>
    <div v-else class="mt-2 grow">
      <p class="font-semibold tracking-tight text-gray-300 dark:text-gray-600" :class="compact ? 'text-2xl' : 'text-3xl'">—</p>
      <p class="text-sm text-gray-400" :class="compact ? 'mt-2' : 'mt-3'">{{ isLocalReport ? '等待软路由首次上报流量' : '暂无流量信息，点刷新获取' }}</p>
    </div>

    <!-- 近 7 天迷你趋势 + 详情开关 -->
    <button
      @click="showDetail = !showDetail"
      class="flex w-full items-center gap-3 rounded-2xl bg-gray-50 px-3 text-left transition-colors hover:bg-gray-100 dark:bg-white/5 dark:hover:bg-white/10"
      :class="compact ? 'mt-2.5 py-1.5' : 'mt-4 py-2'"
      :title="showDetail ? '收起详情' : '展开单机场详情'"
    >
      <span class="shrink-0">
        <span class="block text-[11px] text-gray-400">近7天用量</span>
        <span class="block text-xs tabular-nums text-gray-600 dark:text-gray-300">
          {{ lastDaily ? `日均 ${formatBytes(avgDailyRecent)}` : '数据记录中' }}
        </span>
      </span>
      <svg v-if="spark" viewBox="0 0 100 28" preserveAspectRatio="none" class="min-w-0 flex-1" :class="compact ? 'h-5' : 'h-7'">
        <path v-if="!spark.single" :d="spark.area" :class="customColor ? '' : 'fill-emerald-500/15'" :style="customColor ? { fill: customColor, opacity: 0.15 } : undefined" />
        <polyline v-if="!spark.single" :points="spark.points" fill="none" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round" :class="customColor ? '' : 'stroke-emerald-500'" :style="customColor ? { stroke: customColor } : undefined" vector-effect="non-scaling-stroke" />
        <circle :cx="spark.last[0]" :cy="spark.last[1]" r="2.2" :class="customColor ? '' : 'fill-emerald-500'" :style="customColor ? { fill: customColor } : undefined" />
      </svg>
      <span v-else class="min-w-0 flex-1 border-t border-dashed border-gray-200 dark:border-white/10"></span>
      <svg xmlns="http://www.w3.org/2000/svg" class="h-4 w-4 shrink-0 text-gray-400 transition-transform duration-300" :class="{ 'rotate-180': showDetail }" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2">
        <path stroke-linecap="round" stroke-linejoin="round" d="M19 9l-7 7-7-7" />
      </svg>
    </button>

    <!-- 单机场详情 -->
    <div v-if="showDetail" class="mt-3 space-y-4 rounded-2xl px-3 py-3 ring-1 ring-gray-100 dark:ring-white/5">
      <div>
        <p class="mb-2 text-xs font-medium text-gray-500 dark:text-gray-400">专属颜色<span class="ml-1 font-normal text-gray-400">卡片、排行与分线同色，存本机</span></p>
        <div class="flex flex-wrap items-center gap-2">
          <button
            v-for="color in SUB_COLOR_PALETTE"
            :key="color.key"
            class="h-7 w-7 shrink-0 rounded-full transition-transform hover:scale-110"
            :class="customColor === color.value ? 'ring-2 ring-gray-400 ring-offset-2 dark:ring-offset-gray-900' : ''"
            :style="{ background: color.value }"
            :title="color.label"
            :aria-label="`设为${color.label}`"
            @click="setSubColor(misub, color.value)"
          ></button>
          <button
            class="rounded-full bg-gray-100 px-3 py-1.5 text-xs text-gray-500 transition-colors hover:bg-gray-200 dark:bg-gray-800 dark:text-gray-400"
            @click="resetSubColor(misub)"
          >恢复默认</button>
        </div>
      </div>
      <div>
        <p class="mb-2 text-xs font-medium text-gray-500 dark:text-gray-400">每日用量</p>
        <div v-if="recentDaily.length" class="space-y-1.5">
          <div v-for="day in recentDaily" :key="day.date" class="flex items-center gap-2 text-xs">
            <span class="w-10 shrink-0 tabular-nums text-gray-400">{{ day.label }}</span>
            <div class="h-2 min-w-0 flex-1 overflow-hidden rounded-full bg-emerald-100 dark:bg-emerald-500/15">
              <div class="chart-bar h-full rounded-full bg-emerald-500" :style="{ width: Math.max(2, (day.bytes / maxDailyRecent) * 100) + '%' }"></div>
            </div>
            <span class="w-20 shrink-0 text-right tabular-nums text-gray-600 dark:text-gray-300">{{ formatBytes(day.bytes) }}</span>
          </div>
          <p v-if="recentDaily.some((d) => d.gapDays > 1)" class="pt-1 text-[11px] text-gray-400">间隔多天的已取日均</p>
        </div>
        <p v-else class="text-xs text-gray-400">快照攒够两天后这里会显示每日用量，明天起就能看到第一条。</p>
      </div>

      <div>
        <p class="mb-1 text-xs font-medium text-gray-500 dark:text-gray-400">流量耗尽预测</p>
        <template v-if="forecast && forecast.estDays !== null">
          <p class="text-xs tabular-nums" :class="forecast.estDays <= 3 ? 'text-red-500' : forecast.estDays <= 7 ? 'text-amber-600 dark:text-amber-400' : 'text-gray-600 dark:text-gray-300'">
            预计 {{ forecast.estDate }} 耗尽（约 {{ forecast.estDays }} 天后）
          </p>
          <p class="mt-0.5 text-xs tabular-nums text-gray-400">日均 {{ formatBytes(forecast.avgDaily) }} · 剩余 {{ formatBytes(forecast.remaining) }}</p>
          <p v-if="forecast.earliestDate" class="mt-0.5 text-xs tabular-nums text-gray-400">按近 7 天用量波动：快的话 {{ forecast.earliestDate }} · 慢的话 {{ forecast.latestDate }}</p>
        </template>
        <p v-else-if="forecast" class="text-xs text-gray-400">近期无用量，暂时不用担心耗尽。</p>
        <p v-else class="text-xs text-gray-400">数据记录中，攒够两天快照后开始预测。</p>
      </div>

      <div>
        <p class="mb-2 text-xs font-medium text-gray-500 dark:text-gray-400">
          节点地区分布<span v-if="regionInfo?.totalNodes" class="ml-1 tabular-nums text-gray-400">共 {{ regionInfo.totalNodes }} 个</span>
        </p>
        <div v-if="regionRows.length" class="space-y-1.5">
          <div v-for="row in regionRows" :key="row.name" class="flex items-center gap-2 text-xs">
            <span class="w-14 shrink-0 truncate text-gray-500 dark:text-gray-400">{{ row.name }}</span>
            <div class="h-2 min-w-0 flex-1 overflow-hidden rounded-full bg-teal-100 dark:bg-teal-500/15">
              <div class="chart-bar h-full rounded-full bg-teal-500" :style="{ width: row.width + '%' }"></div>
            </div>
            <span class="w-16 shrink-0 text-right tabular-nums text-gray-600 dark:text-gray-300">{{ row.count }} · {{ row.percent }}%</span>
          </div>
        </div>
        <p v-else-if="isLocalReport" class="text-xs text-gray-400">本地上报只统计流量和节点数，不统计地区分布。</p>
        <p v-else-if="regionInfo?.failed" class="text-xs text-amber-600 dark:text-amber-400">这次地区统计拉取失败，稍后刷新页面会重试。</p>
        <p v-else-if="!misub.enabled" class="text-xs text-gray-400">订阅已停用，启用后会统计地区分布。</p>
        <p v-else class="text-xs text-gray-400">地区统计中…</p>
      </div>
    </div>

    <!-- 底栏：开关 / 到期 / 节点数 / 刷新 -->
    <div class="flex items-center justify-between border-t border-gray-100 dark:border-white/5" :class="compact ? 'mt-2.5 pt-2.5' : 'mt-4 pt-4'">
      <div class="flex items-center gap-3">
        <label class="relative inline-flex cursor-pointer items-center">
          <input type="checkbox" v-model="misub.enabled" @change="emit('change')" class="peer sr-only">
          <div class="h-6 w-11 rounded-full bg-gray-200 after:absolute after:left-[2px] after:top-[2px] after:h-5 after:w-5 after:rounded-full after:border after:border-gray-300 after:bg-white after:transition-all peer-checked:bg-emerald-500 peer-checked:after:translate-x-full peer-checked:after:border-white dark:bg-gray-700 dark:after:border-gray-500"></div>
        </label>
        <span v-if="expiryInfo" class="rounded-full bg-gray-50 px-2 py-0.5 text-xs font-medium dark:bg-white/5" :class="expiryInfo.style">{{ expiryInfo.daysRemaining }}</span>
      </div>
      <div class="flex items-center gap-2">
        <span class="text-sm font-medium tabular-nums" :class="misub.isUpdating ? 'animate-pulse text-amber-500' : 'text-gray-600 dark:text-gray-300'">
          {{ misub.isUpdating ? '更新中…' : `${misub.nodeCount ?? 0} 节点` }}
        </span>
        <button @click="emit('update')" :disabled="misub.isUpdating" class="press-feedback rounded-full p-1.5 text-gray-300 hover:text-teal-600 disabled:cursor-not-allowed disabled:opacity-50 dark:text-gray-600 dark:hover:text-teal-400" :title="isLocalReport ? '查看本地上报状态' : '更新节点数和流量'">
          <svg xmlns="http://www.w3.org/2000/svg" class="h-5 w-5" :class="{ 'animate-spin': misub.isUpdating }" viewBox="0 0 20 20" fill="currentColor"><path fill-rule="evenodd" d="M4 2a1 1 0 011 1v2.101a7.002 7.002 0 0111.601 2.566 1 1 0 11-1.885.666A5.002 5.002 0 005.999 7H9a1 1 0 010 2H4a1 1 0 01-1-1V3a1 1 0 011-1zm.008 9.057a1 1 0 011.276.61A5.002 5.002 0 0014.001 13H11a1 1 0 110-2h5a1 1 0 011 1v5a1 1 0 11-2 0v-2.101a7.002 7.002 0 01-11.601-2.566 1 1 0 01.61-1.276z" clip-rule="evenodd" /></svg>
        </button>
      </div>
    </div>
  </div>
</template>
