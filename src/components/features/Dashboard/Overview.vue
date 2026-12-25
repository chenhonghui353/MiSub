<script setup>
import { computed } from 'vue';

const props = defineProps({
  subscriptions: { type: Array, default: () => [] },
  manualNodeCount: { type: Number, default: 0 },
  profileCount: { type: Number, default: 0 },
});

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

const barColor = (percent) =>
  percent >= 95 ? 'bg-red-500' : percent >= 80 ? 'bg-amber-500' : 'bg-emerald-500';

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
    <!-- 总流量：大数字 + 细进度条，一眼看清 -->
    <div class="rounded-3xl bg-white/80 dark:bg-gray-900/70 ring-1 ring-black/5 dark:ring-white/5 px-5 py-5 sm:px-6">
      <div class="flex items-baseline justify-between">
        <p class="text-sm text-gray-500 dark:text-gray-400">总流量</p>
        <p v-if="totalTraffic.hasData" class="text-sm tabular-nums text-gray-500 dark:text-gray-400">
          {{ totalTraffic.percent.toFixed(1) }}%
        </p>
      </div>
      <template v-if="totalTraffic.hasData">
        <p class="mt-2 tabular-nums text-gray-900 dark:text-white">
          <span class="text-4xl font-light tracking-tight">{{ formatBytes(totalTraffic.used) }}</span>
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
          剩余流量：{{ formatBytes(totalTraffic.remaining) }}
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

    <!-- 图表：流量使用率 + 节点分布 -->
    <div class="grid grid-cols-1 gap-4 lg:grid-cols-5">
      <div class="rounded-3xl bg-white/80 dark:bg-gray-900/70 ring-1 ring-black/5 dark:ring-white/5 px-5 py-5 sm:px-6 lg:col-span-3">
        <p class="text-sm text-gray-500 dark:text-gray-400">各订阅流量使用率</p>
        <div v-if="usageBars.length" class="mt-4 space-y-4">
          <div v-for="{ sub, traffic } in usageBars" :key="sub.id">
            <div class="flex items-baseline justify-between gap-3 text-sm">
              <span class="truncate text-gray-700 dark:text-gray-200">{{ sub.name || '未命名订阅' }}</span>
              <span class="shrink-0 tabular-nums text-gray-400">
                {{ formatBytes(traffic.used) }} / {{ formatBytes(traffic.total) }}
                <span class="ml-1 text-gray-500 dark:text-gray-300">{{ traffic.percent.toFixed(1) }}%</span>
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

      <div class="rounded-3xl bg-white/80 dark:bg-gray-900/70 ring-1 ring-black/5 dark:ring-white/5 px-5 py-5 sm:px-6 lg:col-span-2">
        <p class="text-sm text-gray-500 dark:text-gray-400">节点分布</p>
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
  </section>
</template>
