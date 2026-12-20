import { describe, test, expect } from 'vitest';
import { DownloadScheduler } from '../DownloadScheduler';
import type { StorageController } from '../StorageController';

// Mock storage controller
function createMockStorage(): StorageController {
    const data: Record<string, any> = {};
    return {
        SavePersistent: async (value: any, store: string, key?: string) => {
            if (key) {
                data[`${store}.${key}`] = value;
            } else {
                data[store] = value;
            }
        },
        LoadPersistent: async (store: string, key?: string) => {
            if (key) {
                return data[`${store}.${key}`];
            }
            return data[store];
        },
        RemovePersistent: async (store: string, ...keys: string[]) => {
            if (keys.length > 0) {
                keys.forEach(key => delete data[`${store}.${key}`]);
            } else {
                delete data[store];
            }
        },
        SaveTemporary: async () => 'temp-key',
        LoadTemporary: async () => null,
        RemoveTemporary: async () => {},
    };
}

describe('DownloadScheduler', () => {
    test('should allow download when no schedule entry exists', () => {
        const scheduler = new DownloadScheduler(createMockStorage());
        expect(scheduler.shouldDownload('test::manga::chapter1')).toBe(true);
    });

    test('should schedule download for future', () => {
        const scheduler = new DownloadScheduler(createMockStorage());
        scheduler.scheduleDownload('test::manga::chapter1', 7);

        const entry = scheduler.getSchedule('test::manga::chapter1');
        expect(entry).not.toBeNull();
        expect(entry!.status).toBe('pending');
        expect(entry!.attemptCount).toBe(1);
        expect(entry!.nextAttempt).toBeGreaterThan(Date.now());
    });

    test('should not allow download before next attempt time', () => {
        const scheduler = new DownloadScheduler(createMockStorage());
        scheduler.scheduleDownload('test::manga::chapter1', 7);

        expect(scheduler.shouldDownload('test::manga::chapter1')).toBe(false);
    });

    test('should allow download with manual override', () => {
        const scheduler = new DownloadScheduler(createMockStorage());
        scheduler.scheduleDownload('test::manga::chapter1', 7);

        expect(scheduler.shouldDownload('test::manga::chapter1', true)).toBe(true);
    });

    test('should mark chapter as downloaded', () => {
        const scheduler = new DownloadScheduler(createMockStorage());
        scheduler.markDownloaded('test::manga::chapter1', '/path/to/chapter');

        expect(scheduler.isDownloaded('test::manga::chapter1')).toBe(true);
        expect(scheduler.shouldDownload('test::manga::chapter1')).toBe(false);
    });

    test('should allow downloaded chapter with manual override', () => {
        const scheduler = new DownloadScheduler(createMockStorage());
        scheduler.markDownloaded('test::manga::chapter1', '/path/to/chapter');

        expect(scheduler.shouldDownload('test::manga::chapter1', true)).toBe(true);
    });

    test('should mark download as failed with backoff', () => {
        const scheduler = new DownloadScheduler(createMockStorage());
        scheduler.scheduleDownload('test::manga::chapter1', 7);
        scheduler.markFailed('test::manga::chapter1');

        const entry = scheduler.getSchedule('test::manga::chapter1');
        expect(entry!.status).toBe('failed');
        expect(entry!.attemptCount).toBe(2); // 1 from schedule + 1 from fail
        // Backoff should be 14 days (7 * 2)
        expect(entry!.nextAttempt).toBeGreaterThan(Date.now() + 13 * 24 * 60 * 60 * 1000);
    });

    test('should increase backoff on repeated failures', () => {
        const scheduler = new DownloadScheduler(createMockStorage());
        scheduler.scheduleDownload('test::manga::chapter1', 7);
        scheduler.markFailed('test::manga::chapter1');
        scheduler.markFailed('test::manga::chapter1');

        const entry = scheduler.getSchedule('test::manga::chapter1');
        expect(entry!.status).toBe('failed');
        expect(entry!.attemptCount).toBe(3); // 1 from schedule + 2 from fail
        // Backoff doubles up to four times the configured cooldown.
        expect(entry!.nextAttempt).toBeGreaterThan(Date.now() + 27 * 24 * 60 * 60 * 1000);
        scheduler.markFailed('test::manga::chapter1');
        expect(entry!.nextAttempt).toBeLessThanOrEqual(Date.now() + 28 * 24 * 60 * 60 * 1000);
    });
});
