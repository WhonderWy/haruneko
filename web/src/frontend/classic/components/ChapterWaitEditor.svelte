<script lang="ts">
    import { maxChapterWait, type ChapterWait } from '../../../engine/DownloadPolicy';

    let { wait, save, inherited, useGlobal }: {
        wait: ChapterWait;
        save: (value: ChapterWait) => void;
        inherited?: boolean;
        useGlobal?: () => void;
    } = $props();
    const uid = $props.id();

    function change(input: HTMLInputElement, key: 'min' | 'max') {
        if (!input.reportValidity()) {
            input.valueAsNumber = wait[key];
            return;
        }
        const value = input.valueAsNumber;
        save(key === 'min' ? { ...wait, min: value, max: Math.max(value, wait.max) } : { ...wait, max: value });
    }
</script>

<div class={['wait', { website: !!useGlobal }]}>
    <label for={uid}>Wait between chapters (ms)</label>
    <div class="controls">
        <select id={uid} value={wait.mode} disabled={inherited} onchange={e => save({ ...wait, mode: e.currentTarget.value as ChapterWait['mode'] })}>
            <option value="flat">Flat</option>
            <option value="random">Random</option>
            <option value="progressive">Progressive</option>
        </select>
        <input type="number" aria-label={wait.mode === 'flat' ? 'Delay (ms)' : 'Minimum wait (ms)'}
            min="0" max={wait.mode === 'flat' ? maxChapterWait : wait.max} required disabled={inherited}
            value={wait.min} onchange={e => change(e.currentTarget, 'min')} />
        {#if wait.mode !== 'flat'}
            <span>to</span>
            <input type="number" aria-label="Maximum wait (ms)" min={wait.min} max={maxChapterWait} required disabled={inherited}
                value={wait.max} onchange={e => change(e.currentTarget, 'max')} />
        {/if}
    </div>
    {#if useGlobal}
        <label class="inherit"><input type="checkbox" checked={inherited}
            onchange={e => e.currentTarget.checked ? useGlobal() : save({ ...wait })} /> Use global settings</label>
    {/if}
    {#if wait.mode === 'progressive'}
        <small>Doubles after each chapter and resets when the website’s queue empties.</small>
    {/if}
</div>

<style>
    .wait {
        display: grid; grid-column: 1 / -1; align-items: center; gap: .25rem 1rem;
        grid-template-columns: minmax(12rem, 16rem) minmax(0, 1fr);
        grid-template-columns: subgrid;
    }
    .website { grid-template-columns: auto minmax(0, 1fr) auto; margin-block: .75rem; }
    label { line-height: 1.3; }
    .inherit { grid-area: 1 / 3; display: flex; align-items: center; gap: .5rem; }
    .controls { display: flex; align-items: center; gap: .5rem; min-width: 0; }
    select, input[type=number] {
        box-sizing: border-box; min-width: 0; padding: .4rem;
        color: inherit; border: 1px solid var(--cds-border-strong, #888); background: var(--cds-layer, #333);
    }
    select { flex: 0 0 7rem; padding-block: .3rem; align-self: stretch; }
    input[type=number] { flex: 0 1 6rem; font-variant-numeric: tabular-nums; }
    :disabled { opacity: .75; }
    span, small { color: var(--cds-text-secondary); font-size: .875rem; }
    small { grid-column: 2 / -1; font-size: .75rem; line-height: 1.4; }
    @container (width < 46rem) {
        .website { grid-template-columns: auto 1fr; }
        .inherit { grid-area: 2 / 2; }
    }
    @container (width < 38rem) {
        .wait { grid-template-columns: minmax(0, 1fr); }
        .inherit, small { grid-area: auto; }
    }
</style>
