<script setup>
import { computed } from 'vue';

const props = defineProps({
  misub: {
    type: Object,
    required: true
  }
});

const emit = defineEmits(['delete', 'change', 'update', 'edit', 'preview']);

const formatBytes = (bytes, decimals = 2) => {
  if (!+bytes) return '0 B';
  const k = 1024;
  const dm = decimals < 0 ? 0 : decimals;
  const sizes = ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return `${parseFloat((bytes / Math.pow(k, i)).toFixed(dm))} ${sizes[i]}`;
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
</script>

<template>
  <div
    class="group flex h-full flex-col rounded-3xl bg-white/80 dark:bg-gray-900/70 px-5 py-5 ring-1 ring-black/5 dark:ring-white/5 transition-opacity duration-300"
    :class="{ 'opacity-55': !misub.enabled }"
  >
    <!-- 名称 + 使用率 -->
    <div class="flex items-start justify-between gap-3">
      <p class="truncate text-sm font-medium uppercase tracking-wide text-gray-500 dark:text-gray-400" :title="misub.name || '未命名订阅'">
        {{ misub.name || '未命名订阅' }}
      </p>
      <div class="flex shrink-0 items-center gap-1">
        <span v-if="trafficInfo" class="mr-1 text-sm tabular-nums text-gray-500 dark:text-gray-400">
          {{ trafficInfo.percentage.toFixed(2) }}%
        </span>
        <button @click="emit('preview')" class="rounded-full p-1.5 text-gray-300 transition-colors hover:text-teal-600 dark:text-gray-600 dark:hover:text-teal-400" title="预览节点">
          <svg xmlns="http://www.w3.org/2000/svg" class="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2">
            <path stroke-linecap="round" stroke-linejoin="round" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
            <path stroke-linecap="round" stroke-linejoin="round" d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z" />
          </svg>
        </button>
        <button @click="emit('edit')" class="rounded-full p-1.5 text-gray-300 transition-colors hover:text-gray-600 dark:text-gray-600 dark:hover:text-gray-200" title="编辑">
          <svg xmlns="http://www.w3.org/2000/svg" class="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2">
            <path stroke-linecap="round" stroke-linejoin="round" d="M15.232 5.232l3.536 3.536m-2.036-5.036a2.5 2.5 0 113.536 3.536L6.5 21.036H3v-3.536L16.732 3.732z" />
          </svg>
        </button>
        <button @click="emit('delete')" class="rounded-full p-1.5 text-gray-300 transition-colors hover:text-red-500 dark:text-gray-600" title="删除">
          <svg xmlns="http://www.w3.org/2000/svg" class="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2">
            <path stroke-linecap="round" stroke-linejoin="round" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
          </svg>
        </button>
      </div>
    </div>

    <!-- 流量大数字 -->
    <div v-if="trafficInfo" class="mt-2 grow">
      <p class="tabular-nums text-gray-900 dark:text-white">
        <span class="text-3xl font-light tracking-tight">{{ trafficInfo.used }}</span>
        <span class="ml-1 text-sm text-gray-400">/ {{ trafficInfo.total }}</span>
      </p>
      <div class="mt-4 h-1.5 overflow-hidden rounded-full bg-emerald-100 dark:bg-emerald-500/15">
        <div
          class="h-full rounded-full transition-all duration-500"
          :class="trafficInfo.percentage >= 95 ? 'bg-red-500' : trafficInfo.percentage >= 80 ? 'bg-amber-500' : 'bg-emerald-500'"
          :style="{ width: Math.max(trafficInfo.percentage, 1) + '%' }"
        ></div>
      </div>
      <p class="mt-3 text-sm tabular-nums text-gray-400">剩余流量：{{ trafficInfo.remaining }}</p>
    </div>
    <div v-else class="mt-2 grow">
      <p class="text-3xl font-light tracking-tight text-gray-300 dark:text-gray-600">—</p>
      <p class="mt-3 text-sm text-gray-400">暂无流量信息，点刷新获取</p>
    </div>

    <!-- 底栏：开关 / 到期 / 节点数 / 刷新 -->
    <div class="mt-4 flex items-center justify-between border-t border-gray-100 pt-4 dark:border-white/5">
      <div class="flex items-center gap-3">
        <label class="relative inline-flex cursor-pointer items-center">
          <input type="checkbox" v-model="misub.enabled" @change="emit('change')" class="peer sr-only">
          <div class="h-6 w-11 rounded-full bg-gray-200 after:absolute after:left-[2px] after:top-[2px] after:h-5 after:w-5 after:rounded-full after:border after:border-gray-300 after:bg-white after:transition-all peer-checked:bg-emerald-500 peer-checked:after:translate-x-full peer-checked:after:border-white dark:bg-gray-700 dark:after:border-gray-500"></div>
        </label>
        <span v-if="expiryInfo" class="text-xs" :class="expiryInfo.style">{{ expiryInfo.daysRemaining }}</span>
      </div>
      <div class="flex items-center gap-2">
        <span class="text-sm tabular-nums" :class="misub.isUpdating ? 'animate-pulse text-amber-500' : 'text-gray-500 dark:text-gray-400'">
          {{ misub.isUpdating ? '更新中…' : `${misub.nodeCount ?? 0} 节点` }}
        </span>
        <button @click="emit('update')" :disabled="misub.isUpdating" class="rounded-full p-1.5 text-gray-300 transition-colors hover:text-teal-600 disabled:cursor-not-allowed disabled:opacity-50 dark:text-gray-600 dark:hover:text-teal-400" title="更新节点数和流量">
          <svg xmlns="http://www.w3.org/2000/svg" class="h-5 w-5" :class="{ 'animate-spin': misub.isUpdating }" viewBox="0 0 20 20" fill="currentColor"><path fill-rule="evenodd" d="M4 2a1 1 0 011 1v2.101a7.002 7.002 0 0111.601 2.566 1 1 0 11-1.885.666A5.002 5.002 0 005.999 7H9a1 1 0 010 2H4a1 1 0 01-1-1V3a1 1 0 011-1zm.008 9.057a1 1 0 011.276.61A5.002 5.002 0 0014.001 13H11a1 1 0 110-2h5a1 1 0 011 1v5a1 1 0 11-2 0v-2.101a7.002 7.002 0 01-11.601-2.566 1 1 0 01.61-1.276z" clip-rule="evenodd" /></svg>
        </button>
      </div>
    </div>
  </div>
</template>
