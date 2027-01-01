<script setup>
import { computed } from 'vue';

// 卡片标题小图标：同风格线条 SVG，currentColor 跟随主题色淡色，统一 16px。
const props = defineProps({
  name: { type: String, required: true },
});

const PATHS = {
  // 总流量：仪表
  total: ['M4 14a8 8 0 1 1 16 0', 'M12 14l4-4', 'M2 18h20'],
  // 各订阅使用率：横条列表
  usage: ['M4 6h16', 'M4 12h10', 'M4 18h13'],
  // 每日用量：折线
  trend: ['M3 17l5-6 4 3 6-7', 'M15 7h3v3'],
  // 时段消耗：时钟
  periods: ['M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z', 'M12 7v5l3 2'],
  // 速率表：速度表
  rate: ['M5 19a9 9 0 1 1 14 0', 'M12 15l5-6', 'M12 15h.01'],
  // 排行与环比：柱状排行
  ranking: ['M5 20V10', 'M12 20V4', 'M19 20v-7'],
  // 预测与日历：日历
  forecast: ['M5 5h14a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1z', 'M4 10h16', 'M8 3v4', 'M16 3v4'],
  // 机场订阅：云
  subscriptions: ['M7 18h10a4 4 0 0 0 .5-7.97A6 6 0 0 0 6.2 8.6 4.5 4.5 0 0 0 7 18z'],
  // 手动节点：服务器
  nodes: ['M4 5h16v6H4z', 'M4 13h16v6H4z', 'M7 8h.01', 'M7 16h.01'],
  // 订阅组：图层
  profiles: ['M12 3l9 5-9 5-9-5 9-5z', 'M3 13l9 5 9-5'],
  // 生成链接：链接
  link: ['M10 14a4 4 0 0 0 6 0l3-3a4 4 0 1 0-6-6l-1.5 1.5', 'M14 10a4 4 0 0 0-6 0l-3 3a4 4 0 1 0 6 6L12.5 17.5'],
};

const paths = computed(() => PATHS[props.name] || PATHS.usage);
</script>

<template>
  <svg
    class="card-title-icon h-4 w-4 shrink-0 text-teal-600/70 dark:text-teal-300/70"
    fill="none"
    viewBox="0 0 24 24"
    stroke="currentColor"
    stroke-width="1.8"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
  >
    <path v-for="d in paths" :key="d" :d="d" />
  </svg>
</template>
