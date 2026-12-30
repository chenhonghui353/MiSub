import { ref } from 'vue';

// 机场专属颜色：存 localStorage（零额度，换设备需重设）。
// 用共享 ref 让卡片里选的颜色立刻同步到概览的排行/使用率/分线。
export const SUB_COLOR_PALETTE = [
  { key: 'teal', label: '青绿', value: '#0f766e' },
  { key: 'emerald', label: '翠绿', value: '#059669' },
  { key: 'sky', label: '天蓝', value: '#0284c7' },
  { key: 'indigo', label: '靛蓝', value: '#6366f1' },
  { key: 'violet', label: '紫罗兰', value: '#8b5cf6' },
  { key: 'rose', label: '玫红', value: '#e11d48' },
  { key: 'amber', label: '琥珀', value: '#d97706' },
  { key: 'slate', label: '灰蓝', value: '#64748b' },
];

const STORAGE_KEY = 'misubSubColors';
const VALID = new Set(SUB_COLOR_PALETTE.map((c) => c.value));

const load = () => {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
    if (!saved || typeof saved !== 'object') return {};
    return Object.fromEntries(
      Object.entries(saved).filter(([, v]) => VALID.has(v)),
    );
  } catch {
    return {};
  }
};

export const subColorState = ref(load());

export const subColorKey = (sub) => String(sub?.id || sub?.name || '');

// 未选过颜色时返回 fallback（保持原默认配色不变）
export const getSubColor = (subOrId, fallback = null) => {
  const key = typeof subOrId === 'object' && subOrId !== null
    ? subColorKey(subOrId)
    : String(subOrId || '');
  return subColorState.value[key] || fallback;
};

const persist = () => localStorage.setItem(STORAGE_KEY, JSON.stringify(subColorState.value));

export const setSubColor = (sub, color) => {
  const key = subColorKey(sub);
  if (!key || !VALID.has(color)) return;
  subColorState.value = { ...subColorState.value, [key]: color };
  persist();
};

export const resetSubColor = (sub) => {
  const key = subColorKey(sub);
  if (!key || !(key in subColorState.value)) return;
  const next = { ...subColorState.value };
  delete next[key];
  subColorState.value = next;
  persist();
};
