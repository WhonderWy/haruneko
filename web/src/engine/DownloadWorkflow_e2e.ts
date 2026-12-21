import { expect, it } from 'vitest';
import { tmpdir } from 'node:os';
import { FrontendFixture } from '../../test/FrontendFixture';
import type { Choice, Directory } from './SettingsManager';
import type { MangaPlugin } from './providers/MangaPlugin';

it('downloads two bookmarked series to local storage, verifies them and skips both on repeat', { timeout: 20_000 }, async () => {
    // Other suites may leave the shared Electron window in Fluent or with bookmarks.
    const fixture = new FrontendFixture();
    await fixture.Reset('classic', '#tasksstatus');
    const page = await fixture.GetPage();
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
        const dashboard = document.querySelector('#downloadmanager');
        const tab = async (label: string) => {
            const button = [...dashboard.querySelectorAll<HTMLButtonElement>('[role=tab]')].find(el => el.textContent.trim().startsWith(label));
            button.click();
            await new Promise(requestAnimationFrame);
            if (button.getAttribute('aria-selected') !== 'true') throw new Error(`Could not select ${label}`);
        };
        try {
            if (dashboard.querySelector('select, .task')) throw new Error('Inactive sections rendered on open');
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
                Object.defineProperty(bookmark, 'Entries', { value: manga.Entries });
                Reflect.set(manga.Entries, 'Value', [chapter]);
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
            if (dashboard.querySelector('.task')) throw new Error('Collapsed tasks mounted');
            dashboard.querySelector<HTMLButtonElement>('.series').click();
            await Promise.resolve();
            if (!dashboard.querySelector('.task')) throw new Error('Expanded tasks missing');
            await tab('Failures');
            if (dashboard.querySelector('.task')) throw new Error('Inactive tasks retained');
            dashboard.querySelector('summary').click();
            await new Promise(requestAnimationFrame);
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
            await new Promise(requestAnimationFrame);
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
            chapter.Parent.ChapterAccess.set('outage', 'viewable');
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
            await tab('Library');
            const seriesSelect = [...dashboard.querySelectorAll('select')].find(el => el.options[0]?.text === 'Choose series');
            seriesSelect.value = bookmarks[0].StorageKey;
            seriesSelect.dispatchEvent(new Event('change'));
            await Promise.resolve();
            const nextCheck = seriesSelect.closest('details').textContent.includes(`Next check: ${app.AutoDownloadScheduler.NextCheck(bookmarks[0])}`);
            await tab('Websites');
            dashboard.querySelector('summary').click();
            await new Promise(requestAnimationFrame);
            const logged = dashboard.textContent.includes('Test outage');
            await tab('Failures');
            if (document.querySelector<HTMLSelectElement>('#skip-reason').value !== 'Chapters · stored') throw new Error('Lost report filter');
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
            const row = document.createElement('div');
            row.innerHTML = `<a><span>第３話</span> <strong>特別編</strong></a>
                <span class="badge">先読み</span><img alt="チケット"><i aria-label="鍵"></i>
                <small data-status="準備中">12月1日</small><span hidden>有料</span>`;
            const sample = chapter.Parent.CreateEntry('sample', '第３話 特別編').WithRow(row.querySelector('a'));
            bookmarks[0].Entries.Value.push(sample);
            await tab('Indicators');
            let selector = document.querySelector<HTMLSelectElement>('#indicator-site');
            if (!selector) throw new Error('Indicator Inspector missing from dashboard');
            selector.closest('details').open = true;
            selector.value = site.Identifier;
            selector.dispatchEvent(new Event('change', { bubbles: true }));
            await new Promise(requestAnimationFrame);
            const phrase = document.querySelector<HTMLInputElement>('#indicator-phrase');
            if (!phrase) throw new Error(`Missing phrase field: ${selector.outerHTML}`);
            phrase.value = '先読み';
            phrase.dispatchEvent(new Event('input', { bubbles: true }));
            await Promise.resolve();
            phrase.form.requestSubmit();
            await Promise.resolve();
            const preview = document.querySelector('#indicator-preview').textContent;
            await tab('Queue');
            if (!dashboard.querySelector('.task') || dashboard.querySelector('#indicator-site')) throw new Error('Lost expanded series or retained Inspector');
            await tab('Indicators');
            selector = document.querySelector<HTMLSelectElement>('#indicator-site');
            if (preview !== document.querySelector('#indicator-preview').textContent) throw new Error('Lost rule preview');
            const before = app.DownloadManager.Restriction(sample);
            document.querySelector<HTMLButtonElement>('#indicator-apply').click();
            await Promise.resolve();
            const after = app.DownloadManager.Restriction(sample);
            const evidence = (await app.AutoDownloadScheduler.Run('all')).details.find(detail => detail.chapter === sample.Title);
            const rule = [...selector.closest('details').querySelectorAll('li')].find(li => li.querySelector('strong')?.textContent === '先読み');
            rule.querySelector('input').click();
            await Promise.resolve();
            const reconsider = document.querySelector('#indicator-preview').textContent;
            document.querySelector<HTMLButtonElement>('#indicator-apply').click();
            await Promise.resolve();
            const disabled = app.DownloadManager.Restriction(sample);
            delete policy.Site(site.Identifier).indicators;
            await app.DownloadManager.Dequeue(...app.DownloadManager.Queue.Value.filter(t => t.Media.Parent.Identifier.startsWith('test-')));
            await app.DownloadManager.Control('resume');
            return { first, second, findings, status, repair, retry, drillDown, statuses, retried, logged, nextCheck,
                sample: sample.Row, preview, before, after, evidence, reconsider, disabled };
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
    expect(results.sample.text).toBe('第３話 特別編 先読み 12月1日');
    expect(results.sample.labels).toEqual(expect.arrayContaining(['先読み', 'チケット', '鍵', '準備中']));
    expect(results.preview).toContain('1 newly skipped');
    expect(results.before).toBeUndefined();
    expect(results.after).toBe('restricted');
    expect(results.evidence).toMatchObject({ indicator: '先読み', reason: 'restricted', text: expect.stringContaining('チケット') });
    expect(results.reconsider).toContain('1 no longer filtered');
    expect(results.disabled).toBeUndefined();
});
