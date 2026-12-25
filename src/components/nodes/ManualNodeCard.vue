<script setup>
import { computed } from 'vue';

const props = defineProps({
  node: {
    type: Object,
    required: true
  }
});

const emit = defineEmits(['delete', 'edit']);

const getProtocol = (url) => {
  try {
    if (!url) return 'unknown';
    const lowerUrl = url.toLowerCase();
    // [更新] 新增 anytls 支援
    if (lowerUrl.startsWith('anytls://')) return 'anytls';
    if (lowerUrl.startsWith('hysteria2://') || lowerUrl.startsWith('hy2://')) return 'hysteria2';
    if (lowerUrl.startsWith('hysteria://') || lowerUrl.startsWith('hy://')) return 'hysteria';
    if (lowerUrl.startsWith('ssr://')) return 'ssr';
    if (lowerUrl.startsWith('tuic://')) return 'tuic';
    if (lowerUrl.startsWith('ss://')) return 'ss';
    if (lowerUrl.startsWith('vmess://')) return 'vmess';
    if (lowerUrl.startsWith('vless://')) return 'vless';
    if (lowerUrl.startsWith('trojan://')) return 'trojan';
    if (lowerUrl.startsWith('socks5://')) return 'socks5';
    if (lowerUrl.startsWith('snell://')) return 'snell';
    if (lowerUrl.startsWith('naive+https://') || lowerUrl.startsWith('naive+http://') || lowerUrl.startsWith('naive+quic://')) return 'naive';
    if (lowerUrl.startsWith('http')) return 'http';
  } catch { 
    return 'unknown';
  }
  return 'unknown';
};

const protocol = computed(() => getProtocol(props.node.url));

const protocolText = computed(() => {
  const map = { anytls: 'AnyTLS', vless: 'VLESS', hysteria2: 'HY2', hysteria: 'Hysteria', tuic: 'TUIC', trojan: 'TROJAN', ssr: 'SSR', ss: 'SS', vmess: 'VMESS', socks5: 'SOCKS5', http: 'HTTP', snell: 'SNELL', naive: 'NAIVE' };
  return map[protocol.value] || 'LINK';
});
</script>

<template>
  <div 
    class="group relative flex items-center justify-between gap-3 rounded-2xl bg-white/80 dark:bg-gray-900/70 px-4 py-3 ring-1 ring-black/5 dark:ring-white/5"
    :class="{ 'opacity-50': !node.enabled }"
  >
    <div class="flex items-center gap-3 overflow-hidden flex-1 min-w-0">
      <span class="shrink-0 rounded-full bg-teal-50 dark:bg-teal-500/10 px-2 py-0.5 text-[11px] font-medium tracking-wide text-teal-700 dark:text-teal-300">
        {{ protocolText }}
      </span>
      <p class="min-w-0 flex-1 truncate text-sm text-gray-700 dark:text-gray-200" :title="node.name">
        {{ node.name || '未命名节点' }}
      </p>
    </div>

    <div class="shrink-0 flex items-center gap-1 lg:opacity-0 group-hover:opacity-100 transition-opacity duration-200">
        <button @click.stop="emit('edit')" class="p-1.5 rounded-full hover:bg-gray-500/10 text-gray-300 hover:text-gray-600 dark:text-gray-600 dark:hover:text-gray-200" title="编辑节点">
            <svg xmlns="http://www.w3.org/2000/svg" class="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M15.232 5.232l3.536 3.536m-2.036-5.036a2.5 2.5 0 113.536 3.536L6.5 21.036H3v-3.536L16.732 3.732z" /></svg>
        </button>
        <button @click.stop="emit('delete')" class="p-1.5 rounded-full hover:bg-red-500/10 text-gray-300 hover:text-red-500 dark:text-gray-600" title="删除节点">
            <svg xmlns="http://www.w3.org/2000/svg" class="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" /></svg>
        </button>
    </div>
  </div>
</template>