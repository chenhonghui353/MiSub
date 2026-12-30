// 标签页标题显示总剩余：剩余 18.049 TB · MiSub（1024 进制、三位小数）
export function formatBytesForTitle(bytes) {
  if (!bytes || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
  let i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  let value = bytes / 1024 ** i;
  if (value >= 999.9995 && i < units.length - 1) { value /= 1024; i += 1; }
  return i === 0 ? `${Math.round(value)} B` : `${value.toFixed(3)} ${units[i]}`;
}

export function remainingTitle(remaining, hasData = true) {
  if (!hasData) return 'MISUB';
  return `剩余 ${formatBytesForTitle(remaining)} · MiSub`;
}
