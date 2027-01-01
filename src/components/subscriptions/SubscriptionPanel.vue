<script setup>
import { ref, computed, onMounted, onUnmounted } from 'vue';
import draggable from 'vuedraggable';
import Card from '../ui/Card.vue';
import CardTitleIcon from '../ui/CardTitleIcon.vue';

const props = defineProps({
  subscriptions: { type: Array, default: () => [] },
  paginatedSubscriptions: Array,
  currentPage: Number,
  totalPages: Number,
  itemsPerPage: { type: Number, default: 10 },
  pageSizeOptions: { type: Array, default: () => [5, 10, 15, 20, 25, 30] },
  isSorting: Boolean,
  sortMode: { type: String, default: 'default' },
  history: { type: Array, default: () => [] },
  regionDistribution: { type: Object, default: null },
});

const emit = defineEmits(['add', 'delete', 'changePage', 'updateNodeCount', 'edit', 'toggleSort', 'markDirty', 'preview', 'deleteAll', 'refreshAll', 'reorder', 'updateSort', 'updatePageSize']);

const draggableSubscriptions = computed({
    get: () => [...props.subscriptions],
    set: (val) => emit('reorder', val)
});

const subsMoreMenuRef = ref(null);
const showSubsMoreMenu = ref(false);

// 卡片紧凑模式（记 localStorage）
const compactCards = ref(localStorage.getItem('subsCardDensity') === 'compact');
const toggleCompactCards = () => {
  compactCards.value = !compactCards.value;
  localStorage.setItem('subsCardDensity', compactCards.value ? 'compact' : 'comfortable');
  showSubsMoreMenu.value = false;
};

const handleDelete = (id) => emit('delete', id);
const handleEdit = (id) => emit('edit', id);
const handleUpdate = (id) => emit('updateNodeCount', id);
const handlePreview = (id) => emit('preview', id);
const handleAdd = () => emit('add');
const handleChangePage = (page) => emit('changePage', page);
const handleToggleSort = () => {
  emit('toggleSort');
  showSubsMoreMenu.value = false;
};
const handleSortEnd = () => emit('markDirty');
const handleDeleteAll = () => {
  emit('deleteAll');
  showSubsMoreMenu.value = false;
}
const handleRefreshAll = () => {
  emit('refreshAll');
  showSubsMoreMenu.value = false;
}

// 添加点击外部关闭下拉菜单的功能
const handleClickOutside = (event) => {
  if (subsMoreMenuRef.value && !subsMoreMenuRef.value.contains(event.target)) {
    showSubsMoreMenu.value = false;
  }
};

onMounted(() => {
  document.addEventListener('click', handleClickOutside);
});

onUnmounted(() => {
  document.removeEventListener('click', handleClickOutside);
});
</script>

<template>
  <div>
    <!-- 工具栏两行分工：第一行标题/数量/新增/更多，第二行排序/每页个数 -->
    <div class="mb-4 space-y-2.5">
      <div class="flex items-center justify-between gap-3">
        <div class="flex min-w-0 items-center gap-3">
          <CardTitleIcon name="subscriptions" />
          <h2 class="truncate text-xl font-bold tracking-tight text-gray-900 dark:text-white">机场订阅</h2>
          <span class="shrink-0 px-2.5 py-0.5 text-sm font-semibold tabular-nums text-teal-700 dark:text-teal-300 bg-teal-50 dark:bg-teal-500/10 rounded-full">{{ subscriptions.length }}</span>
        </div>
        <div class="flex shrink-0 items-center gap-1.5">
          <button @click="handleAdd" class="text-sm font-semibold px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white transition-colors shadow-xs">新增</button>
          <div class="relative" ref="subsMoreMenuRef">
            <button @click="showSubsMoreMenu = !showSubsMoreMenu" class="p-2.5 rounded-xl hover:bg-gray-200 dark:hover:bg-gray-700 transition-colors" aria-label="更多操作">
              <svg xmlns="http://www.w3.org/2000/svg" class="h-5 w-5 text-gray-600 dark:text-gray-300" viewBox="0 0 20 20" fill="currentColor"><path d="M6 10a2 2 0 11-4 0 2 2 0 014 0zM12 10a2 2 0 11-4 0 2 2 0 014 0zM16 12a2 2 0 100-4 2 2 0 000 4z" /></svg>
            </button>
            <Transition name="slide-fade-sm">
              <div v-if="showSubsMoreMenu" class="absolute right-0 mt-2 w-40 bg-white/80 dark:bg-gray-800/80 backdrop-blur-sm rounded-xl shadow-lg dark:shadow-2xl z-50 ring-1 ring-black/5">
                <button @click="handleRefreshAll" class="w-full text-left px-4 py-2 text-sm text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-700">
                  全部刷新
                </button>
                <button @click="toggleCompactCards" class="flex w-full items-center justify-between px-4 py-2 text-left text-sm text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-700">
                  <span>紧凑模式</span>
                  <span v-if="compactCards" class="text-emerald-500">✓</span>
                </button>
                <button @click="handleToggleSort" class="w-full text-left px-4 py-2 text-sm text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-700">
                  {{ isSorting ? '完成排序' : '手动排序' }}
                </button>
                <div class="border-t border-gray-200 dark:border-gray-700 my-1"></div>
                <button @click="handleDeleteAll" class="w-full text-left px-4 py-2 text-sm text-red-500 hover:bg-red-500/10">清空所有</button>
              </div>
            </Transition>
          </div>
        </div>
      </div>
      <div class="flex items-center gap-2">
        <select
          :value="sortMode"
          @change="emit('updateSort', $event.target.value)"
          class="min-w-0 flex-1 text-sm px-3 py-2 rounded-xl bg-white/80 dark:bg-gray-800 ring-1 ring-black/5 dark:ring-white/10 text-gray-600 dark:text-gray-300 focus:outline-hidden sm:flex-none"
          title="排序方式"
          aria-label="排序方式"
        >
          <option value="default">默认排序</option>
          <option value="usage">使用率最高</option>
          <option value="remaining">剩余最少</option>
          <option value="expiry">最快到期</option>
        </select>
        <select
          :value="itemsPerPage"
          @change="emit('updatePageSize', $event.target.value)"
          class="shrink-0 text-sm px-3 py-2 rounded-xl bg-white/80 dark:bg-gray-800 ring-1 ring-black/5 dark:ring-white/10 text-gray-600 dark:text-gray-300 focus:outline-hidden"
          title="每页显示个数"
          aria-label="每页显示个数"
        >
          <option v-for="size in pageSizeOptions" :key="size" :value="size">{{ size }} 个/页</option>
        </select>
      </div>
    </div>
    <div v-if="subscriptions.length > 0">
      <draggable 
        v-if="isSorting" 
        tag="div" 
        class="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3"
        :class="compactCards ? 'gap-3' : 'gap-4'"
        v-model="draggableSubscriptions" 
        item-key="id"
        animation="300" 
        @end="handleSortEnd">
        <template #item="{ element: subscription }">
          <div class="cursor-move">
              <Card
                  :misub="subscription"
                  :history="history"
                  :region-info="regionDistribution?.bySubscription?.[subscription.id] || null"
                  :compact="compactCards"
                  @delete="handleDelete(subscription.id)"
                  @change="handleSortEnd"
                  @update="handleUpdate(subscription.id)"
                  @edit="handleEdit(subscription.id)"
                  @preview="handlePreview(subscription.id)" />
          </div>
        </template>
      </draggable>
      <div v-else class="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3" :class="compactCards ? 'gap-3' : 'gap-4'">
          <div 
              v-for="(subscription, index) in paginatedSubscriptions"
              :key="subscription.id"
              class="list-item-animation"
              :style="{ '--delay-index': index }"
          >   
              <Card
                  :misub="subscription"
                  :history="history"
                  :region-info="regionDistribution?.bySubscription?.[subscription.id] || null"
                  :compact="compactCards"
                  @delete="handleDelete(subscription.id)"
                  @change="handleSortEnd"
                  @update="handleUpdate(subscription.id)"
                  @edit="handleEdit(subscription.id)"
                  @preview="handlePreview(subscription.id)" />
          </div>
      </div>
      <div v-if="totalPages > 1 && !isSorting" class="flex justify-center items-center gap-3 mt-6 text-sm font-medium">
          <button @click="handleChangePage(currentPage - 1)" :disabled="currentPage === 1" class="px-4 py-1.5 rounded-full disabled:opacity-40 bg-white/90 dark:bg-gray-800 ring-1 ring-black/5 dark:ring-white/10 text-gray-700 dark:text-gray-200 hover:bg-teal-50 hover:text-teal-700 dark:hover:bg-teal-500/10 dark:hover:text-teal-300 transition-colors">&laquo; 上一页</button>
          <span class="tabular-nums text-gray-600 dark:text-gray-300">第 <span class="font-semibold text-gray-900 dark:text-white">{{ currentPage }}</span> / {{ totalPages }} 页</span>
          <button @click="handleChangePage(currentPage + 1)" :disabled="currentPage === totalPages" class="px-4 py-1.5 rounded-full disabled:opacity-40 bg-white/90 dark:bg-gray-800 ring-1 ring-black/5 dark:ring-white/10 text-gray-700 dark:text-gray-200 hover:bg-teal-50 hover:text-teal-700 dark:hover:bg-teal-500/10 dark:hover:text-teal-300 transition-colors">下一页 &raquo;</button>
      </div>
    </div>
    <div v-else class="text-center py-12 text-gray-500 border-2 border-dashed border-gray-300 dark:border-gray-700 rounded-xl"><svg xmlns="http://www.w3.org/2000/svg" class="mx-auto h-12 w-12 text-gray-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1"><path stroke-linecap="round" stroke-linejoin="round" d="M19 20H5a2 2 0 01-2-2V6a2 2 0 012-2h10a2 2 0 012 2v1m2 13a2 2 0 01-2-2V7m2 13a2 2 0 002-2V9a2 2 0 00-2-2h-2m-4-3H9M7 16h6M7 8h6v4H7V8z" /></svg><h3 class="mt-4 text-lg font-medium text-gray-900 dark:text-white">没有机场订阅</h3><p class="mt-1 text-sm text-gray-500">从添加你的第一个订阅开始。</p></div>
  </div>
</template>

<style scoped>
.cursor-move {
  cursor: move;
}
.slide-fade-sm-enter-active,
.slide-fade-sm-leave-active {
  transition: all 0.2s ease-out;
}
.slide-fade-sm-enter-from,
.slide-fade-sm-leave-to {
  transform: translateY(-10px);
  opacity: 0;
}
</style>
