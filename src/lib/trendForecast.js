// 每日用量图预测延伸：未来 7 天按近 7 天日均画虚线。
// 数据不足 3 天或日均为 0 时不画，避免编造预测。
export function buildForecastPoints(daily = [], avgDaily = 0, days = 7) {
  if (!Array.isArray(daily) || daily.length < 3 || !(avgDaily > 0)) return [];
  const last = daily[daily.length - 1];
  const lastTime = new Date(`${last.date}T00:00:00Z`).getTime();
  if (!Number.isFinite(lastTime)) return [];
  return Array.from({ length: days }, (_, i) => {
    const date = new Date(lastTime + (i + 1) * 86400000).toISOString().slice(0, 10);
    return {
      date,
      label: date.slice(5).replace('-', '/'),
      bytes: avgDaily,
      isForecast: true,
      anomaly: false,
      resets: [],
    };
  });
}
