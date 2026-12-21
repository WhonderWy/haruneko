import { it } from 'vitest';
import { FrontendFixture } from '../../test/FrontendFixture';
import type { MangaPlugin } from './providers/MangaPlugin';

it.skipIf(!process.env.BENCH_DOWNLOADS)('measures the Classic download popup', { timeout: 180000 }, async () => {
    const fixture = new FrontendFixture();
    await fixture.Reset('classic', '#tasksstatus');
    const page = await fixture.GetPage();
    const session = await page.createCDPSession();
    const heap = async () => {
        await session.send('HeapProfiler.collectGarbage');
        return Math.round((await page.metrics()).JSHeapUsedSize / 1024);
    };
    for (const size of [100, 1000, 10000]) {
        await page.evaluate(async count => {
            const app = window.HakuNeko;
            const manager = app.DownloadManager;
            const site = app.PluginController.WebsitePlugins.find(s => s.Identifier === 'sheep-scanlations') as MangaPlugin;
            await manager.Control('pause');
            const series = Array.from({ length: count / 100 }, (_, i) => site.CreateEntry(`bench-${i}`, `Series ${i}`));
            await manager.EnqueueWithOptions(series.flatMap(parent => Array.from({ length: 100 }, (_, i) => parent.CreateEntry(`${i}`, `Chapter ${i}`))));
            manager.Policy.history = Array.from({ length: 1000 }, (_, i) => ({
                time: Date.now(), site: site.Identifier, series: 'Benchmark', chapter: `${i}`, result: 'completed'
            }));
            const failures = Array.from({ length: count }, (_, i) => ({
                key: `error-${i}`, status: 'failed', attemptCount: 1, nextAttempt: Date.now(), failure: {
                    site: site.Identifier, series: 'error', id: `${i}`, reason: 'server', title: 'Benchmark', chapter: `Chapter ${i}`
                }
            }));
            Object.defineProperty(manager, 'Failures', { configurable: true, value: failures });
        }, size);
        const base = await heap();
        const stats = await page.evaluate(async () => {
            const manager = window.HakuNeko.DownloadManager;
            const frame = () => new Promise(requestAnimationFrame);
            const start = performance.now();
            document.querySelector<HTMLElement>('#tasksstatus').click();
            await frame();
            await frame();
            const opened = performance.now();
            const modal = document.querySelector('#downloadmanager');
            const nodes = modal.querySelectorAll('*').length;
            const job = manager.Queue.Value[0];
            const status = performance.now();
            for (let n = 0; n < 10; n++) {
                job.Pause();
                job.Resume();
            }
            await Promise.resolve();
            const burst = performance.now() - status;
            const switches = [];
            for (const tab of modal.querySelectorAll<HTMLButtonElement>('[role=tab]')) {
                const t = performance.now();
                tab.click();
                await frame();
                await frame();
                switches.push([tab.id, Math.round(performance.now() - t)]);
            }
            modal.querySelector<HTMLButtonElement>('[role=tab]')?.click();
            await frame();
            return { nodes, openMs: Math.round(opened - start), burstMs: burst.toFixed(1), switches };
        });
        const deltaKiB = await heap() - base;
        console.log({ size, deltaKiB, ...stats });
        await page.evaluate(() => document.querySelector('#downloadmanager').closest('.bx--modal').querySelector<HTMLButtonElement>('.bx--modal-close').click());
        await page.waitForSelector('#downloadmanager', { hidden: true });
    }
});
