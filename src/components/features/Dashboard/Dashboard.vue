<script setup>
import { ref, computed, onMounted, onUnmounted, defineAsyncComponent } from 'vue';
import { extractNodeName } from '../../../lib/utils.js';
import { useToastStore } from '../../../stores/toast.js';
import { useUIStore } from '../../../stores/ui.js';
import { useDataStore } from '../../../stores/useDataStore.js'; // Added
import { useSubscriptions } from '../../../composables/useSubscriptions.js';
import { useManualNodes } from '../../../composables/useManualNodes.js';
import { useProfiles } from '../../../composables/useProfiles.js';
import { storeToRefs } from 'pinia'; // Added
import { fetchTrafficHistory, recordTrafficSnapshot, fetchRegionDistribution } from '../../../lib/api.js';
import { isCloudSubscription, isLocalReportSubscription } from '../../../lib/subscription-source.js';

// --- Component Imports ---
import RightPanel from '../../profiles/RightPanel.vue';
import ProfilePanel from '../../profiles/ProfilePanel.vue';
import SubscriptionPanel from '../../subscriptions/SubscriptionPanel.vue';
import ManualNodePanel from '../../nodes/ManualNodePanel.vue';
import Modal from '../../forms/Modal.vue';
import SkeletonLoader from '../../ui/SkeletonLoader.vue';
import StatusIndicator from '../../ui/StatusIndicator.vue';
import Overview from './Overview.vue';

const SettingsModal = defineAsyncComponent(() => import('../../modals/SettingsModal.vue'));
const BulkImportModal = defineAsyncComponent(() => import('../../modals/BulkImportModal.vue'));
const ProfileModal = defineAsyncComponent(() => import('../../modals/ProfileModal.vue'));
const SubscriptionImportModal = defineAsyncComponent(() => import('../../modals/SubscriptionImportModal.vue'));
const NodePreviewModal = defineAsyncComponent(() => import('../../modals/NodePreview/NodePreviewModal.vue'));

// --- 基礎 Props 和狀態 ---
const props = defineProps({ data: Object });
const { showToast } = useToastStore();
const uiStore = useUIStore();
const dataStore = useDataStore();
const { settings, isDirty, isLoading } = storeToRefs(dataStore); // Use store refs
const config = settings; // Compatibility alias for template
const { clearDirty } = dataStore; // Don't destructure markDirty directly
console.log('Dashboard: setup running');

const saveState = ref('idle');
// 侧边栏分类导航
const NAV_ITEMS = [
    { key: 'overview', label: '数据概览', desc: '流量与图表' },
    { key: 'analysis', label: '流量分析', desc: '排行 · 环比 · 速率' },
    { key: 'subscriptions', label: '机场订阅', desc: '订阅增删与刷新' },
    { key: 'nodes', label: '手动节点', desc: '单节点管理' },
    { key: 'profiles', label: '订阅组', desc: '组合与生成链接' },
];
const activeView = ref(localStorage.getItem('misubActiveView') || 'overview');
const THEME_COLORS = [
    { key: 'mint', label: '薄荷青', dot: '#14b8a6' },
    { key: 'sakura', label: '樱花粉', dot: '#f43f5e' },
    { key: 'mist', label: '雾蓝', dot: '#0ea5e9' },
    { key: 'tea', label: '奶茶棕', dot: '#d97706' },
    { key: 'grape', label: '深空紫', dot: '#8b5cf6' },
];
const themeColor = ref(localStorage.getItem('misubThemeColor') || 'mint');
const setThemeColor = (key) => {
    themeColor.value = key;
    if (key === 'mint') {
        delete document.documentElement.dataset.themeColor;
        localStorage.removeItem('misubThemeColor');
    } else {
        document.documentElement.dataset.themeColor = key;
        localStorage.setItem('misubThemeColor', key);
    }
};
const setActiveView = (key) => {
    activeView.value = key;
    localStorage.setItem('misubActiveView', key);
};
const trafficHistory = ref([]);
const periodUsage = ref(null);
const regionDistribution = ref(null);
const lastUpdated = ref(null);
const isRefreshing = ref(false);

// Wrapper for markDirty to also reset saveState
const markDirty = () => {
    dataStore.markDirty();
    saveState.value = 'idle';
};

// --- 將狀態和邏輯委託給 Composables ---
// Composables now use global store, so we don't pass refs
// --- UI State ---
const isSortingSubs = ref(false);
const isSortingNodes = ref(false);
const manualNodeViewMode = ref('card');

const {
  subscriptions, subsCurrentPage, subsTotalPages, paginatedSubscriptions,
  subsItemsPerPage, subsPageSizeOptions, setSubsItemsPerPage,
  changeSubsPage, addSubscription, updateSubscription, deleteSubscription, deleteAllSubscriptions,
  addSubscriptionsFromBulk, handleUpdateNodeCount, batchUpdateAllSubscriptions, startAutoUpdate, stopAutoUpdate,
  reorderSubscriptions, refreshAllSilent, sortMode, setSortMode,
} = useSubscriptions(markDirty);
const cloudSubscriptions = computed(() => subscriptions.value.filter(isCloudSubscription));

const {
  manualNodes, manualNodesCurrentPage, manualNodesTotalPages, paginatedManualNodes, searchTerm,
  changeManualNodesPage, addNode, updateNode, deleteNode, deleteAllNodes,
  addNodesFromBulk, autoSortNodes, deduplicateNodes,
  reorderManualNodes, 
} = useManualNodes(markDirty);

const {
  profiles, editingProfile, isNewProfile, showProfileModal, showDeleteProfilesModal,
  initializeProfiles, handleProfileToggle, handleAddProfile, handleEditProfile,
  handleSaveProfile, handleDeleteProfile, handleDeleteAllProfiles, copyProfileLink,
  cleanupSubscriptions, cleanupNodes, cleanupAllSubscriptions, cleanupAllNodes,
} = useProfiles(markDirty);
// --- UI State ---

const editingSubscription = ref(null);
const isNewSubscription = ref(false);
const showSubModal = ref(false);
const editingNode = ref(null);
const isNewNode = ref(false);
const showNodeModal = ref(false);
const showBulkImportModal = ref(false);
const showDeleteSubsModal = ref(false);
const showDeleteNodesModal = ref(false);
const showSubscriptionImportModal = ref(false);

// 节点预览相关状态
const showNodePreviewModal = ref(false);
const previewSubscriptionId = ref(null);
const previewProfileId = ref(null);
const previewSubscriptionName = ref('');
const previewSubscriptionUrl = ref('');
const previewProfileName = ref('');
const previewProfileName_ = ref(''); // fix potential unused var or re-usage

// 记录今日流量快照（趋势图数据，含各订阅明细）
const recordTodaySnapshot = async () => {
    const REASONABLE_LIMIT = 10 * 1024 ** 5;
    let totalUsed = 0, total = 0;
    const subsSnapshot = {};
    for (const sub of subscriptions.value) {
        const info = sub.userInfo;
        if (sub.enabled && info && info.total > 0 && info.total < REASONABLE_LIMIT) {
            const used = (info.upload || 0) + (info.download || 0);
            totalUsed += used;
            total += info.total;
            subsSnapshot[sub.id] = { name: sub.name || '', used, total: info.total };
        }
    }
    if (total > 0) {
        const result = await recordTrafficSnapshot({
            totalUsed, total, remaining: Math.max(0, total - totalUsed), subs: subsSnapshot
        });
        if (result) {
            trafficHistory.value = result.history;
            periodUsage.value = result.periodUsage;
        }
    }
};

// --- 初始化與生命週期 ---
const initializeState = async () => {
    console.log('Dashboard: initializeState started');
    try {
        await dataStore.fetchData();
        console.log('Dashboard: fetchData completed', { 
            subs: subscriptions.value?.length, 
            nodes: manualNodes.value?.length 
        });
        clearDirty();
        // 拉取流量历史，并静默刷新一遍最新流量/节点数（5 分钟内打开过则跳过）
        const trafficData = await fetchTrafficHistory();
        trafficHistory.value = trafficData.history;
        periodUsage.value = trafficData.periodUsage;
        fetchRegionDistribution().then((data) => { regionDistribution.value = data; });
        const lastAuto = Number(localStorage.getItem('misub_last_auto_refresh') || 0);
        if (Date.now() - lastAuto > 5 * 60 * 1000) {
            isRefreshing.value = true;
            try {
                await refreshAllSilent();
                localStorage.setItem('misub_last_auto_refresh', String(Date.now()));
                lastUpdated.value = Date.now();
                await recordTodaySnapshot();
            } finally {
                isRefreshing.value = false;
            }
        }
    } catch (e) {
        console.error('Dashboard: initializeState error', e);
    }
};

const handleBeforeUnload = (event) => {
  if (isDirty.value) {
    event.preventDefault();
    event.returnValue = '您有未保存的更改，確定要离开嗎？';
  }
};

let lastDataFetchAt = 0;
const refreshDataWhenVisible = async () => {
  if (document.visibilityState !== 'visible' || isDirty.value) return;
  if (Date.now() - lastDataFetchAt < 30 * 1000) return;
  lastDataFetchAt = Date.now();
  try {
    await dataStore.fetchData();
    const trafficData = await fetchTrafficHistory();
    trafficHistory.value = trafficData.history;
    periodUsage.value = trafficData.periodUsage;
  } catch {
    // 切回页面时刷新失败不打断使用，下一次可见时再试
  }
};

let foregroundRefreshTimer = null;

onMounted(() => {
  lastDataFetchAt = Date.now();
  // 页面开着时每 20 分钟自动重新读后台数据，与本地上报同节奏
  foregroundRefreshTimer = setInterval(refreshDataWhenVisible, 20 * 60 * 1000);
  initializeState();
  window.addEventListener('beforeunload', handleBeforeUnload);
  document.addEventListener('visibilitychange', refreshDataWhenVisible);
  window.addEventListener('focus', refreshDataWhenVisible);
  const savedViewMode = localStorage.getItem('manualNodeViewMode');
  if (savedViewMode) {
    manualNodeViewMode.value = savedViewMode;
  }
  // 启动订阅自动更新定时器（每30分钟）
  startAutoUpdate();
});

onUnmounted(() => {
  if (foregroundRefreshTimer) clearInterval(foregroundRefreshTimer);
  window.removeEventListener('beforeunload', handleBeforeUnload);
  document.removeEventListener('visibilitychange', refreshDataWhenVisible);
  window.removeEventListener('focus', refreshDataWhenVisible);
  // 停止订阅自动更新定时器
  stopAutoUpdate();
});

const setViewMode = (mode) => {
  manualNodeViewMode.value = mode;
  localStorage.setItem('manualNodeViewMode', mode);
};

// --- 其他 JS 逻辑 (省略) ---
const handleDiscard = () => {
  initializeState();
  showToast('已放弃所有未保存的更改');
};

const handleSave = async () => {
  saveState.value = 'saving';
  
  try {
     await dataStore.saveData();
     
     saveState.value = 'success';
     
     if (isSortingNodes.value) isSortingNodes.value = false;
     
     setTimeout(() => { saveState.value = 'idle'; }, 1500);

  } catch (error) {
     saveState.value = 'idle';
  }
};


const handleDeleteSubscriptionWithCleanup = (subId) => {
  deleteSubscription(subId);
  cleanupSubscriptions(subId);
};
const handleDeleteNodeWithCleanup = (nodeId) => {
  deleteNode(nodeId);
  cleanupNodes(nodeId);
};
const handleDeleteAllSubscriptionsWithCleanup = () => {
  deleteAllSubscriptions();
  cleanupAllSubscriptions();
  showDeleteSubsModal.value = false;
};
const handleDeleteAllNodesWithCleanup = () => {
  deleteAllNodes();
  cleanupAllNodes();
  showDeleteNodesModal.value = false;
};
const handleAutoSortNodes = () => {
  autoSortNodes();
  showToast('已按地区排序，请手动保存', 'success');
};

const handleDeduplicateNodes = () => {
    deduplicateNodes();
    showToast('已完成去重，请手动保存', 'success');
};

// 节点预览处理函数
const handlePreviewSubscription = (subscriptionId) => {
  const subscription = subscriptions.value.find(s => s.id === subscriptionId);
  if (subscription && isLocalReportSubscription(subscription)) {
    showToast('本地上报订阅只统计流量，不在 MiSub 预览节点', 'info');
    return;
  }
  if (subscription) {
    previewSubscriptionId.value = subscriptionId;
    previewSubscriptionName.value = subscription.name || '未命名订阅';
    previewSubscriptionUrl.value = subscription.url;
    previewProfileId.value = null;
    previewProfileName.value = '';
    showNodePreviewModal.value = true;
  }
};

const handlePreviewProfile = (profileId) => {
  const profile = profiles.value.find(p => p.id === profileId || p.customId === profileId);
  if (profile) {
    previewProfileId.value = profileId;
    previewProfileName.value = profile.name;
    previewSubscriptionId.value = null;
    previewSubscriptionName.value = '';
    previewSubscriptionUrl.value = '';
    showNodePreviewModal.value = true;
  }
};

const handleProfileReorder = (fromIndex, toIndex) => {
  // 使用 splice 方法保持响应性,而不是直接赋值
  const [item] = profiles.value.splice(fromIndex, 1);
  profiles.value.splice(toIndex, 0, item);
  markDirty();
};

// --- Backup & Restore ---
const exportBackup = () => {
  try {
    const backupData = {
      subscriptions: subscriptions.value,
      manualNodes: manualNodes.value,
      profiles: profiles.value,
    };

    const jsonString = JSON.stringify(backupData, null, 2);
    const blob = new Blob([jsonString], { type: 'application/json' });
    const url = URL.createObjectURL(blob);

    const a = document.createElement('a');
    a.href = url;
    const timestamp = new Date().toISOString().slice(0, 19).replace('T', '_').replace(/:/g, '-');
    a.download = `misub-backup-${timestamp}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);

    showToast('备份已成功导出', 'success');
  } catch (error) {
    console.error('Backup export failed:', error);
    showToast('备份导出失败', 'error');
  }
};

const importBackup = () => {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = 'application/json';

  input.onchange = (event) => {
    const file = event.target.files[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = (e) => {
      try {
        const data = JSON.parse(e.target.result);
        if (!data || !Array.isArray(data.subscriptions) || !Array.isArray(data.manualNodes) || !Array.isArray(data.profiles)) {
          throw new Error('无效的备份文件格式');
        }

        if (confirm('这将覆盖您当前的所有数据（需要手动保存后生效），确定要从备份中恢复吗？')) {
          // Merge subscriptions and manual nodes as they are stored together in the backend/store
          const mergedSubscriptions = [...data.subscriptions, ...data.manualNodes];
          dataStore.overwriteSubscriptions(mergedSubscriptions);
          dataStore.overwriteProfiles(data.profiles);
          markDirty();
          showToast('数据已从备份恢复，请点击“保存更改”以持久化', 'success');
          uiStore.hide(); // Close settings modal after import
        }
      } catch (error) {
        console.error('Backup import failed:', error);
        showToast(`备份导入失败: ${error.message}`, 'error');
      }
    };
    reader.readAsText(file);
  };
  input.click();
};
const handleBulkImport = (importText) => {
  if (!importText) return;
  const lines = importText.split('\n').map(line => line.trim()).filter(Boolean);
  const newSubs = [], newNodes = [];
  for (const line of lines) {
      const newItem = { id: crypto.randomUUID(), name: extractNodeName(line) || '未命名', url: line, enabled: true, status: 'unchecked' };
      if (/^https?:\/\//.test(line)) {
          newSubs.push(newItem);
      } else if (/^(ss|ssr|vmess|vless|trojan|hysteria2?|hy|hy2|tuic|anytls|socks5):\/\//.test(line)) {
          newNodes.push(newItem);
      }
  }
  if (newSubs.length > 0) addSubscriptionsFromBulk(newSubs);
  if (newNodes.length > 0) addNodesFromBulk(newNodes);
  showToast(`成功导入 ${newSubs.length} 条订阅和 ${newNodes.length} 个手动节点，请点击保存`, 'success');
};
const createReportKey = () => {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  return [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
};
const handleAddSubscription = () => {
  isNewSubscription.value = true;
  editingSubscription.value = {
    name: '',
    url: '',
    enabled: true,
    exclude: '',
    sourceType: 'cloud',
    localProviderName: '',
    reportKey: createReportKey(),
  };
  showSubModal.value = true;
};
const handleEditSubscription = (subId) => {
  const sub = subscriptions.value.find(s => s.id === subId);
  if (sub) {
    isNewSubscription.value = false;
    editingSubscription.value = {
      ...sub,
      sourceType: isLocalReportSubscription(sub) ? 'local' : 'cloud',
      localProviderName: sub.localProviderName || '',
      reportKey: sub.reportKey || createReportKey(),
    };
    showSubModal.value = true;
  }
};
const handleSaveSubscription = () => {
  if (!editingSubscription.value) return;
  const draft = { ...editingSubscription.value };
  if (draft.sourceType === 'local') {
    if (!draft.name?.trim()) { showToast('本地上报订阅请填写名称', 'error'); return; }
    if (!draft.localProviderName?.trim()) { showToast('请填写 mihomo provider 名称', 'error'); return; }
    draft.reportKey = draft.reportKey || createReportKey();
    draft.url = `local://report/${draft.reportKey}`;
    draft.exclude = '';
  } else {
    draft.sourceType = 'cloud';
    if (!draft.url) { showToast('订阅链接不能为空', 'error'); return; }
    if (!/^https?:\/\//.test(draft.url)) { showToast('请输入有效的 http:// 或 https:// 订阅链接', 'error'); return; }
    delete draft.reportKey;
    delete draft.localProviderName;
    delete draft.lastLocalReportAt;
    delete draft.providerUpdatedAt;
  }

  if (isNewSubscription.value) {
    addSubscription({ ...draft, id: crypto.randomUUID(), nodeCount: draft.nodeCount || 0 });
  } else {
    updateSubscription(draft);
  }
  showSubModal.value = false;
};
const copyReportKey = async () => {
  const key = editingSubscription.value?.reportKey;
  if (!key) return;
  try {
    await navigator.clipboard.writeText(key);
    showToast('上报标识已复制', 'success');
  } catch {
    showToast('复制失败，请长按上报标识手动复制', 'warning');
  }
};
const handleAddNode = () => {
  isNewNode.value = true;
  editingNode.value = { id: crypto.randomUUID(), name: '', url: '', enabled: true };
  showNodeModal.value = true;
};
const handleEditNode = (nodeId) => {
  const node = manualNodes.value.find(n => n.id === nodeId);
  if (node) {
    isNewNode.value = false;
    editingNode.value = { ...node };
    showNodeModal.value = true;
  }
};
const handleNodeUrlInput = (event) => {
  if (!editingNode.value) return;
  const newUrl = event.target.value;
  if (newUrl && !editingNode.value.name) {
    editingNode.value.name = extractNodeName(newUrl);
  }
};
const handleSaveNode = () => {
    if (!editingNode.value || !editingNode.value.url) { showToast('节点链接不能为空', 'error'); return; }
    if (isNewNode.value) {
        addNode(editingNode.value);
    } else {
        updateNode(editingNode.value);
    }
    showNodeModal.value = false;
};

</script>

<template>

  <div v-if="isLoading" class="w-full max-w-(--breakpoint-xl) mx-auto p-4 sm:p-6 lg:p-8">
    <SkeletonLoader type="dashboard" />
  </div>
  <div v-else class="mx-auto flex w-full max-w-(--breakpoint-xl) flex-col gap-4 px-4 py-5 sm:px-6 sm:py-7 lg:flex-row lg:gap-8 lg:px-8">
    <!-- 侧边栏分类导航 -->
    <aside class="sticky top-0 z-30 -mx-4 shrink-0 bg-[#eef7f5]/85 px-4 py-2 backdrop-blur dark:bg-gray-950/80 sm:-mx-6 sm:px-6 lg:static lg:mx-0 lg:w-52 lg:bg-transparent lg:p-0 lg:backdrop-blur-none dark:lg:bg-transparent">
      <nav class="flex gap-1.5 overflow-x-auto pb-1 lg:sticky lg:top-8 lg:flex-col lg:overflow-visible lg:rounded-3xl lg:bg-white/80 lg:p-2 lg:ring-1 lg:ring-black/5 lg:dark:bg-gray-900/70 lg:dark:ring-white/5 [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        <button
          v-for="item in NAV_ITEMS"
          :key="item.key"
          class="shrink-0 rounded-full px-4 py-2.5 text-left transition-colors lg:rounded-2xl lg:px-4 lg:py-3"
          :class="activeView === item.key
            ? 'bg-teal-600 text-white lg:bg-teal-50 lg:text-teal-700 lg:dark:bg-teal-500/15 lg:dark:text-teal-300'
            : 'bg-white/80 text-gray-600 ring-1 ring-black/5 hover:bg-white dark:bg-gray-900/70 dark:text-gray-300 dark:ring-white/5 lg:bg-transparent lg:ring-0 lg:hover:bg-gray-50 lg:dark:hover:bg-white/5'"
          @click="setActiveView(item.key)"
        >
          <span class="block text-sm font-semibold">{{ item.label }}</span>
          <span class="mt-0.5 hidden text-xs lg:block" :class="activeView === item.key ? 'text-teal-600 dark:text-teal-400' : 'text-gray-500 dark:text-gray-400'">{{ item.desc }}</span>
        </button>
        <button
          class="shrink-0 rounded-full px-4 py-2 text-left text-sm font-medium text-teal-700 ring-1 ring-teal-600/30 transition-colors hover:bg-teal-50 dark:text-teal-300 lg:mt-2 lg:rounded-2xl lg:px-4 lg:py-3 lg:ring-0 lg:hover:bg-teal-50 lg:dark:hover:bg-teal-500/10"
          @click="showBulkImportModal = true"
        >批量导入</button>
        <div class="flex shrink-0 items-center gap-2 px-2 lg:mt-3 lg:border-t lg:border-gray-100 lg:px-3 lg:pt-3 lg:dark:border-white/5">
          <span class="hidden text-xs text-gray-400 lg:block">主题色</span>
          <button
            v-for="color in THEME_COLORS"
            :key="color.key"
            class="h-5 w-5 shrink-0 rounded-full transition-transform hover:scale-110"
            :class="themeColor === color.key ? 'ring-2 ring-gray-400 ring-offset-2 dark:ring-offset-gray-900' : ''"
            :style="{ backgroundColor: color.dot }"
            :title="color.label"
            @click="setThemeColor(color.key)"
          ></button>
        </div>
      </nav>
    </aside>

    <div class="min-w-0 flex-1">
    <!-- Header -->
    <div class="mb-5 flex items-center justify-between sm:mb-6">
      <h1 class="text-[26px] font-bold tracking-tight text-gray-900 dark:text-white sm:text-3xl">{{ NAV_ITEMS.find(i => i.key === activeView)?.label }}</h1>
    </div>

    <!-- 数据总览：总流量 / 关键数字 / 图表 -->
    <Overview
      v-show="activeView === 'overview' || activeView === 'analysis'"
      :page="activeView === 'analysis' ? 'analysis' : 'home'"
      :subscriptions="subscriptions"
      :manual-node-count="manualNodes.length"
      :profile-count="profiles.length"
      :history="trafficHistory"
      :period-usage="periodUsage"
      :last-updated="lastUpdated"
      :is-refreshing="isRefreshing"
    />

    <!-- Dirty State Banner -->
    <Transition name="slide-fade">
      <div v-if="isDirty || saveState === 'success'" 
           class="p-3 mb-6 rounded-lg ring-1 ring-inset flex items-center justify-between transition-colors duration-300"
           :class="saveState === 'success' ? 'bg-teal-500/10 ring-teal-500/20' : 'bg-indigo-600/10 dark:bg-indigo-500/20 ring-indigo-600/20'">
        <p class="text-sm font-medium transition-colors duration-300" 
           :class="saveState === 'success' ? 'text-teal-800 dark:text-teal-200' : 'text-indigo-800 dark:text-indigo-200'">
          {{ saveState === 'success' ? '保存成功' : '您有未保存的更改' }}
        </p>
        <div class="flex items-center gap-3">
          <button v-if="saveState !== 'success'" @click="handleDiscard" class="text-sm font-medium text-gray-700 dark:text-gray-300 hover:text-gray-900 dark:hover:text-white transition-colors">放弃更改</button>
          <button @click.prevent="handleSave" :disabled="saveState !== 'idle'" class="px-5 py-2 text-sm text-white font-semibold rounded-lg shadow-xs flex items-center justify-center transition-all duration-300 w-28" :class="{'bg-indigo-600 hover:bg-indigo-700': saveState === 'idle', 'bg-gray-500 cursor-not-allowed': saveState === 'saving', 'bg-teal-500 cursor-not-allowed': saveState === 'success' }">
            <div v-if="saveState === 'saving'" class="flex items-center">
              <StatusIndicator status="loading" size="sm" class="mr-2" />
              <span>保存中...</span>
            </div>
            <div v-else-if="saveState === 'success'" class="flex items-center">
              <StatusIndicator status="success" size="sm" class="mr-2" />
              <span>已保存</span>
            </div>
            <span v-else>保存更改</span>
          </button>
        </div>
      </div>
    </Transition>

    <!-- 机场订阅 -->
    <div v-show="activeView === 'subscriptions'">
        <SubscriptionPanel
          :subscriptions="subscriptions"
          :paginated-subscriptions="paginatedSubscriptions"
          :current-page="subsCurrentPage"
          :total-pages="subsTotalPages"
          :items-per-page="subsItemsPerPage"
          :page-size-options="subsPageSizeOptions"
          :is-sorting="isSortingSubs"
          :sort-mode="sortMode"
          :history="trafficHistory"
          :region-distribution="regionDistribution"
          @update-sort="setSortMode"
          @update-page-size="setSubsItemsPerPage"
          @add="handleAddSubscription"
          @delete="handleDeleteSubscriptionWithCleanup"
          @change-page="changeSubsPage"
          @update-node-count="handleUpdateNodeCount"
          @refresh-all="batchUpdateAllSubscriptions"
          @edit="handleEditSubscription"
          @toggle-sort="isSortingSubs = !isSortingSubs"
          @mark-dirty="markDirty"
          @delete-all="showDeleteSubsModal = true"
          @preview="handlePreviewSubscription"
          @reorder="reorderSubscriptions"
        />

    </div>

    <!-- 手动节点 -->
    <div v-show="activeView === 'nodes'">
        <ManualNodePanel
          :manual-nodes="manualNodes"
          :paginated-manual-nodes="paginatedManualNodes"
          :current-page="manualNodesCurrentPage"
          :total-pages="manualNodesTotalPages"
          :is-sorting="isSortingNodes"
          :search-term="searchTerm"
          :view-mode="manualNodeViewMode"
          @add="handleAddNode"
          @delete="handleDeleteNodeWithCleanup"
          @edit="handleEditNode"
          @change-page="changeManualNodesPage"
          @update:search-term="newVal => searchTerm.value = newVal"
          @update:view-mode="setViewMode"
          @toggle-sort="isSortingNodes = !isSortingNodes"
          @mark-dirty="markDirty"
          @auto-sort="handleAutoSortNodes"
          @deduplicate="handleDeduplicateNodes"
          @import="showSubscriptionImportModal = true"
          @delete-all="showDeleteNodesModal = true"
          @reorder="reorderManualNodes"
        />
    </div>

    <!-- 订阅组与生成链接 -->
    <div v-show="activeView === 'profiles'" class="grid grid-cols-1 items-start gap-4 sm:gap-6 xl:grid-cols-2">
        <ProfilePanel 
          :profiles="profiles"
          @add="handleAddProfile"
          @edit="handleEditProfile"
          @delete="handleDeleteProfile"
          @deleteAll="showDeleteProfilesModal = true"
          @toggle="handleProfileToggle"
          @copyLink="copyProfileLink"
          @preview="handlePreviewProfile"
          @reorder="handleProfileReorder"
        />
        <RightPanel :config="config" :profiles="profiles" />
    </div>
    </div>
  </div>

  <BulkImportModal v-model:show="showBulkImportModal" @import="handleBulkImport" />
  <Modal v-model:show="showDeleteSubsModal" @confirm="handleDeleteAllSubscriptionsWithCleanup"><template #title><h3 class="text-lg font-bold text-red-500">确认清空订阅</h3></template><template #body><p class="text-sm text-gray-400">您确定要删除所有**订阅**吗？此操作将标记为待保存，不会影响手动节点。</p></template></Modal>
  <Modal v-model:show="showDeleteNodesModal" @confirm="handleDeleteAllNodesWithCleanup"><template #title><h3 class="text-lg font-bold text-red-500">确认清空节点</h3></template><template #body><p class="text-sm text-gray-400">您确定要删除所有**手动节点**吗？此操作将标记为待保存，不会影响订阅。</p></template></Modal>
  <Modal v-model:show="showDeleteProfilesModal" @confirm="handleDeleteAllProfiles"><template #title><h3 class="text-lg font-bold text-red-500">确认清空订阅组</h3></template><template #body><p class="text-sm text-gray-400">您确定要删除所有**订阅组**吗？此操作不可逆。</p></template></Modal>
  
  <ProfileModal v-if="showProfileModal" v-model:show="showProfileModal" :profile="editingProfile" :is-new="isNewProfile" :all-subscriptions="cloudSubscriptions" :all-manual-nodes="manualNodes" @save="handleSaveProfile" size="2xl" />
  
  <Modal v-if="editingNode" v-model:show="showNodeModal" @confirm="handleSaveNode">
    <template #title><h3 class="text-lg font-bold text-gray-800 dark:text-white">{{ isNewNode ? '新增手动节点' : '编辑手动节点' }}</h3></template>
    <template #body>
      <div class="space-y-4">
        <div><label for="node-name" class="block text-sm font-medium text-gray-700 dark:text-gray-300">节点名称</label><input type="text" id="node-name" v-model="editingNode.name" placeholder="（可选）不填将自动获取" class="mt-1 block w-full px-3 py-2 bg-white dark:bg-gray-800 border border-gray-300 dark:border-gray-600 rounded-md shadow-xs focus:outline-hidden focus:ring-indigo-500 focus:border-indigo-500 sm:text-sm dark:text-white"></div>
        <div><label for="node-url" class="block text-sm font-medium text-gray-700 dark:text-gray-300">节点链接</label><textarea id="node-url" v-model="editingNode.url" @input="handleNodeUrlInput" rows="4" class="mt-1 block w-full px-3 py-2 bg-white dark:bg-gray-800 border border-gray-300 dark:border-gray-600 rounded-md shadow-xs focus:outline-hidden focus:ring-indigo-500 focus:border-indigo-500 sm:text-sm font-mono dark:text-white"></textarea></div>
      </div>
    </template>
  </Modal>

  <Modal v-if="editingSubscription" v-model:show="showSubModal" @confirm="handleSaveSubscription">
    <template #title><h3 class="text-lg font-bold text-gray-800 dark:text-white">{{ isNewSubscription ? '新增订阅' : '编辑订阅' }}</h3></template>
    <template #body>
      <div class="space-y-4">
        <div>
          <label for="sub-edit-source" class="block text-sm font-medium text-gray-700 dark:text-gray-300">更新方式</label>
          <select id="sub-edit-source" v-model="editingSubscription.sourceType" class="mt-1 block w-full px-3 py-2 bg-white dark:bg-gray-800 border border-gray-300 dark:border-gray-600 rounded-md shadow-xs focus:outline-hidden focus:ring-indigo-500 focus:border-indigo-500 sm:text-sm dark:text-white">
            <option value="cloud">云端拉取（MiSub 直接更新）</option>
            <option value="local">本地代理上报（软路由更新后上报）</option>
          </select>
          <p class="text-xs text-gray-400 mt-1">本地上报适合只能通过本地代理或直连更新、Cloudflare 拉取会被拒绝的订阅。MiSub 不保存这类订阅链接。</p>
        </div>
        <div><label for="sub-edit-name" class="block text-sm font-medium text-gray-700 dark:text-gray-300">订阅名称</label><input type="text" id="sub-edit-name" v-model="editingSubscription.name" :placeholder="editingSubscription.sourceType === 'local' ? '例如：宁宁' : '（可选）不填将自动获取'" class="mt-1 block w-full px-3 py-2 bg-white dark:bg-gray-800 border border-gray-300 dark:border-gray-600 rounded-md shadow-xs focus:outline-hidden focus:ring-indigo-500 focus:border-indigo-500 sm:text-sm dark:text-white"></div>
        <template v-if="editingSubscription.sourceType === 'local'">
          <div>
            <label for="sub-edit-provider" class="block text-sm font-medium text-gray-700 dark:text-gray-300">mihomo provider 名称</label>
            <input type="text" id="sub-edit-provider" v-model="editingSubscription.localProviderName" placeholder="例如：Sub-store-7" class="mt-1 block w-full px-3 py-2 bg-white dark:bg-gray-800 border border-gray-300 dark:border-gray-600 rounded-md shadow-xs focus:outline-hidden focus:ring-indigo-500 focus:border-indigo-500 sm:text-sm font-mono dark:text-white">
            <p class="text-xs text-gray-400 mt-1">填写软路由 mihomo 配置里 proxy-providers 下的名称，插件按这个名称读取流量。</p>
          </div>
          <div>
            <label for="sub-edit-report-key" class="block text-sm font-medium text-gray-700 dark:text-gray-300">上报标识</label>
            <div class="mt-1 flex gap-2">
              <input type="text" id="sub-edit-report-key" v-model="editingSubscription.reportKey" readonly class="min-w-0 flex-1 px-3 py-2 bg-gray-50 dark:bg-gray-900 border border-gray-300 dark:border-gray-600 rounded-md shadow-xs sm:text-sm font-mono dark:text-white">
              <button type="button" @click="copyReportKey" class="shrink-0 rounded-md bg-teal-600 px-3 py-2 text-sm font-medium text-white hover:bg-teal-700">复制</button>
            </div>
            <p class="text-xs text-gray-400 mt-1">把这个标识填到软路由上报插件对应 provider 旁边。保存 MiSub 后，插件上报的流量才会落到这张卡片。</p>
          </div>
        </template>
        <template v-else>
          <div><label for="sub-edit-url" class="block text-sm font-medium text-gray-700 dark:text-gray-300">订阅链接</label><input type="text" id="sub-edit-url" v-model="editingSubscription.url" placeholder="https://..." class="mt-1 block w-full px-3 py-2 bg-white dark:bg-gray-800 border border-gray-300 dark:border-gray-600 rounded-md shadow-xs focus:outline-hidden focus:ring-indigo-500 focus:border-indigo-500 sm:text-sm font-mono dark:text-white"></div>
          <div>
            <label for="sub-edit-exclude" class="block text-sm font-medium text-gray-700 dark:text-gray-300">包含/排除节点</label>
            <textarea
              id="sub-edit-exclude"
              v-model="editingSubscription.exclude"
              placeholder="[排除模式 (默认)]&#10;proto:vless,trojan&#10;(过期|官网)&#10;---&#10;[包含模式 (只保留匹配项)]&#10;keep:(香港|HK)&#10;keep:proto:ss"
              rows="5"
              class="mt-1 block w-full px-3 py-2 bg-white dark:bg-gray-800 border border-gray-300 dark:border-gray-600 rounded-md shadow-xs focus:outline-hidden focus:ring-indigo-500 focus:border-indigo-500 sm:text-sm font-mono dark:text-white">
            </textarea>
            <p class="text-xs text-gray-400 mt-1">每行一条规则。使用 `keep:` 切换为白名单模式。</p>
          </div>
        </template>
      </div>
    </template>
  </Modal>
  
  <SettingsModal 
    v-model:show="uiStore.isSettingsModalVisible" 
    :export-backup="exportBackup"
    :import-backup="importBackup"
  />
  <SubscriptionImportModal :show="showSubscriptionImportModal" @update:show="showSubscriptionImportModal = $event" :add-nodes-from-bulk="addNodesFromBulk" />

  <!-- 节点预览模态窗口 -->
  <NodePreviewModal
    :show="showNodePreviewModal"
    :subscription-id="previewSubscriptionId"
    :subscription-name="previewSubscriptionName"
    :subscription-url="previewSubscriptionUrl"
    :profile-id="previewProfileId"
    :profile-name="previewProfileName"
    @update:show="showNodePreviewModal = $event"
  />
</template>

<style scoped>
.slide-fade-enter-active, .slide-fade-leave-active { transition: all 0.3s ease-out; }
.slide-fade-enter-from,
.slide-fade-leave-to {
  transform: translateY(-20px);
  opacity: 0;
}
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
