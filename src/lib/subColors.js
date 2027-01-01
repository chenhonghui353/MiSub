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

// 卡片头像首字：取名字里第一个字母/数字/汉字，英文大写；全是符号时用「订」
export const subAvatarInitial = (name) => {
  const match = String(name || '').match(/[A-Za-z0-9\u4e00-\u9fff]/);
  return match ? match[0].toUpperCase() : '订';
};

// 头像渐变：设了专属色就用专属色（与排行/分线同色），没设用主题色渐变
// （--color-teal-* 随五套主题色切换），不另起一套颜色。
export const subAvatarGradient = (customColor) => (customColor
  ? `linear-gradient(135deg, color-mix(in srgb, ${customColor} 72%, white), ${customColor})`
  : 'linear-gradient(135deg, var(--color-teal-400), var(--color-teal-600))');
