import { expect, it } from 'vitest';
import { tmpdir } from 'node:os';
import { FrontendFixture } from '../../test/FrontendFixture';
import type { Choice, Directory } from './SettingsManager';
import type { MangaPlugin } from './providers/MangaPlugin';

it('follows a local image download from Downloading to Completed without resizing the dialog', { timeout: 20_000 }, async () => {
    const fixture = new FrontendFixture();
    await fixture.Reset('classic', '#tasksstatus');
    const page = await fixture.GetPage();
    await page.evaluate(() => document.querySelector<HTMLElement>('#tasksstatus').click());
    await page.waitForSelector('#queue-downloading');
    const result = await page.evaluate(async () => {
        const app = window.HakuNeko;
        const site = app.PluginController.WebsitePlugins.find(s => s.Identifier === 'magcomi') as MangaPlugin;
        const settings = app.SettingsManager.OpenScope();
        const directory = settings.Get<Directory>('media-directory');
        const format = settings.Get<Choice>('manga-export-format');
        const original = { directory: directory.Value, format: format.Value };
        const root = await navigator.storage.getDirectory();
        const folder = crypto.randomUUID();
        const manager = app.DownloadManager;
        const series = '転生少女はまず一歩からはじめたい～魔物がいるとか聞いてない！～';
        const first = '第1話「まず名前から」';
        const legacy = `${series} - 原作：カヤ（「${series}」MFブックス刊）/漫画：岡村アユム/キャラクター原案：那流 / ${first}`;
        const manga = site.CreateEntry(folder, legacy);
        const chapter = manga.CreateEntry(folder, first);
        const key = `${site.Identifier} :: ${folder}`;
        manager.Policy.series[key] = { primary: 'old' };
        const gate = Promise.withResolvers<void>();
        const dialog = document.querySelector<HTMLElement>('#downloadmanager').closest<HTMLElement>('.bx--modal-container');
        const height = dialog.offsetHeight;
        const frame = () => new Promise(requestAnimationFrame);
        try {
            directory.Value = await root.getDirectoryHandle(folder, { create: true });
            format.Value = 'image/*';
            const image = await new Promise<Blob>(resolve => document.createElement('canvas').toBlob(resolve));
            const items = Array.from({ length: 6 }, (_, i) => ({
                Link: `page-${i}`, Fetch: async () => { await gate.promise; return image; }
            }));
            Object.defineProperty(chapter, 'Entries', { value: { Value: items } });
            chapter.Update = async () => {};
            await manager.Enqueue(chapter);
            await frame();
            const active = dialog.querySelector('.vpanel').textContent;
            gate.resolve();
            const task = manager.Queue.Value.find(job => job.Media === chapter);
            while (!['completed', 'failed'].includes(task.Status.Value)) await frame();
            await frame();
            const remaining = dialog.querySelectorAll('.vpanel .task').length;
            manager.Policy.series[key].alias = 'New folder';
            dialog.querySelector<HTMLButtonElement>('#queue-session').click();
            await frame();
            const session = dialog.querySelector('.vpanel').textContent;
            const previous = manager.Policy.warning;
            manager.Policy.warning = `magcomi · ${'転生少女はまず一歩からはじめたい'.repeat(80)} · InvalidStateError: changed`;
            manager.Policy.Changed.Value++;
            await frame();
            await frame();
            const footer = dialog.querySelector<HTMLElement>('#downloadmanager footer');
            const compact = footer.querySelector('[role=status]').textContent;
            footer.querySelector<HTMLButtonElement>('button[aria-expanded]').click();
            await frame();
            const full = footer.textContent.includes(manager.Policy.warning) && footer.scrollWidth <= footer.clientWidth;
            manager.Policy.warning = previous;
            manager.Policy.Changed.Value++;
            dialog.querySelector<HTMLButtonElement>('#queue-completed').click();
            await frame();
            const completed = dialog.querySelector('.vpanel').textContent;
            let copied: string;
            const clipboard = navigator.clipboard;
            const originalWrite = clipboard.writeText;
            try {
                clipboard.writeText = async text => { copied = text; };
                dialog.querySelector<HTMLButtonElement>('.vpanel .copy-path').click();
                await frame();
                if (!dialog.querySelector('.destination [role=status]').textContent.includes('Path copied')) throw new Error('Copy feedback missing');
                clipboard.writeText = async () => { throw new Error('Denied'); };
                dialog.querySelector<HTMLButtonElement>('.vpanel .copy-path').click();
                await frame();
                if (!dialog.querySelector('.destination [role=status]').textContent.includes('Copy failed')) throw new Error('Missing copy failure');
            } finally {
                clipboard.writeText = originalWrite;
            }
            delete manager.Policy.series[key].alias;
            const output = await (await directory.Value.getDirectoryHandle(series)).getDirectoryHandle(first);
            const files = [];
            for await (const name of output.keys()) files.push(name);
            const special = app.DownloadDirectoryScanner.Path(manga.CreateEntry('other', '特別更新'));
            const tabs = [...dialog.querySelectorAll<HTMLButtonElement>('#downloadmanager > [role=tablist] button')];
            tabs.find(button => button.textContent.trim() === 'Logs').click();
            await frame();
            const source = dialog.querySelector<HTMLSelectElement>('#log-source');
            source.value = 'Filesystem';
            source.dispatchEvent(new Event('change', { bubbles: true }));
            await frame();
            const paths = [...dialog.querySelectorAll('.fileentry code')].map(node => node.textContent);
            tabs[0].click();
            await frame();
            return { active, remaining, session, compact, full, completed, copied, paths, files, special,
                heightChange: dialog.offsetHeight - height, status: task.Status.Value };
        } finally {
            gate.resolve();
            delete manager.Policy.series[key];
            await manager.Dequeue(...manager.Queue.Value.filter(job => job.Media === chapter));
            directory.Value = original.directory;
            format.Value = original.format;
            await root.removeEntry(folder, { recursive: true });
        }
    });
    expect(result).toMatchObject({ status: 'completed', remaining: 0, heightChange: 0 });
    const title = '転生少女はまず一歩からはじめたい～魔物がいるとか聞いてない！～';
    expect(result.active).toContain(title);
    const written = `${title}/第1話「まず名前から」`;
    expect(result.session).toContain(written);
    expect(result.copied).toBe(written);
    expect(result.special).toEqual([title, '特別更新']);
    expect(result.files.sort()).toEqual(['1.png', '2.png', '3.png', '4.png', '5.png', '6.png']);
    for (const file of result.files) expect(result.paths.filter(path => path === `${title}/第1話「まず名前から」/${file}`)).toHaveLength(2);
    expect(result).toMatchObject({ compact: 'magcomi · InvalidStateError', full: true });
    expect(result.completed).toContain(written);
});

it('checks an existing image folder before fetching and only overwrites it after confirmation', { timeout: 20_000 }, async () => {
    const fixture = new FrontendFixture();
    await fixture.Reset('classic', '#tasksstatus');
    const page = await fixture.GetPage();
    const result = await page.evaluate(async () => {
        const app = window.HakuNeko;
        const manager = app.DownloadManager;
        const site = app.PluginController.WebsitePlugins.find(item => item.Identifier === 'magcomi') as MangaPlugin;
        const root = await navigator.storage.getDirectory();
        const id = crypto.randomUUID();
        const dir = await root.getDirectoryHandle(id, { create: true });
        const settings = app.SettingsManager.OpenScope();
        const directory = settings.Get<Directory>('media-directory');
        const format = settings.Get<Choice>('manga-export-format');
        const original = { directory: directory.Value, format: format.Value, confirm: window.confirm };
        const chapter = site.CreateEntry(id, 'Series').CreateEntry('chapter', 'Chapter');
        try {
            directory.Value = dir;
            format.Value = 'image/*';
            const series = await dir.getDirectoryHandle('Series', { create: true });
            const folder = await series.getDirectoryHandle('Chapter', { create: true });
            const file = await folder.getFileHandle('1.png', { create: true });
            const stream = await file.createWritable();
            const canvas = document.createElement('canvas');
            const image = () => new Promise<Blob>(resolve => canvas.toBlob(resolve));
            await stream.write(await image());
            await stream.close();
            canvas.width = 77;
            let requests = 0;
            let prompts = 0;
            Object.defineProperty(chapter, 'Entries', { value: { Value: [{ Link: 'local', Fetch: image }] } });
            chapter.Update = async () => { requests++; };
            window.confirm = () => ++prompts === 2;
            await manager.CheckChapters([chapter], () => true);
            const detected = !!chapter.DetectedPath.Value;
            const batch = await manager.EnqueueWithOptions([chapter]);
            await manager.Enqueue(chapter);
            const cancelled = { requests, prompts };
            await manager.Enqueue(chapter);
            while (manager.HasActive(site.Identifier)) await new Promise(requestAnimationFrame);
            const bitmap = await createImageBitmap(await file.getFile());
            const width = bitmap.width;
            bitmap.close();
            return { detected, skipped: batch.skipped, cancelled, requests, prompts, width };
        } finally {
            window.confirm = original.confirm;
            await manager.Dequeue(...manager.Queue.Value.filter(task => task.Media === chapter));
            directory.Value = original.directory;
            format.Value = original.format;
            await root.removeEntry(id, { recursive: true });
        }
    });
    expect(result).toEqual({ detected: true, skipped: { downloaded: 1 }, cancelled: { requests: 0, prompts: 1 },
        requests: 1, prompts: 2, width: 77 });
});

it('keeps identical titles separate and restores the completed path outside This session', { timeout: 20_000 }, async () => {
    const fixture = new FrontendFixture();
    await fixture.Reset('classic', '#tasksstatus');
    const page = await fixture.GetPage();
    const folder = await page.evaluate(() => crypto.randomUUID());
    try {
        const conflict = await page.evaluate(async id => {
            const app = window.HakuNeko;
            const manager = app.DownloadManager;
            const site = app.PluginController.WebsitePlugins.find(item => item.Identifier === 'magcomi') as MangaPlugin;
            const series = site.CreateEntry(id, 'Series');
            const settings = app.SettingsManager.OpenScope();
            const root = await (await navigator.storage.getDirectory()).getDirectoryHandle(id, { create: true });
            settings.Get<Directory>('media-directory').Value = root;
            settings.Get<Choice>('manga-export-format').Value = 'image/*';
            const canvas = document.createElement('canvas');
            const download = async (number: number) => {
                const chapter = series.CreateEntry(`${number}`, '特別更新');
                canvas.width = number * 50;
                const image = await new Promise<Blob>(resolve => canvas.toBlob(resolve));
                const items = [{ Link: `page-${number}`, Fetch: async () => image }];
                Object.defineProperty(chapter, 'Entries', { value: { Value: items } });
                chapter.Update = async () => {};
                await manager.Enqueue(chapter);
                while (manager.HasActive(site.Identifier)) await new Promise(requestAnimationFrame);
                return manager.Queue.Value.find(task => task.Media === chapter);
            };
            const first = await download(1);
            const second = await download(2);
            const dir = await (await root.getDirectoryHandle('Series')).getDirectoryHandle('特別更新');
            const bitmap = await createImageBitmap(await (await dir.getFileHandle('1.png')).getFile());
            const width = bitmap.width;
            bitmap.close();
            return { first: first.Status.Value, queuedConflict: !!second, result: manager.Policy.history[0].result, width };
        }, folder);
        expect(conflict).toMatchObject({ first: 'completed', queuedConflict: false, result: 'skipped: conflict', width: 50 });
        await page.reload();
        await page.waitForSelector('#tasksstatus');
        await page.evaluate(() => document.querySelector<HTMLElement>('#tasksstatus').click());
        await page.waitForSelector('#queue-completed');
        await page.click('#queue-completed');
        await page.waitForSelector('.destination code');
        expect(await page.$eval('.destination code', el => el.textContent)).toBe('Series/特別更新');
        await page.click('#queue-session');
        await page.waitForSelector('.vpanel .empty');
        expect(await page.$('.destination')).toBeNull();
    } finally {
        await page.evaluate(async id => {
            const manager = window.HakuNeko.DownloadManager;
            await manager.Dequeue(...manager.Queue.Value.filter(task => task.Media.Parent.Identifier === id));
            await (await navigator.storage.getDirectory()).removeEntry(id, { recursive: true });
        }, folder);
    }
});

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
        const choose = async (id: string, value: string) => {
            const input = document.getElementById(id);
            input.focus();
            input.click();
            await new Promise(requestAnimationFrame);
            const option = document.getElementById(`${id}-${value}`);
            if (!option) throw new Error(`Missing ${id} option: ${value}`);
            option.click();
            await new Promise(requestAnimationFrame);
        };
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
            await tab('Library');
            await choose('library-series', bookmarks[1].StorageKey);
            const alias = dashboard.querySelector<HTMLInputElement>('#folder-alias');
            alias.value = 'Second series';
            alias.dispatchEvent(new Event('change', { bubbles: true }));
            await tab('Queue');
            const all = [...document.querySelectorAll<HTMLButtonElement>('.headingrow button')].find(button => button.textContent.trim() === 'Download ALL series');
            if (!all || all.disabled) throw new Error('Download ALL series button unavailable');
            const report = app.AutoDownloadScheduler.Report;
            const gate = Promise.withResolvers<void>();
            bookmarks[0].Update = () => gate.promise;
            const scanning = new Promise<typeof report.Value>(resolve => {
                const done = (value: typeof report.Value) => {
                    if (value.finished) {
                        report.Unsubscribe(done);
                        resolve(value);
                    }
                };
                report.Subscribe(done);
                all.click();
            });
            await tab('Scanning');
            while (!dashboard.querySelector('.scanrow') && !report.Value.finished) await new Promise(requestAnimationFrame);
            const seriesScanned = dashboard.querySelector('.scanrow')?.textContent;
            gate.resolve();
            const first = await scanning;
            if (!seriesScanned?.includes('test-one')) throw new Error(`Missing scan row: ${seriesScanned}`);
            await tab('Logs');
            if (!dashboard.querySelector('input[type=search]')) throw new Error('Missing log filters');
            await tab('Settings');
            if (!dashboard.textContent.includes('Concurrent scans')) throw new Error('Missing scan limit');
            await tab('Queue');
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
            await tab('Completed');
            const completed = dashboard.querySelector('.vpanel').textContent;
            if (!completed.includes('test-two') || !completed.includes('Folder alias: Second series')
                || !completed.includes('Second series/Chapter 1.cbz')) throw new Error(`Missing archive alias or path: ${completed}`);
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
            await tab('All');
            if (dashboard.querySelector('.task')) throw new Error('Collapsed tasks mounted');
            dashboard.querySelector<HTMLButtonElement>('.series').click();
            await Promise.resolve();
            if (!dashboard.querySelector('.task')) throw new Error('Expanded tasks missing');
            await tab('Failures');
            if (dashboard.querySelector('.task')) throw new Error('Inactive tasks retained');
            await tab('Last Download ALL');
            await choose('skip-reason', 'Chapters · stored');
            const drillDown = dashboard.querySelector('.vpanel > ul').textContent;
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
            await tab('Chapter failures');
            for (const status of ['', 'Needs review', 'Unavailable']) {
                await choose('failure-filter', status);
                statuses.push([...dashboard.querySelectorAll('li.failure')].map(row => row.textContent));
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
            await choose('library-series', bookmarks[0].StorageKey);
            const nextCheck = dashboard.textContent.includes(`Next check: ${app.AutoDownloadScheduler.NextCheck(bookmarks[0])}`);
            await tab('Websites');
            dashboard.querySelector('summary').click();
            await new Promise(requestAnimationFrame);
            const logged = dashboard.textContent.includes('Test outage');
            await tab('Failures');
            await tab('Last Download ALL');
            if (!document.querySelector<HTMLInputElement>('#skip-reason').value.startsWith('Chapters · stored')) throw new Error('Lost report filter');
            await tab('Chapter failures');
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
            await choose('indicator-site', site.Identifier);
            const phrase = document.querySelector<HTMLInputElement>('#indicator-phrase');
            if (!phrase) throw new Error('Missing indicator phrase field');
            phrase.value = '先読み';
            phrase.dispatchEvent(new Event('input', { bubbles: true }));
            await Promise.resolve();
            phrase.form.requestSubmit();
            await Promise.resolve();
            const preview = document.querySelector('#indicator-preview').textContent;
            await tab('Queue');
            if (!dashboard.querySelector('.task') || dashboard.querySelector('#indicator-site')) throw new Error('Lost expanded series or retained Inspector');
            await tab('Indicators');
            if (preview !== document.querySelector('#indicator-preview').textContent) throw new Error('Lost rule preview');
            const before = app.DownloadManager.Restriction(sample);
            document.querySelector<HTMLButtonElement>('#indicator-apply').click();
            await Promise.resolve();
            const after = app.DownloadManager.Restriction(sample);
            const evidence = (await app.AutoDownloadScheduler.Run('all')).details.find(detail => detail.chapter === sample.Title);
            const rule = [...dashboard.querySelectorAll('li')].find(li => li.querySelector('strong')?.textContent === '先読み');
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
