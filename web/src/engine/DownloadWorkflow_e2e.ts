import { expect, it } from 'vitest';
import { tmpdir } from 'node:os';
import { PuppeteerFixture } from '../../../test/PuppeteerFixture';
import type { Choice, Directory } from './SettingsManager';
import type { MangaPlugin } from './providers/MangaPlugin';

it('downloads two bookmarked series to local storage, verifies them and skips both on repeat', async () => {
    const page = await new PuppeteerFixture().GetPage();
    await page.waitForSelector('#tasksstatus');
    await page.evaluate(() => document.querySelector<HTMLElement>('#tasksstatus').click());
    await page.waitForSelector('#downloadmanager button');
    const results = await page.evaluate(async nativeRoot => {
        const app = window.HakuNeko;
        const site = app.PluginController.WebsitePlugins.find(s => s.Identifier === 'sheep-scanlations') as MangaPlugin;
        const settings = app.SettingsManager.OpenScope();
        const directory = settings.Get<Directory>('media-directory');
        const format = settings.Get<Choice>('manga-export-format');
        const original = { directory: directory.Value, format: format.Value };
        const root = await navigator.storage.getDirectory();
        const folder = crypto.randomUUID();
        directory.Value = await root.getDirectoryHandle(folder, { create: true });
        format.Value = 'application/x-cbz';
        const canvas = document.createElement('canvas');
        const image = await new Promise<Blob>(resolve => canvas.toBlob(resolve));
        const bookmarks = [];
        try {
            if (!site.ParserRevision) throw new Error('No production parser revision');
            if (typeof window.showDirectoryPicker !== 'function') throw new Error('Media Directory picker unavailable');
            if (await app.MediaFolder.Verify(nativeRoot) || await app.MediaFolder.Resolve()) throw new Error('Accepted unrelated native folder');
            if (!Number.isFinite(await app.DownloadManager.CheckSpace())) throw new Error('Quota check failed');
            for (const id of ['test-one', 'test-two']) {
                const manga = site.CreateEntry(id, id);
                await app.BookmarkPlugin.Add(manga);
                const bookmark = app.BookmarkPlugin.Find(manga);
                bookmarks.push(bookmark);
                const chapter = manga.CreateEntry('chapter', 'Chapter 1');
                const item = { Link: 'local', Fetch: async () => image };
                Object.defineProperty(chapter, 'Entries', { value: { Value: [item] } });
                chapter.Update = async () => {};
                Object.defineProperty(bookmark, 'Entries', { value: { Value: [chapter] } });
                bookmark.Update = async () => {};
            }
            const all = [...document.querySelectorAll<HTMLButtonElement>('#downloadmanager button')].find(button => button.textContent.trim() === 'Download ALL series');
            if (!all || all.disabled) throw new Error('Download ALL series button unavailable');
            const report = app.AutoDownloadScheduler.Report;
            const first = await new Promise<typeof report.Value>(resolve => {
                const done = (value: typeof report.Value) => {
                    if (value.finished) {
                        report.Unsubscribe(done);
                        resolve(value);
                    }
                };
                report.Subscribe(done);
                all.click();
            });
            const tasks = app.DownloadManager.Queue.Value.filter(t => t.Media.Parent.Identifier.startsWith('test-'));
            await Promise.all(tasks.map(task => new Promise<void>(resolve => {
                const done = () => {
                    if (['completed', 'failed'].includes(task.Status.Value)) {
                        task.Status.Unsubscribe(done);
                        resolve();
                    }
                };
                task.Status.Subscribe(done);
                done();
            })));
            const status = tasks.map(t => [t.Status.Value, ...t.Errors.Value.map(e => e.message)]);
            await app.AutoDownloadScheduler.Run('verify');
            const findings = [...app.DownloadDirectoryScanner.findings];
            const second = await app.AutoDownloadScheduler.CheckAndDownload();
            const series = await directory.Value.getDirectoryHandle('test-one');
            const broken = await (await series.getFileHandle('Chapter 1.cbz')).createWritable();
            await broken.write('invalid');
            await broken.close();
            await app.AutoDownloadScheduler.Run('verify');
            const repair = app.DownloadDirectoryScanner.repairs.map(chapter => chapter.Parent.Identifier);
            await app.DownloadManager.Control('pause');
            const retry = await app.AutoDownloadScheduler.CheckAndDownload();
            const reason = document.querySelector<HTMLSelectElement>('#skip-reason');
            reason.value = 'Chapters · stored';
            reason.dispatchEvent(new Event('change'));
            await Promise.resolve();
            const drillDown = reason.closest('details').querySelector('ul').textContent;
            const rows = [
                ['unavailable', 'Unavailable'], ['parser', 'Needs review'], ['server', undefined]
            ] as const;
            for (const [reason, hold] of rows) {
                app.DownloadScheduler.MarkFailed(reason, 7, {
                    site: site.Identifier, series: 'test-one', title: 'test-one', chapter: reason, id: reason, reason, hold,
                    access: 'viewable', consecutive404: 0, revision: site.ParserRevision
                });
            }
            await app.DownloadManager.Policy.Save();
            const statuses = [];
            const filter = document.querySelector<HTMLSelectElement>('#failure-filter');
            for (const status of ['', 'Needs review', 'Unavailable']) {
                filter.value = status;
                filter.dispatchEvent(new Event('change'));
                await Promise.resolve();
                statuses.push([...filter.closest('details').querySelectorAll('li.failure')].map(row => row.textContent));
            }
            for (const [reason] of rows) app.DownloadScheduler.ClearSchedule(reason);
            const policy = app.DownloadManager.Policy;
            const key = `${site.Identifier}::test-one::outage`;
            const chapter = site.CreateEntry('test-one', 'test-one').CreateEntry('outage', 'Outage');
            bookmarks[0].Entries.Value.push(chapter);
            policy.Suspend(site.Identifier, 'media', 'test-one', 'Test outage');
            const incident = policy.Site(site.Identifier).media.since;
            app.DownloadScheduler.MarkFailed(key, 7, {
                site: site.Identifier, series: 'test-one', title: 'test-one', chapter: 'Outage', id: 'outage',
                reason: 'server', access: 'viewable', consecutive404: 0, revision: site.ParserRevision, incident
            });
            policy.Site(site.Identifier).media.until = Date.now() - 1;
            policy.Success(site.Identifier, 'media', true);
            await policy.Save();
            const dashboard = document.querySelector('#downloadmanager');
            const seriesSelect = [...dashboard.querySelectorAll('select')].find(el => el.options[0]?.text === 'Choose series');
            seriesSelect.value = bookmarks[0].StorageKey;
            seriesSelect.dispatchEvent(new Event('change'));
            await Promise.resolve();
            const nextCheck = seriesSelect.closest('details').textContent.includes(`Next check: ${app.AutoDownloadScheduler.NextCheck(bookmarks[0])}`);
            const logged = dashboard.textContent.includes('Test outage');
            const recovered = [...dashboard.querySelectorAll('button')].find(button => button.textContent.includes('Retry recovered websites (1)'));
            if (!recovered || recovered.disabled) throw new Error('Recovered website retry unavailable');
            const retried = await new Promise<number>(resolve => {
                const done = (value: typeof report.Value) => {
                    if (value.mode === 'recovered' && value.finished) {
                        report.Unsubscribe(done);
                        resolve(value.accepted);
                    }
                };
                report.Subscribe(done);
                recovered.click();
            });
            app.DownloadScheduler.ClearSchedule(key);
            await app.DownloadManager.Dequeue(...app.DownloadManager.Queue.Value.filter(t => t.Media.Parent.Identifier.startsWith('test-')));
            await app.DownloadManager.Control('resume');
            return { first, second, findings, status, repair, retry, drillDown, statuses, retried, logged, nextCheck };
        } finally {
            for (const bookmark of bookmarks) await app.BookmarkPlugin.Remove(bookmark);
            directory.Value = original.directory;
            format.Value = original.format;
            await root.removeEntry(folder, { recursive: true });
        }
    }, tmpdir());
    expect(results.first.error).toBeUndefined();
    expect(results.first.accepted).toBe(2);
    expect(results.status).toEqual([['completed'], ['completed']]);
    expect(results.findings).toEqual([]);
    expect(results.second.skipped.stored).toBe(2);
    expect(results.second.accepted).toBe(0);
    expect(results.repair).toEqual(['test-one']);
    expect(results.retry.accepted).toBe(1);
    expect(results.retry.skipped.stored).toBe(1);
    expect(results.drillDown).toContain('test-two');
    expect(results.drillDown).not.toContain('test-one');
    expect(results.statuses[0]).toHaveLength(3);
    expect(results.statuses[0].join()).toContain('Retry eligible');
    expect(results.statuses[1]).toEqual([expect.stringContaining('Waiting for parser update')]);
    expect(results.statuses[2]).toEqual([expect.stringContaining('Unavailable')]);
    expect(results).toMatchObject({ retried: 1, logged: true, nextCheck: true });
});
