<script lang="ts">
    import { maxChapterWait, type ChapterWait } from '../../../engine/DownloadPolicy';

    let { wait, save, inherited, useGlobal }: {
        wait: ChapterWait;
        save: (value: ChapterWait) => void;
        inherited?: boolean;
        useGlobal?: () => void;
    } = $props();

    function change(input: HTMLInputElement, key: 'min' | 'max') {
        if (!input.reportValidity()) {
            input.valueAsNumber = wait[key];
            return;
        }
        const value = input.valueAsNumber;
        save(key === 'min' ? { ...wait, min: value, max: Math.max(value, wait.max) } : { ...wait, max: value });
    }
</script>

<div class="wait">
    <label>Wait between chapters (ms)
        <select value={wait.mode} disabled={inherited} onchange={e => save({ ...wait, mode: e.currentTarget.value as ChapterWait['mode'] })}>
            <option value="flat">Flat</option>
            <option value="random">Random</option>
            <option value="progressive">Progressive</option>
        </select>
    </label>
    <label>{wait.mode === 'flat' ? 'Delay (ms)' : 'Minimum (ms)'}
        <input type="number" min="0" max={wait.mode === 'flat' ? maxChapterWait : wait.max} required disabled={inherited}
            value={wait.min} onchange={e => change(e.currentTarget, 'min')} />
    </label>
    {#if wait.mode !== 'flat'}
        <label>Maximum (ms)
            <input type="number" min={wait.min} max={maxChapterWait} required disabled={inherited}
                value={wait.max} onchange={e => change(e.currentTarget, 'max')} />
        </label>
    {/if}
    {#if useGlobal}
        <label class="inherit"><input type="checkbox" checked={inherited}
            onchange={e => e.currentTarget.checked ? useGlobal() : save({ ...wait })} /> Use global settings</label>
    {/if}
</div>
{#if wait.mode === 'progressive'}
    <small>The wait doubles after each chapter up to the maximum and resets when the website’s queue empties.</small>
{/if}

<style>
    .wait { display: flex; gap: .75rem; align-items: end; margin-block: .75rem; }
    label { min-width: 0; line-height: 1.3; }
    .inherit { align-self: center; }
    select, input[type=number] {
        display: block; width: 100%; margin-top: .35rem; padding: .4rem;
        color: inherit; border: 1px solid var(--cds-border-strong, #888); background: var(--cds-layer, #333);
    }
    input[type=number] { max-width: 8rem; }
    :disabled { opacity: .75; }
    small { color: var(--cds-text-secondary); }
</style>
