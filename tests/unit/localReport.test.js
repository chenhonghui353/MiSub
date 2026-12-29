import { describe, expect, it } from 'vitest';
import { applyLocalReports, sanitizeLocalReport } from '../../functions/modules/local-report.js';
import {
  isCloudSubscription,
  isLocalReportSubscription,
  isManualNodeItem,
  isSubscriptionItem,
} from '../../functions/modules/subscription-source.js';

describe('local report subscriptions', () => {
  it('classifies local subscriptions separately from cloud subscriptions and manual nodes', () => {
    const local = { sourceType: 'local', url: 'local://report/abc' };
    const cloud = { url: 'https://example.com/sub' };
    const manual = { url: 'ss://example' };

    expect(isLocalReportSubscription(local)).toBe(true);
    expect(isCloudSubscription(local)).toBe(false);
    expect(isSubscriptionItem(local)).toBe(true);
    expect(isManualNodeItem(local)).toBe(false);
    expect(isCloudSubscription(cloud)).toBe(true);
    expect(isManualNodeItem(manual)).toBe(true);
  });

  it('applies a valid report only to the matching local subscription', () => {
    const subscriptions = [
      { id: 'cloud-1', name: '云端', url: 'https://example.com/sub', enabled: true },
      {
        id: 'local-1',
        name: '宁宁',
        sourceType: 'local',
        url: 'local://report/report-key-123456',
        reportKey: 'report-key-123456',
        enabled: true,
        nodeCount: 0,
      },
    ];

    const result = applyLocalReports(subscriptions, [{
      reportKey: 'report-key-123456',
      providerName: 'Sub-store-7',
      providerUpdatedAt: '2026-12-29T04:20:00.000Z',
      nodeCount: 52,
      userInfo: { upload: 10, download: 20, total: 1000, expire: 1893456000 },
    }], 123456789);

    expect(result.updated).toHaveLength(1);
    expect(result.unknown).toEqual([]);
    expect(result.subscriptions[1]).toMatchObject({
      sourceType: 'local',
      url: 'local://report/report-key-123456',
      nodeCount: 52,
      localProviderName: 'Sub-store-7',
      lastLocalReportAt: 123456789,
      userInfo: { upload: 10, download: 20, total: 1000, expire: 1893456000 },
    });
    expect(result.subscriptions[0].userInfo).toBeUndefined();
  });

  it('rejects invalid traffic numbers and unknown report keys', () => {
    expect(sanitizeLocalReport({
      reportKey: 'report-key-123456',
      userInfo: { upload: -1, download: 0, total: 100 },
    })).toBeNull();

    const result = applyLocalReports([], [{
      reportKey: 'unknown-key-123456',
      userInfo: { upload: 0, download: 1, total: 100 },
    }]);
    expect(result.updated).toEqual([]);
    expect(result.unknown[0].reason).toBe('unknown_report_key');
  });
});

import { preserveLocalReports } from '../../functions/modules/api-handler.js';

describe('preserveLocalReports', () => {
  it('旧页面保存时保留 KV 里更新的本地上报流量', () => {
    const current = [{
      id: 'ningning', name: '宁宁', sourceType: 'local', reportKey: 'report-key-123456',
      url: 'local://report/report-key-123456', nodeCount: 70,
      userInfo: { upload: 1, download: 2, total: 1000 }, lastLocalReportAt: 200,
    }];
    const stale = [{ ...current[0], nodeCount: 0, userInfo: undefined, lastLocalReportAt: undefined }];
    const merged = preserveLocalReports(current, stale);
    expect(merged[0].userInfo.total).toBe(1000);
    expect(merged[0].nodeCount).toBe(70);
    expect(merged[0].lastLocalReportAt).toBe(200);
  });
});
