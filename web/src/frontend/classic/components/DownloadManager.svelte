<script lang="ts">
    import { onMount, tick } from 'svelte';
    import { CopyButton } from 'carbon-components-svelte';
    import { Status, type DownloadTask } from '../../../engine/DownloadTask';
    import { downloadKey } from '../../../engine/DownloadManager';
    import type { DownloadQueue } from '../stores/DownloadQueue.svelte';
    import { UiState } from '../stores/UiState.svelte';
    import DownloadDashboard from './DownloadDashboard.svelte';
    import DownloadManagerTask from './DownloadManagerTask.svelte';
    import DownloadPages from './DownloadPages.svelte';
    import DownloadWebsites from './DownloadWebsites.svelte';
    import { needsAttention, websiteStates } from './WebsiteHealth';

    let { queue }: { queue: DownloadQueue } = $props();
    const manager = HakuNeko.DownloadManager;
    const policy = manager.Policy;
    const auto = HakuNeko.AutoDownloadScheduler;
    const tabs = ['Queue', 'Websites', 'Failures', 'Library', 'Indicators', 'Settings', 'Logs'] as const;
    type Tab = typeof tabs[number];
    const initial = UiState.downloadTab === 'Settings & History'
        ? UiState.downloadSubTabs['Settings & History'] === 'history' ? 'Logs' : 'Settings' : UiState.downloadTab;
    let tab = $state<Tab>(tabs.find(name => name === initial) ?? 'Queue');
    const sections = ['downloading', 'scanning', 'scheduled', 'all', 'completed', 'session'] as const;
    let sessionPage = $state(0);
    let completedPage = $state(0);
    const completedGroups = $derived.by(() => {
        if (tab !== 'Queue' || queueSection !== 'completed') return [];
        // Page across chapters so every visible series can start expanded
        // without mounting the entire history of the queue.
        let skip = completedPage * 50;
        let remaining = 50;
        const groups: { key: string; jobs: DownloadTask[] }[] = [];
        for (const group of queue.completed) {
            if (skip >= group.counts.completed) {
                skip -= group.counts.completed;
                continue;
            }
            const jobs = group.completed.slice(skip, skip + remaining);
            groups.push({ key: group.key, jobs });
            remaining -= jobs.length;
            if (!remaining) break;
            skip = 0;
        }
        return groups;
    });
    let queueSection = $state(sections.find(name => name === UiState.downloadSubTabs.Queue) ?? 'downloading');
    function selectSection(name: typeof sections[number]) {
        queueSection = name;
        UiState.SetSubTab('Queue', name);
        panel.scrollTop = 0;
    }
    function navigateSection(event: KeyboardEvent, index: number) {
        const target = { ArrowUp: index - 1, ArrowDown: index + 1, Home: 0, End: sections.length - 1 }[event.key];
        if (target === undefined) return;
        event.preventDefault();
        const name = sections[(target + sections.length) % sections.length];
        document.getElementById(`queue-${name}`).focus();
        selectSection(name);
    }
    // Keep the currently downloading task in view as it changes.
    $effect(() => {
        if (tab !== 'Queue' || queueSection !== 'downloading' || !queue.current) return;
        panel.querySelector(`[data-download-key="${CSS.escape(downloadKey(queue.current.Media))}"]`)
            ?.scrollIntoView({ block: 'nearest' });
    });
    let panel: HTMLDivElement;
    const positions = new Map<Tab, number>();
    let taskerror = $state<DownloadTask>();
    let seriesPage = $state(0);
    let expanded = $state<Record<string, boolean>>({});
    let pages = $state<Record<string, number>>({});
    const counts = $derived(queue.counts);
    let report = $state.raw(auto.Report.Value);
    let warning = $state(policy.storagePause || policy.warning);
    let expandedWarning = $state(false);
    const notice = $derived(warning || report?.error || '');
    const errorType = $derived(notice.match(/\b\w+Error\b/)?.[0]);
    const summary = $derived(errorType && notice.includes(' · ') && !notice.startsWith('Downloads paused:')
        ? `${notice.split(' · ', 1)[0]} · ${errorType}` : notice);
    let now = $state(Date.now());
    let revision = $state(policy.Changed.Value);
    const scheduled = $derived(revision >= 0 ? Object.entries(policy.deferred).sort((a, b) => a[1].at - b[1].at) : []);
    const attention = $derived.by(() => {
        const sites = Object.values(policy.sites);
        return sites.filter(site => needsAttention(websiteStates(site, now))).length;
    });

    // Queue membership changes less often than statuses. Keep the lookup
    // independent of progress, filters and policy notifications.
    const byKey = $derived.by(() => {
        const jobs = new Map<string, DownloadTask>();
        for (const group of queue.groups) {
            for (const job of group.jobs) jobs.set(manager.GetDownloadKey(job), job);
        }
        return jobs;
    });
    function readFailures() {
        return manager.Failures.filter(entry => {
            const job = byKey.get(entry.key);
            return !job || job.Status.Value === Status.Failed || job.Status.Value === Status.Completed;
        });
    }
    let failures = $state.raw(readFailures());
    onMount(() => {
        let frame: number;
        const refresh = () => {
            frame = undefined;
            revision = policy.Changed.Value;
            warning = policy.storagePause || policy.warning;
            now = Date.now();
            failures = readFailures();
        };
        const schedule = () => frame ??= requestAnimationFrame(refresh);
        const updateReport = () => {
            report = auto.Report.Value;
            if (report?.finished) schedule();
        };
        policy.Changed.Subscribe(schedule);
        manager.Queue.Subscribe(schedule);
        auto.Report.Subscribe(updateReport);
        const clock = setInterval(schedule, 30000);
        return () => {
            clearInterval(clock);
            cancelAnimationFrame(frame);
            policy.Changed.Unsubscribe(schedule);
            manager.Queue.Unsubscribe(schedule);
            auto.Report.Unsubscribe(updateReport);
        };
    });

    async function select(next: Tab) {
        if (tab === next) return;
        positions.set(tab, panel.scrollTop);
        taskerror = undefined;
        tab = next;
        UiState.SetDownloadTab(next);
        await tick();
        if (next !== 'Queue' || queueSection !== 'downloading') panel.scrollTop = positions.get(next) ?? 0;
    }
    function navigate(event: KeyboardEvent, index: number) {
        const target = { ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: tabs.length - 1 }[event.key];
        if (target === undefined) return;
        event.preventDefault();
        const next = (target + tabs.length) % tabs.length;
        document.getElementById(`downloads-tab-${next}`).focus();
        void select(tabs[next]);
    }
    function copyErrors(task: DownloadTask) {
        const errors = task.Errors.Value.map(error => `${error.message}\r\n > ${error.stack}`);
        void navigator.clipboard.writeText(`${task.Media.Title}\r\n${errors.join('\r\n-------------------\r\n')}`);
    }
</script>

<div id="downloadmanager">
    <div role="tablist" aria-label="Downloads">
        {#each tabs as name, index}
            {@const badge = name === 'Websites' ? attention : name === 'Failures' ? failures.length : 0}
            <button role="tab" id="downloads-tab-{index}" aria-controls="downloads-panel" aria-selected={name === tab}
                tabindex={name === tab ? 0 : -1} onclick={() => select(name)} onkeydown={event => navigate(event, index)}>
                {name}{#if badge}<strong>{badge}</strong>{/if}
            </button>
        {/each}
    </div>
    <div role="tabpanel" tabindex="0" id="downloads-panel" aria-labelledby="downloads-tab-{tabs.indexOf(tab)}" bind:this={panel}>
        {#if tab === 'Queue'}
            <div class="vlayout">
                <div class="vtabs" role="tablist" aria-orientation="vertical" aria-label="Queue">
                    {#each sections as name, index}
                        <button role="tab" type="button" id="queue-{name}" aria-selected={queueSection === name}
                            tabindex={queueSection === name ? 0 : -1} onkeydown={event => navigateSection(event, index)}
                             onclick={() => selectSection(name)}>{name === 'session' ? 'This session' : name[0].toUpperCase() + name.slice(1)}{name === 'scheduled' ? ` (${scheduled.length})` : ''}</button>
                    {/each}
                </div>
                <div class="vpanel" role="tabpanel" aria-labelledby="queue-{queueSection}" tabindex="0">
                {#if queueSection === 'downloading'}
                    {#each queue.active as job (job)}
                        <div data-download-key={downloadKey(job.Media)}>
                            <b>{job.Media.Parent.Title}</b>
                            <DownloadManagerTask {job} bind:taskerror />
                        </div>
                    {:else}
                        <p class="empty">Nothing downloading.</p>
                    {/each}
                {:else if queueSection === 'scheduled'}
                    {#each scheduled as [key, request] (key)}
                        <div class="scanrow">
                            <b>{request.site} · {request.title}</b>
                            <p>{request.mode === 'check' ? 'Sync' : request.mode === 'all' ? 'Download' : 'Automatic check'} · {new Date(request.at).toLocaleString()}</p>
                            <button class="dm-btn" disabled={!!report && !report.finished} onclick={() => auto.RunNow(key)}>Run now</button>
                            <button class="dm-btn" onclick={() => auto.CancelDeferred(key)}>Cancel</button>
                        </div>
                    {:else}
                        <p class="empty">No scans waiting for an update.</p>
                    {/each}
                {:else if queueSection === 'scanning'}
                    {#each report?.active ?? [] as scan (scan.site)}
                        <div class="scanrow">
                            <b>{scan.website || scan.site} · {scan.series}</b>
                            <div class="statusline">
                                {#if scan.total}
                                    <progress aria-label={scan.series} max={scan.total} value={scan.inspected}></progress>
                                    <span>{scan.inspected}/{scan.total}</span>
                                {:else}
                                    <progress aria-label={scan.series}></progress>
                                {/if}
                                <span>{scan.stage} · {scan.found} found · {scan.queued} queued</span>
                            </div>
                        </div>
                    {:else}
                        <p class="empty">{report && !report.finished ? report.current : 'Nothing scanning.'}</p>
                    {/each}
                {:else if queueSection === 'session'}
                    <DownloadPages count={queue.session.length} bind:page={sessionPage} label="This session" />
                    {#each queue.session.slice(sessionPage * 50, (sessionPage + 1) * 50) as job (job)}
                        <b>{new Date(job.CompletedAt).toLocaleTimeString()} · {job.Media.Parent.Parent.Title} · {job.Media.Parent.Title}</b>
                        <DownloadManagerTask {job} bind:taskerror />
                    {:else}
                        <p class="empty">No downloads completed this session.</p>
                    {/each}
                {:else if queueSection === 'completed'}
                    <DownloadPages count={counts.completed} bind:page={completedPage} label="Completed" />
                    {#each completedGroups as group (group.key)}
                        {@const series = group.jobs[0].Media.Parent}
                        {@const open = expanded[`completed:${group.key}`] ?? true}
                        <button class="series" aria-expanded={open} onclick={() => expanded[`completed:${group.key}`] = !open}>
                            <b>{open ? '▾' : '▸'} {series.Title} · {series.Parent.Title}</b>
                            <span>{group.jobs.length} completed</span>
                        </button>
                        {#if open}
                            {#each group.jobs as job (job)}
                                <DownloadManagerTask {job} bind:taskerror />
                            {/each}
                        {/if}
                    {:else}
                        <p class="empty">No completed tasks.</p>
                    {/each}
                {:else}
                    <DownloadPages count={queue.groups.length} bind:page={seriesPage} label="Series" />
                    {#each queue.groups.slice(seriesPage * 50, (seriesPage + 1) * 50) as group (group.key)}
                        {@const { key, jobs, counts: stats } = group}
                        {@const series = jobs[0].Media.Parent}
                        {@const active = stats.downloading + stats.processing}
                        <button class="series" aria-expanded={!!expanded[key]} onclick={() => {
                            pages[key] ??= 0;
                            expanded[key] = !expanded[key];
                        }}>
                            <b>{expanded[key] ? '▾' : '▸'} {series.Title} · {series.Parent.Title}</b>
                            <span>{stats.completed}/{jobs.length} completed · {active} active · {stats.paused} paused · {stats.failed} failed</span>
                            <span class="bar">
                                <span style:width="{100 * stats.completed / jobs.length}%"></span>
                                <span style:width="{100 * active / jobs.length}%"></span>
                                <span style:width="{100 * stats.failed / jobs.length}%"></span>
                            </span>
                        </button>
                        {#if expanded[key]}
                            <DownloadPages count={jobs.length} bind:page={pages[key]} label={series.Title} />
                            {#each jobs.slice(pages[key] * 50, (pages[key] + 1) * 50) as job (job)}
                                <DownloadManagerTask {job} bind:taskerror />
                            {/each}
                        {/if}
                    {:else}
                        <p class="empty">No tasks in queue.</p>
                    {/each}
                {/if}
                </div>
            </div>
        {/if}
        <DownloadWebsites active={tab === 'Websites'} {now} {revision} />
        <DownloadDashboard {tab} {failures} {revision} {report} {counts} {now} onTab={select} />
    </div>
    <footer>
        <div class="statusline">
            <progress aria-label="Chapters completed" max={queue.total || 1} value={counts.completed}></progress>
            <span>{report?.active.length ?? 0} scanning · {scheduled.length} scheduled · {counts.downloading} downloading · {queue.waiting} waiting to save · {counts.processing - queue.waiting} saving · {counts.queued} queued · {counts.paused} paused · {counts.completed} completed · {counts.failed} failed</span>
        </div>
        {#if report}
            <div class="statusline">
                <progress aria-label="Series checked" max={report.total || 1} value={report.checked + report.failed + report.skippedSeries}></progress>
                <span>{report.cancelled ? 'Stopped · ' : ''}{report.checked + report.failed + report.skippedSeries}/{report.total} series processed · {report.checked} checked · {report.skippedSeries} skipped · {report.failed} errors · {report.found} candidates · {report.accepted} queued</span>
            </div>
        {/if}
        {#if notice}
            <div class="statusline warning">
                <span role="status" title={notice}>{summary}</span>
                <button aria-expanded={expandedWarning} onclick={() => expandedWarning = !expandedWarning}>{expandedWarning ? 'Hide details' : 'Details'}</button>
                <CopyButton text="Copy message" title="Copy full message" copy={() => navigator.clipboard.writeText(notice)} />
            </div>
            {#if expandedWarning}<div class="detail">{notice}</div>{/if}
        {/if}
    </footer>
    {#if taskerror}
        <aside id="taskerrors">
            <button title="Closes the error panel and returns to the queue." onclick={() => taskerror = undefined}>Close errors</button>
            <CopyButton text="Copy error messages" title="Copies the full error text for a bug report." copy={() => copyErrors(taskerror)} />
            <h4>{taskerror.Media.Title}</h4>
            {#each taskerror.Errors.Value as error}
                <div>{error.message}</div>
                <pre>{error.stack}</pre>
                <hr />
            {/each}
        </aside>
    {/if}
</div>

<style>
    #downloadmanager { flex: 1; min-height: 0; display: flex; flex-direction: column; overflow-wrap: anywhere; font-size: .875rem; }
    footer { flex: none; border-top: 1px solid var(--cds-border-subtle); padding-top: .4rem; }
    .warning span { flex: 1; min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; color: var(--cds-support-warning, #f1c21b); }
    .detail { max-height: 5rem; overflow: auto; white-space: pre-wrap; }
    .vlayout { display: grid; grid-template-columns: 10rem minmax(0, 1fr); gap: 1rem; align-items: start; }
    .vtabs { display: flex; flex-direction: column; gap: .25rem; position: sticky; top: 0; }
    .vtabs button { height: 2.25rem; padding: 0 .75rem; text-align: left; color: inherit; background: var(--cds-layer, #333);
        border: 1px solid var(--cds-border-strong, #888); border-left: 3px solid transparent; cursor: pointer; }
    .vtabs button[aria-selected='true'] { border-left-color: var(--cds-link-primary, #78a9ff); background: var(--cds-layer-hover, #555); }
    .vtabs button:hover { background: var(--cds-layer-hover, #555); }
    .vpanel { min-width: 0; }
    .scanrow { padding: .75rem; margin-bottom: .5rem; background: var(--cds-layer, #333); }
    .statusline { display: flex; align-items: center; gap: .75rem; }
    .statusline progress { flex: 1; min-width: 8rem; }
    [role=tablist] { display: flex; flex: none; overflow-x: auto; border-bottom: 1px solid var(--cds-border-subtle); }
    [role=tab] { flex: 1 0 auto; border: none; border-bottom: 3px solid transparent; padding: .75rem; }
    [role=tab][aria-selected=true] { border-color: var(--cds-link-primary, #78a9ff); font-weight: 600; }
    strong { margin-left: .4rem; border-radius: 1rem; padding: .1rem .4rem; background: var(--cds-support-warning, #f1c21b); color: #161616; }
    #downloads-panel { overflow: auto; flex: 1; padding: .5rem .25rem 1rem; }
    #downloadmanager :global(button:not(.bx--btn, .bx--copy-btn)) { cursor: pointer; }
    [role=tab], .series {
        color: inherit; background: var(--cds-layer, #333); min-height: 2rem;
    }
    #downloadmanager :global(button:disabled) { opacity: .55; cursor: default; }
    #downloadmanager :global(:focus-visible) { outline: 2px solid var(--cds-focus, #78a9ff); outline-offset: -2px; }
    [role=tab]:hover, .series:hover { background: var(--cds-layer-hover, #555); }
    .series { display: flex; gap: .5rem; flex-wrap: wrap; width: 100%; justify-content: space-between; text-align: left;
        border: none; padding: .75rem; margin-bottom: .25rem; }
    .bar { display: flex; width: 100%; height: .5rem; background: var(--cds-background-active); }
    .bar span:first-child { background: var(--cds-support-success); }
    .bar span:nth-child(2) { background: var(--cds-link-primary); }
    .bar span:last-child { background: var(--cds-support-error); }
    .empty { padding: 2rem; text-align: center; }
    #taskerrors { position: absolute; inset: 0 0 0 35%; z-index: 1; padding: 1rem; overflow: auto;
        background: var(--cds-layer, #333); border-left: 3px solid var(--cds-border-subtle-selected); }
</style>
