<script lang="ts">
    import { onMount, tick } from 'svelte';
    import { CopyButton } from 'carbon-components-svelte';
    import Clean from 'carbon-icons-svelte/lib/Clean.svelte';
    import CopyLink from 'carbon-icons-svelte/lib/CopyLink.svelte';
    import DocumentImport from 'carbon-icons-svelte/lib/DocumentImport.svelte';
    import RetryFailed from 'carbon-icons-svelte/lib/RetryFailed.svelte';
    import TrashCan from 'carbon-icons-svelte/lib/TrashCan.svelte';
    import { Status, type DownloadTask } from '../../../engine/DownloadTask';
    import type { DownloadQueue } from '../stores/DownloadQueue.svelte';
    import { UiState } from '../stores/UiState.svelte';
    import DownloadAll from './DownloadAll.svelte';
    import DownloadDashboard from './DownloadDashboard.svelte';
    import DownloadManagerTask from './DownloadManagerTask.svelte';
    import DownloadPages from './DownloadPages.svelte';
    import DownloadWebsites from './DownloadWebsites.svelte';
    import MultiURLImportModal from './MultiURLImportModal.svelte';
    import { needsAttention, websiteStates } from './WebsiteHealth';

    let { queue, onClearFinished, onRetryFailed, onDeleteAll }: {
        queue: DownloadQueue;
        onClearFinished: () => void;
        onRetryFailed: () => void;
        onDeleteAll: () => void;
    } = $props();
    const manager = HakuNeko.DownloadManager;
    const policy = manager.Policy;
    const auto = HakuNeko.AutoDownloadScheduler;
    const tabs = ['Queue', 'Websites', 'Failures', 'Library', 'Indicators', 'Settings & History'] as const;
    type Tab = typeof tabs[number];
    let tab = $state<Tab>((tabs as readonly string[]).includes(UiState.downloadTab) ? UiState.downloadTab as Tab : 'Queue');
    let addMediaOpen = $state(false);
    let isMultiURLModalOpen = $state(false);
    let panel: HTMLDivElement;
    const positions = new Map<Tab, number>();
    let taskerror = $state<DownloadTask>();
    let seriesPage = $state(0);
    let expanded = $state<Record<string, boolean>>({});
    let pages = $state<Record<string, number>>({});
    const counts = $derived(queue.counts);
    let report = $state.raw(auto.Report.Value);
    let paused = $state(policy.settings.paused);
    let warning = $state(policy.warning);
    let now = $state(Date.now());
    let revision = $state(policy.Changed.Value);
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
            paused = policy.settings.paused;
            warning = policy.warning;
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
        UiState.setDownloadTab(next);
        await tick();
        panel.scrollTop = positions.get(next) ?? 0;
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

<MultiURLImportModal bind:isModalOpen={isMultiURLModalOpen} />
<div id="downloadmanager">
    <header>
        <div class="toolbar">
            <div class="menuwrap">
                <button class="dm-btn" title="As a user starting from a link, I want to add a series directly, so I do not have to browse the site list." aria-haspopup="menu" aria-expanded={addMediaOpen} onclick={() => addMediaOpen = !addMediaOpen}>Add media</button>
                {#if addMediaOpen}
                    <div class="menu" role="menu">
                        <button role="menuitem" title="As a user who copied a manga URL, I want to paste it, so the series opens straight away." onclick={() => { addMediaOpen = false; document.dispatchEvent(new Event('media-paste-url')); }}><CopyLink size={16} /> Paste media link</button>
                        <button role="menuitem" title="As a user with many URLs, I want to import them all at once, so I do not paste them one by one." onclick={() => { addMediaOpen = false; isMultiURLModalOpen = true; }}><DocumentImport size={16} /> Import multiple URLs</button>
                    </div>
                {/if}
            </div>
            <DownloadAll inline />
            <button class="dm-btn" title="As a user who needs the queue quiet, I want to pause or resume every download at once, so I control the whole queue." onclick={() => manager.Control(paused ? 'resume' : 'pause')}>{paused ? 'Resume all' : 'Pause all'}</button>
            <button class="dm-btn icon" title="Clear finished tasks from the queue" aria-label="Clear finished tasks" onclick={onClearFinished}><Clean size={16} /></button>
            <button class="dm-btn icon" title="Retry all failed tasks" aria-label="Retry failed tasks" onclick={onRetryFailed}><RetryFailed size={16} /></button>
            <button class="dm-btn icon" title="Delete all tasks and discard their unfinished pages" aria-label="Delete all tasks" onclick={onDeleteAll}><TrashCan size={16} /></button>
            <span class="divider" aria-hidden="true"></span>
            <button class="dm-btn" disabled={!!report && !report.finished} title="Refresh chapter lists only — queues nothing" onclick={() => auto.Run('check')}>Check for updates</button>
            {#if report?.finished}<span class="lastcheck">Last check {new Date(report.finished).toLocaleString()}</span>{/if}
        </div>
        <div class="statusline">
            <progress aria-label="Chapters completed" max={queue.total || 1} value={counts.completed}></progress>
            <span>{counts.downloading + counts.processing} active · {counts.queued} queued · {counts.paused} paused · {counts.completed} completed · {counts.failed} failed</span>
        </div>
        {#if warning}<p role="status">{warning}</p>{/if}
    </header>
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
        <DownloadWebsites active={tab === 'Websites'} {now} {revision} />
        <DownloadDashboard {tab} {failures} {revision} {report} {counts} onTab={select} />
    </div>
    {#if taskerror}
        <aside id="taskerrors">
            <button title="As a user done reading the errors, I want to close this panel, so I can get back to the queue." onclick={() => taskerror = undefined}>Close errors</button>
            <CopyButton text="Copy error messages" title="As a user reporting a bug, I want to copy the full error text, so I can paste it into a report." copy={() => copyErrors(taskerror)} />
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
    header { flex-shrink: 0; padding-bottom: .25rem; }
    .toolbar { display: flex; align-items: center; flex-wrap: wrap; gap: .5rem; margin-block: .5rem; }
    .statusline { display: flex; align-items: center; gap: .75rem; }
    .statusline progress { flex: 1; min-width: 8rem; }
    .dm-btn { height: 2.25rem; padding: 0 .75rem; display: inline-flex; align-items: center; justify-content: center; gap: .4rem;
        color: inherit; background: var(--cds-layer, #333); border: 1px solid var(--cds-border-strong, #888); cursor: pointer; }
    :global(.dm-btn.icon) { width: 2.25rem; padding: 0; }
    .dm-btn:hover:enabled { background: var(--cds-layer-hover, #555); }
    .dm-btn:disabled { opacity: .55; cursor: default; }
    #downloadmanager :global(.inline > button) { height: 2.25rem; padding: 0 .75rem; }
    .menuwrap { position: relative; display: inline-flex; }
    .menu { position: absolute; top: calc(100% + .25rem); left: 0; z-index: 10; display: flex; flex-direction: column; min-width: 14rem;
        background: var(--cds-layer, #333); border: 1px solid var(--cds-border-strong, #888); }
    .menu button { display: flex; align-items: center; gap: .5rem; height: 2.25rem; padding: 0 .75rem; color: inherit; background: transparent; border: none; cursor: pointer; text-align: left; }
    .menu button:hover { background: var(--cds-layer-hover, #555); }
    .divider { align-self: stretch; width: 1px; margin: .25rem 0; background: var(--cds-border-strong, #888); }
    .lastcheck { color: var(--cds-text-secondary); font-size: .8rem; }
    [role=tablist] { display: flex; flex: none; overflow-x: auto; border-bottom: 1px solid var(--cds-border-subtle); }
    [role=tab] { flex: 1 0 auto; border: none; border-bottom: 3px solid transparent; padding: .75rem; }
    [role=tab][aria-selected=true] { border-color: var(--cds-link-primary, #78a9ff); font-weight: 600; }
    strong { margin-left: .4rem; border-radius: 1rem; padding: .1rem .4rem; background: var(--cds-support-warning, #f1c21b); color: #161616; }
    [role=tabpanel] { overflow: auto; flex: 1; padding: .5rem .25rem 1rem; }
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
