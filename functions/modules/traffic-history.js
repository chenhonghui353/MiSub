/**
 * 流量快照与一天内时段消耗统计。
 *
 * 每日快照继续供趋势、排行和晨间简报使用；小时快照单独存放，
 * 只用于把相邻两次总已用量的差分配到凌晨 / 上午 / 下午 / 晚上。
 */

export const KV_KEY_TRAFFIC_HISTORY = 'traffic_history_v1';
export const KV_KEY_TRAFFIC_HOURLY = 'traffic_hourly_v1';
export const LEGACY_KV_CACHE_KEYS = ['region_distribution_v1', 'region_distribution_v2'];

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const BEIJING_OFFSET_MS = 8 * HOUR_MS;
// 样本数据（每日/小时快照）只保留最近 33 天，写入时自动裁掉更旧的
export const TRAFFIC_RETENTION_DAYS = 33;
const HOURLY_RETENTION_MS = TRAFFIC_RETENTION_DAYS * DAY_MS;
const MAX_ALLOCATION_INTERVAL_MS = 4 * HOUR_MS;

export const PERIOD_BUCKETS = [
  { key: 'night', label: '凌晨', range: '00:00–06:00', startHour: 0, endHour: 6 },
  { key: 'morning', label: '上午', range: '06:00–12:00', startHour: 6, endHour: 12 },
  { key: 'afternoon', label: '下午', range: '12:00–18:00', startHour: 12, endHour: 18 },
  { key: 'evening', label: '晚上', range: '18:00–24:00', startHour: 18, endHour: 24 },
];

const pad2 = (value) => String(value).padStart(2, '0');

export function beijingParts(timestamp = Date.now()) {
  const shifted = new Date(timestamp + BEIJING_OFFSET_MS);
  return {
    date: `${shifted.getUTCFullYear()}-${pad2(shifted.getUTCMonth() + 1)}-${pad2(shifted.getUTCDate())}`,
    hour: shifted.getUTCHours(),
    minute: shifted.getUTCMinutes(),
  };
}

function dateKeyToUtcMidnight(dateKey) {
  const [year, month, day] = dateKey.split('-').map(Number);
  return Date.UTC(year, month - 1, day);
}

function addDaysToDateKey(dateKey, days) {
  const date = new Date(dateKeyToUtcMidnight(dateKey) + days * DAY_MS);
  return `${date.getUTCFullYear()}-${pad2(date.getUTCMonth() + 1)}-${pad2(date.getUTCDate())}`;
}

function beijingDateStartTimestamp(dateKey) {
  return dateKeyToUtcMidnight(dateKey) - BEIJING_OFFSET_MS;
}

export function trimDailyTrafficHistory(history = [], referenceDate = beijingParts().date) {
  const cutoffDate = addDaysToDateKey(referenceDate, -(TRAFFIC_RETENTION_DAYS - 1));
  return (Array.isArray(history) ? history : [])
    .filter((entry) => typeof entry?.date === 'string' && entry.date >= cutoffDate && entry.date <= referenceDate)
    .sort((a, b) => a.date.localeCompare(b.date))
    .slice(-TRAFFIC_RETENTION_DAYS);
}

export function trimHourlyTrafficEntries(entries = [], referenceTimestamp = Date.now()) {
  const cutoff = referenceTimestamp - HOURLY_RETENTION_MS;
  return (Array.isArray(entries) ? entries : [])
    .filter((entry) => Number.isFinite(Number(entry?.ts)) && Number(entry.ts) >= cutoff)
    .sort((a, b) => Number(a.ts) - Number(b.ts));
}

export async function cleanupLegacyKvCache(env) {
  if (!env?.MISUB_KV) return;
  await Promise.allSettled(LEGACY_KV_CACHE_KEYS.map((key) => env.MISUB_KV.delete(key)));
}

export function sanitizeTrafficSubs(subs) {
  const sanitized = {};
  if (!subs || typeof subs !== 'object') return sanitized;

  for (const [id, value] of Object.entries(subs).slice(0, 50)) {
    const used = Number(value?.used);
    const total = Number(value?.total);
    if (Number.isFinite(used) && used >= 0 && Number.isFinite(total) && total > 0) {
      sanitized[String(id).slice(0, 64)] = {
        name: String(value?.name || '').slice(0, 64),
        used,
        total,
      };
    }
  }
  return sanitized;
}

export async function recordDailyTrafficSnapshot(env, snapshot) {
  if (!env?.MISUB_KV) return [];
  const timestamp = Number(snapshot?.timestamp) || Date.now();
  const { date } = beijingParts(timestamp);
  const entry = {
    date,
    totalUsed: Number(snapshot.totalUsed),
    total: Number(snapshot.total),
    remaining: Number(snapshot.remaining),
    subs: sanitizeTrafficSubs(snapshot.subs),
    updatedAt: new Date(timestamp).toISOString(),
  };
  const existing = (await env.MISUB_KV.get(KV_KEY_TRAFFIC_HISTORY, 'json')) || [];
  const history = Array.isArray(existing) ? existing : [];
  const idx = history.findIndex((h) => h.date === date);
  if (idx >= 0) history[idx] = entry;
  else history.push(entry);
  const trimmed = trimDailyTrafficHistory(history, date);
  await env.MISUB_KV.put(KV_KEY_TRAFFIC_HISTORY, JSON.stringify(trimmed));
  return trimmed;
}

export async function recordHourlyTrafficSnapshot(env, snapshot) {
  if (!env?.MISUB_KV) return [];

  const timestamp = Number(snapshot?.timestamp) || Date.now();
  const { date, hour } = beijingParts(timestamp);
  const entry = {
    ts: timestamp,
    date,
    hour,
    totalUsed: Number(snapshot.totalUsed),
    total: Number(snapshot.total),
    remaining: Number(snapshot.remaining),
    subs: sanitizeTrafficSubs(snapshot.subs),
    source: String(snapshot.source || 'unknown').slice(0, 32),
  };

  const existing = (await env.MISUB_KV.get(KV_KEY_TRAFFIC_HOURLY, 'json')) || [];
  const entries = Array.isArray(existing) ? existing : [];
  const index = entries.findIndex((item) => item.date === date && item.hour === hour);
  if (index >= 0) entries[index] = entry;
  else entries.push(entry);

  const trimmed = trimHourlyTrafficEntries(entries, timestamp);
  await env.MISUB_KV.put(KV_KEY_TRAFFIC_HOURLY, JSON.stringify(trimmed));
  return trimmed;
}

function createRange(key, label, startKey, endKey, now) {
  const startTs = beijingDateStartTimestamp(startKey);
  const endExclusiveTs = beijingDateStartTimestamp(addDaysToDateKey(endKey, 1));
  return {
    key,
    label,
    startKey,
    endKey,
    startTs,
    endExclusiveTs,
    expectedMs: Math.max(0, Math.min(now, endExclusiveTs) - startTs),
    total: 0,
    recordedMs: 0,
    buckets: new Map(PERIOD_BUCKETS.map((bucket) => [bucket.key, {
      ...bucket,
      bytes: 0,
      recordedMs: 0,
    }])),
  };
}

// 两次快照间的真实用量：只对前后都存在的订阅逐个做差。
// 新加入订阅的存量已用只建基线、不算当天用量；被删订阅也不影响差值；
// 单个订阅重置（负差）忽略该订阅。任一快照缺订阅明细时返回 null。
export function snapshotPerSubDiffs(current, previous) {
  const curSubs = current?.subs;
  const prevSubs = previous?.subs;
  if (!curSubs || !prevSubs || typeof curSubs !== 'object' || typeof prevSubs !== 'object') return null;
  const diffs = {};
  let common = 0;
  for (const [id, cur] of Object.entries(curSubs)) {
    const prev = prevSubs[id];
    if (!prev) continue;
    const curUsed = Number(cur?.used);
    const prevUsed = Number(prev?.used);
    if (!Number.isFinite(curUsed) || !Number.isFinite(prevUsed)) continue;
    common++;
    diffs[id] = { name: String(cur?.name || ''), bytes: Math.max(0, curUsed - prevUsed) };
  }
  return common ? diffs : null;
}

export function snapshotUsageDiff(current, previous) {
  const diffs = snapshotPerSubDiffs(current, previous);
  if (!diffs) return null;
  return Object.values(diffs).reduce((sum, d) => sum + d.bytes, 0);
}

/**
 * 最近 1 / 3 / 6 小时平均用量速率。
 * intervals 为已通过口径过滤的相邻快照区间（逐订阅做差、重置/新订阅基线已排除、
 * 间隔超过 4 小时不计）。以最后一条记录时间为终点往前取窗口，区间与窗口
 * 部分重叠时按时长比例计入；窗口内已记录时长不足一半时返回 null，
 * 前端显示「数据积累中」，不编造速率。
 */
export function computeUsageRates(intervals = [], lastRecordAt = null) {
  const result = { last1h: null, last3h: null, last6h: null, lastRecordAt };
  if (!lastRecordAt || !intervals.length) return result;
  for (const [key, windowMs] of [['last1h', HOUR_MS], ['last3h', 3 * HOUR_MS], ['last6h', 6 * HOUR_MS]]) {
    const windowStart = lastRecordAt - windowMs;
    let bytes = 0;
    let recordedMs = 0;
    for (const interval of intervals) {
      const overlapStart = Math.max(interval.start, windowStart);
      const overlapEnd = Math.min(interval.end, lastRecordAt);
      if (overlapEnd <= overlapStart) continue;
      const overlapMs = overlapEnd - overlapStart;
      bytes += interval.bytes * (overlapMs / (interval.end - interval.start));
      recordedMs += overlapMs;
    }
    if (recordedMs < windowMs / 2) continue;
    result[key] = {
      bytesPerHour: Math.round(bytes / (recordedMs / HOUR_MS)),
      totalBytes: Math.round(bytes),
      recordedMinutes: Math.round(recordedMs / 60000),
      coveragePercent: Math.min(100, Math.round((recordedMs / windowMs) * 1000) / 10),
      fromTs: windowStart,
      toTs: lastRecordAt,
    };
  }
  return result;
}

/**
 * 逐订阅速率：近 1 / 3 / 6 小时平均速率 + 今日累计用量。速率按窗口内实际记录时长折算，
 * 记录不足 20 分钟的窗口返回 null，前端显示「—」。
 * 与总速率共用同一批已过滤区间，区间与窗口部分重叠时按时长比例计入。
 */
export function computePerSubRates(intervals = [], lastRecordAt = null, todayStartTs = null) {
  if (!lastRecordAt || !intervals.length) return [];
  const bySub = new Map();
  const windows = [['last1h', HOUR_MS], ['last3h', 3 * HOUR_MS], ['last6h', 6 * HOUR_MS]];
  for (const interval of intervals) {
    if (!interval.perSub) continue;
    const intervalMs = interval.end - interval.start;
    if (intervalMs <= 0) continue;
    for (const [id, info] of Object.entries(interval.perSub)) {
      if (!bySub.has(id)) {
        bySub.set(id, { id, name: info.name || '', todayBytes: 0, bytes: {}, recordedMs: {} });
      }
      const row = bySub.get(id);
      if (info.name) row.name = info.name;
      for (const [key, windowMs] of windows) {
        const overlapMs = Math.min(interval.end, lastRecordAt) - Math.max(interval.start, lastRecordAt - windowMs);
        if (overlapMs > 0) {
          row.bytes[key] = (row.bytes[key] || 0) + info.bytes * (overlapMs / intervalMs);
          row.recordedMs[key] = (row.recordedMs[key] || 0) + overlapMs;
        }
      }
      if (todayStartTs) {
        const overlapMs = Math.min(interval.end, lastRecordAt) - Math.max(interval.start, todayStartTs);
        if (overlapMs > 0) row.todayBytes += info.bytes * (overlapMs / intervalMs);
      }
    }
  }
  const rateOf = (row, key) => {
    const recordedMs = row.recordedMs[key] || 0;
    if (recordedMs < 20 * 60 * 1000) return null;
    return Math.round((row.bytes[key] || 0) / (recordedMs / HOUR_MS));
  };
  return [...bySub.values()]
    .map((row) => ({
      id: row.id,
      name: row.name,
      last1hBytesPerHour: rateOf(row, 'last1h'),
      last3hBytesPerHour: rateOf(row, 'last3h'),
      last6hBytesPerHour: rateOf(row, 'last6h'),
      todayBytes: Math.round(row.todayBytes),
    }))
    .filter((row) => row.todayBytes > 0 || (row.last6hBytesPerHour || 0) > 0)
    .sort((a, b) => b.todayBytes - a.todayBytes
      || (b.last1hBytesPerHour || 0) - (a.last1hBytesPerHour || 0));
}

/**
 * 突增溯源：近 windowDays 天每天的总用量、峰值小时 Top3 与当天贡献最大的订阅。
 * 复用 aggregatePeriodUsage 已过滤的 validIntervals（逐订阅做差、新订阅只建基线、
 * 重置排除、间隔超过 4 小时不猜测分配），区间按整点切分后按时长比例
 * 分配到北京时间的日期与小时，逐订阅用量同比例分配。纯计算，不读不写 KV。
 */
export function computeSurgeDays(intervals = [], now = Date.now(), windowDays = 14) {
  const today = beijingParts(now).date;
  const startDate = addDaysToDateKey(today, -(windowDays - 1));
  const byDate = new Map();

  const dayOf = (dateKey) => {
    if (!byDate.has(dateKey)) {
      byDate.set(dateKey, {
        date: dateKey,
        totalBytes: 0,
        recordedMs: 0,
        hours: new Map(),
        perSub: new Map(),
      });
    }
    return byDate.get(dateKey);
  };
  const addSub = (map, id, name, bytes) => {
    const row = map.get(id) || { id, name: name || '', bytes: 0 };
    row.bytes += bytes;
    if (name) row.name = name;
    map.set(id, row);
  };

  for (const interval of intervals) {
    const intervalMs = interval.end - interval.start;
    if (!(intervalMs > 0)) continue;
    let cursor = interval.start;
    while (cursor < interval.end) {
      const shifted = new Date(cursor + BEIJING_OFFSET_MS);
      const dateKey = `${shifted.getUTCFullYear()}-${pad2(shifted.getUTCMonth() + 1)}-${pad2(shifted.getUTCDate())}`;
      const hour = shifted.getUTCHours();
      const boundaryTs = Date.UTC(
        shifted.getUTCFullYear(),
        shifted.getUTCMonth(),
        shifted.getUTCDate(),
        hour + 1,
      ) - BEIJING_OFFSET_MS;
      const segmentEnd = Math.min(interval.end, boundaryTs);
      if (segmentEnd <= cursor) break;
      const segmentMs = segmentEnd - cursor;

      if (dateKey >= startDate && dateKey <= today) {
        const fraction = segmentMs / intervalMs;
        const day = dayOf(dateKey);
        day.totalBytes += interval.bytes * fraction;
        day.recordedMs += segmentMs;
        if (!day.hours.has(hour)) day.hours.set(hour, { hour, bytes: 0, perSub: new Map() });
        const slot = day.hours.get(hour);
        slot.bytes += interval.bytes * fraction;
        if (interval.perSub) {
          for (const [id, info] of Object.entries(interval.perSub)) {
            const segBytes = info.bytes * fraction;
            addSub(day.perSub, id, info.name, segBytes);
            addSub(slot.perSub, id, info.name, segBytes);
          }
        }
      }
      cursor = segmentEnd;
    }
  }

  const topSubOf = (map, totalBytes) => {
    if (!(totalBytes > 0) || !map.size) return null;
    const top = [...map.values()].sort((a, b) => b.bytes - a.bytes)[0];
    if (!(top.bytes > 0)) return null;
    return {
      id: top.id,
      name: top.name || '未命名订阅',
      bytes: Math.round(top.bytes),
      share: Math.round((top.bytes / totalBytes) * 1000) / 10,
    };
  };

  return [...byDate.values()]
    .filter((day) => day.recordedMs > 0)
    .sort((a, b) => b.date.localeCompare(a.date))
    .map((day) => {
      const expectedMs = day.date === today
        ? Math.max(1, now - beijingDateStartTimestamp(today))
        : DAY_MS;
      return {
        date: day.date,
        totalBytes: Math.round(day.totalBytes),
        recordedMinutes: Math.round(day.recordedMs / 60000),
        coveragePercent: Math.min(100, Math.round((day.recordedMs / expectedMs) * 1000) / 10),
        topSub: topSubOf(day.perSub, day.totalBytes),
        peakHours: [...day.hours.values()]
          .filter((slot) => slot.bytes > 0)
          .sort((a, b) => b.bytes - a.bytes || a.hour - b.hour)
          .slice(0, 3)
          .map((slot) => ({
            hour: slot.hour,
            bytes: Math.round(slot.bytes),
            topSub: topSubOf(slot.perSub, slot.bytes),
          })),
      };
    });
}

export function aggregatePeriodUsage(entries = [], now = Date.now()) {
  const normalized = (Array.isArray(entries) ? entries : [])
    .filter((entry) => Number.isFinite(Number(entry?.ts)) && Number.isFinite(Number(entry?.totalUsed)))
    .map((entry) => ({ ts: Number(entry.ts), totalUsed: Number(entry.totalUsed), subs: entry.subs }))
    .sort((a, b) => a.ts - b.ts);

  const today = beijingParts(now).date;
  const yesterday = addDaysToDateKey(today, -1);
  const ranges = [
    createRange('today', '今日', today, today, now),
    createRange('yesterday', '昨日', yesterday, yesterday, now),
    createRange('last7', '近7天', addDaysToDateKey(today, -6), today, now),
    createRange('last30', '近30天', addDaysToDateKey(today, -29), today, now),
  ];

  // 今日用量曲线 + 今日峰值小时：只用本日逐小时实际用量，与时段统计共用同一次分配
  const todayHours = Array.from({ length: 24 }, (_, hour) => ({ hour, bytes: 0, recordedMs: 0 }));

  const validIntervals = [];
  for (let i = 1; i < normalized.length; i++) {
    const previous = normalized[i - 1];
    const current = normalized[i];
    const intervalMs = current.ts - previous.ts;
    const perSub = snapshotPerSubDiffs(current, previous);
    const perSubDiff = perSub
      ? Object.values(perSub).reduce((sum, d) => sum + d.bytes, 0)
      : null;
    const diff = perSubDiff === null ? current.totalUsed - previous.totalUsed : perSubDiff;

    // 流量重置、套餐变更或长时间缺失时不猜测分配，避免把未知用量摊到错误时段。
    if (intervalMs <= 0 || intervalMs > MAX_ALLOCATION_INTERVAL_MS || diff < 0) continue;
    validIntervals.push({ start: previous.ts, end: current.ts, bytes: diff, perSub });

    let cursor = previous.ts;
    while (cursor < current.ts) {
      const shifted = new Date(cursor + BEIJING_OFFSET_MS);
      const dateKey = `${shifted.getUTCFullYear()}-${pad2(shifted.getUTCMonth() + 1)}-${pad2(shifted.getUTCDate())}`;
      const hour = shifted.getUTCHours();
      const bucketDef = PERIOD_BUCKETS.find((bucket) => hour >= bucket.startHour && hour < bucket.endHour);
      // 按整点切分：一段只落在一个小时和一个时段内，典型日曲线与时段统计口径一致
      const boundaryTs = Date.UTC(
        shifted.getUTCFullYear(),
        shifted.getUTCMonth(),
        shifted.getUTCDate(),
        hour + 1,
      ) - BEIJING_OFFSET_MS;
      const segmentEnd = Math.min(current.ts, boundaryTs);
      if (segmentEnd <= cursor) break;

      const segmentMs = segmentEnd - cursor;
      const segmentBytes = diff * (segmentMs / intervalMs);

      for (const range of ranges) {
        if (dateKey < range.startKey || dateKey > range.endKey) continue;
        const bucket = range.buckets.get(bucketDef.key);
        bucket.bytes += segmentBytes;
        bucket.recordedMs += segmentMs;
        range.total += segmentBytes;
        range.recordedMs += segmentMs;
      }

      if (dateKey === today) {
        todayHours[hour].bytes += segmentBytes;
        todayHours[hour].recordedMs += segmentMs;
      }

      cursor = segmentEnd;
    }
  }

  return {
    entryCount: normalized.length,
    firstRecordAt: normalized[0]?.ts || null,
    lastRecordAt: normalized[normalized.length - 1]?.ts || null,
    ranges: ranges.map((range) => {
      const buckets = [...range.buckets.values()].map((bucket) => {
        const bucketDurationMs = (bucket.endHour - bucket.startHour) * HOUR_MS;
        const recordedBucketDays = bucket.recordedMs / bucketDurationMs;
        return {
          key: bucket.key,
          label: bucket.label,
          range: bucket.range,
          bytes: Math.round(bucket.bytes),
          share: range.total > 0 ? Math.round((bucket.bytes / range.total) * 1000) / 10 : 0,
          recordedHours: Math.round((bucket.recordedMs / HOUR_MS) * 10) / 10,
          hasData: bucket.recordedMs > 0,
          dailyAverageBytes: recordedBucketDays >= 1 / 6
            ? Math.round(bucket.bytes / recordedBucketDays)
            : null,
        };
      });
      const peak = buckets
        .filter((bucket) => bucket.hasData)
        .sort((a, b) => b.bytes - a.bytes)[0] || null;

      return {
        key: range.key,
        label: range.label,
        startDate: range.startKey,
        endDate: range.endKey,
        total: Math.round(range.total),
        recordedHours: Math.round((range.recordedMs / HOUR_MS) * 10) / 10,
        expectedHours: Math.round((range.expectedMs / HOUR_MS) * 10) / 10,
        coveragePercent: range.expectedMs > 0
          ? Math.min(100, Math.round((range.recordedMs / range.expectedMs) * 1000) / 10)
          : 0,
        peakBucketKey: peak?.key || null,
        buckets,
      };
    }),
    todayCurve: (() => {
      const hours = todayHours.map((slot) => ({
        hour: slot.hour,
        bytes: Math.round(slot.bytes),
        recordedMinutes: Math.round(slot.recordedMs / 60000),
        hasData: slot.recordedMs > 0,
      }));
      const peak = hours.filter((slot) => slot.hasData).sort((a, b) => b.bytes - a.bytes)[0] || null;
      return {
        date: today,
        totalBytes: hours.reduce((sum, slot) => sum + slot.bytes, 0),
        recordedMinutes: hours.reduce((sum, slot) => sum + slot.recordedMinutes, 0),
        peakHour: peak ? peak.hour : null,
        peakBytes: peak ? peak.bytes : 0,
        hours,
      };
    })(),
    todayPeak: (() => {
      const peak = todayHours
        .filter((slot) => slot.recordedMs > 0)
        .sort((a, b) => b.bytes - a.bytes)[0] || null;
      return {
        date: today,
        peakHour: peak ? peak.hour : null,
        peakBytes: peak ? Math.round(peak.bytes) : 0,
      };
    })(),
    // 突增溯源：搭同一次 hourly 读取顺手算，零额外 KV 读写与上游拉取
    surgeDays: computeSurgeDays(validIntervals, now),
    rates: {
      ...computeUsageRates(
        validIntervals,
        normalized[normalized.length - 1]?.ts || null,
      ),
      perSub: computePerSubRates(
        validIntervals,
        normalized[normalized.length - 1]?.ts || null,
        beijingDateStartTimestamp(today),
      ),
    },
  };
}
