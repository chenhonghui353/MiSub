<script setup>
import { computed } from 'vue';

const props = defineProps({
  profile: {
    type: Object,
    required: true
  },
});

const emit = defineEmits(['delete', 'change', 'edit', 'copy-link', 'preview', 'move-up', 'move-down']);

</script>

<template>
  <div
    class="group flex flex-col justify-between rounded-3xl bg-white/80 dark:bg-gray-900/70 px-5 py-5 ring-1 ring-black/5 dark:ring-white/5"
    style="z-index: 1;"
    :class="{ 'opacity-50': !profile.enabled }"
  >
    <div class="flex items-center justify-between gap-2">
      <p class="truncate text-base font-medium text-gray-800 dark:text-gray-100" :title="profile.name">
        {{ profile.name }}
      </p>

      <div class="shrink-0 flex items-center gap-1 lg:opacity-0 group-hover:opacity-100 transition-opacity duration-200">
        <button @click="emit('move-up')" class="p-1.5 rounded-full hover:bg-gray-500/10 text-gray-300 hover:text-gray-600 dark:text-gray-600 dark:hover:text-gray-200" title="上移">
          <svg xmlns="http://www.w3.org/2000/svg" class="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2">
            <path stroke-linecap="round" stroke-linejoin="round" d="M5 15l7-7 7 7" />
          </svg>
        </button>
        <button @click="emit('move-down')" class="p-1.5 rounded-full hover:bg-gray-500/10 text-gray-300 hover:text-gray-600 dark:text-gray-600 dark:hover:text-gray-200" title="下移">
          <svg xmlns="http://www.w3.org/2000/svg" class="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2">
            <path stroke-linecap="round" stroke-linejoin="round" d="M19 9l-7 7-7-7" />
          </svg>
        </button>
        <button @click="emit('preview')" class="p-1.5 rounded-full hover:bg-blue-500/10 text-gray-300 hover:text-teal-600 dark:text-gray-600 dark:hover:text-blue-400" title="预览节点">
          <svg xmlns="http://www.w3.org/2000/svg" class="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2">
            <path stroke-linecap="round" stroke-linejoin="round" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
            <path stroke-linecap="round" stroke-linejoin="round" d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z" />
          </svg>
        </button>
        <button @click="emit('edit')" class="p-1.5 rounded-full hover:bg-gray-500/10 text-gray-300 hover:text-gray-600 dark:text-gray-600 dark:hover:text-gray-200" title="编辑">
          <svg xmlns="http://www.w3.org/2000/svg" class="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2">
            <path stroke-linecap="round" stroke-linejoin="round" d="M15.232 5.232l3.536 3.536m-2.036-5.036a2.5 2.5 0 113.536 3.536L6.5 21.036H3v-3.536L16.732 3.732z" />
          </svg>
        </button>
        <button @click="emit('delete')" class="p-1.5 rounded-full hover:bg-red-500/10 text-gray-300 hover:text-red-500 dark:text-gray-600" title="删除">
          <svg xmlns="http://www.w3.org/2000/svg" class="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2">
            <path stroke-linecap="round" stroke-linejoin="round" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
          </svg>
        </button>
      </div>
    </div>
    
    <p class="mt-2 tabular-nums text-gray-900 dark:text-white">
      <span class="text-3xl font-light tracking-tight">{{ profile.subscriptions.length + profile.manualNodes.length }}</span>
      <span class="ml-1 text-sm text-gray-400">个来源 · {{ profile.subscriptions.length }} 订阅 / {{ profile.manualNodes.length }} 手动节点</span>
    </p>

    <div class="mt-4 flex items-center justify-between border-t border-gray-100 pt-4 dark:border-white/5">
      <label class="relative inline-flex items-center cursor-pointer">
        <input type="checkbox" :checked="profile.enabled" @change="$emit('change', { ...profile, enabled: $event.target.checked })" class="sr-only peer">
        <div class="w-11 h-6 bg-gray-200 peer-focus:outline-hidden rounded-full peer dark:bg-gray-600 peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all dark:border-gray-500 peer-checked:bg-emerald-500"></div>
        <span class="ml-3 text-sm font-medium text-gray-600 dark:text-gray-300">{{ profile.enabled ? '已启用' : '已禁用' }}</span>
      </label>

      <button @click="emit('copy-link')" class="flex items-center gap-2 rounded-full bg-teal-600 px-4 py-1.5 text-sm font-medium text-white transition-colors hover:bg-teal-700">
         <svg xmlns="http://www.w3.org/2000/svg" class="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z" /></svg>
        复制
      </button>
    </div>
  </div>
</template>
