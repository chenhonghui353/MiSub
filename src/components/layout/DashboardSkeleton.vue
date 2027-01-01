<script setup>
// 加载骨架：形状贴近当前首页（总流量卡 + 使用率列表），微光扫过，不全屏闪烁
</script>

<template>
  <div class="space-y-4" aria-busy="true" aria-label="加载中">
    <!-- 总流量卡骨架 -->
    <div class="rounded-3xl bg-white/90 px-4 py-4 shadow-sm ring-1 ring-black/5 dark:bg-gray-900/70 dark:ring-white/5 sm:px-6 sm:py-5">
      <div class="flex items-center justify-between gap-3">
        <div class="skeleton-block h-4 w-40 rounded-full"></div>
        <div class="skeleton-block h-3.5 w-24 rounded-full"></div>
      </div>
      <div class="skeleton-block mt-4 h-4 w-24 rounded-full"></div>
      <div class="mt-3 flex items-center justify-between gap-4">
        <div class="skeleton-block h-9 w-48 max-w-[65%] rounded-xl"></div>
        <div class="skeleton-block h-16 w-16 shrink-0 rounded-full"></div>
      </div>
      <div class="skeleton-block mt-4 h-2.5 w-full rounded-full"></div>
      <div class="mt-3 flex gap-4">
        <div class="skeleton-block h-3.5 w-24 rounded-full"></div>
        <div class="skeleton-block h-3.5 w-24 rounded-full"></div>
        <div class="skeleton-block hidden h-3.5 w-24 rounded-full sm:block"></div>
      </div>
      <div class="mt-4 grid grid-cols-4 gap-3 border-t border-gray-100 pt-3 dark:border-white/5">
        <div v-for="i in 4" :key="`stat-${i}`" class="min-w-0">
          <div class="skeleton-block h-3 w-10 max-w-full rounded-full"></div>
          <div class="skeleton-block mt-1.5 h-5 w-12 max-w-full rounded-md"></div>
        </div>
      </div>
    </div>

    <!-- 列表卡骨架（使用率/排行行） -->
    <div class="rounded-3xl bg-white/90 px-4 py-4 shadow-sm ring-1 ring-black/5 dark:bg-gray-900/70 dark:ring-white/5 sm:px-5">
      <div class="flex items-center justify-between gap-3">
        <div class="skeleton-block h-4 w-28 rounded-full"></div>
        <div class="skeleton-block h-3.5 w-20 rounded-full"></div>
      </div>
      <div class="mt-4 space-y-4">
        <div v-for="i in 4" :key="`row-${i}`">
          <div class="flex items-center justify-between gap-3">
            <div class="flex min-w-0 items-center gap-2.5">
              <div class="skeleton-block h-8 w-8 shrink-0 rounded-xl"></div>
              <div class="skeleton-block h-4 w-24 rounded-full"></div>
            </div>
            <div class="skeleton-block h-3.5 w-28 shrink-0 rounded-full"></div>
          </div>
          <div class="skeleton-block mt-2 h-2 w-full rounded-full"></div>
        </div>
      </div>
    </div>
  </div>
</template>
