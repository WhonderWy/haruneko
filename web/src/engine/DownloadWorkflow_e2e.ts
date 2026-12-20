import { expect, it } from 'vitest';
import { tmpdir } from 'node:os';
import { PuppeteerFixture } from '../../../test/PuppeteerFixture';
import type { Choice, Directory, DirectoryPath } from './SettingsManager';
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
        const native = settings.Get<DirectoryPath>('media-directory-path');
        const previousPath = native.Value;
        native.Value = nativeRoot;
        try {
            if (!Number.isFinite(await app.DownloadManager.CheckSpace())) throw new Error('Disk check failed');
        } finally {
            native.Value = previousPath;
        }
        const original = { directory: directory.Value, format: format.Value };
        const root = await navigator.storage.getDirectory();
        const folder = crypto.randomUUID();
        directory.Value = await root.getDirectoryHandle(folder, { create: true });
        format.Value = 'application/x-cbz';
        const canvas = document.createElement('canvas');
        const image = await new Promise<Blob>(resolve => canvas.toBlob(resolve));
        const bookmarks = [];
        try {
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
            await app.DownloadManager.Dequeue(...tasks);
            await app.DownloadManager.Control('resume');
            return { first, second, findings, status, repair, retry };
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
});
