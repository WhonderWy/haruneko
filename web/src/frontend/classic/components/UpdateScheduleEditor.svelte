<script lang="ts">
    import { defaultSchedule, suggestSchedule, updateTime, type UpdateSchedule } from '../../../engine/UpdateSchedule';

    let { value, inherited = defaultSchedule, times, save, now }: {
        value?: UpdateSchedule; inherited?: UpdateSchedule; times?: number[];
        save: (value?: UpdateSchedule) => void; now: number;
    } = $props();
    const weekdays = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
    const zones = ['UTC', ...Intl.supportedValuesOf('timeZone')];
    const current = $derived(value ?? inherited);
    const next = $derived(updateTime(current, now, false));
    const suggestion = $derived(times && suggestSchedule(times, current.zone));
    function change(update: Partial<UpdateSchedule>) {
        save({ ...current, ...update });
    }
    function describe(schedule: UpdateSchedule) {
        const when = schedule.frequency === 'weekly' ? `Every ${weekdays[schedule.weekday - 1]}`
            : schedule.frequency === 'monthly' ? schedule.date ? `Monthly on day ${schedule.date}` : 'Last day of each month' : 'Daily';
        return `${when} at ${schedule.time} · ${schedule.zone}`;
    }
</script>

<fieldset>
    <legend>Usually updates at</legend>
    <div>
        <label>Schedule
            <select value={value ? 'custom' : 'inherit'} onchange={e => save(e.currentTarget.value === 'custom' ? { ...current } : undefined)}>
                <option value="inherit">{times ? 'Use website schedule' : 'Use default'}</option>
                <option value="custom">Custom</option>
            </select>
        </label>
        {#if value}
            <label>Frequency
                <select value={current.frequency} onchange={e => change({ frequency: e.currentTarget.value as UpdateSchedule['frequency'] })}>
                    <option value="daily">Daily</option>
                    <option value="weekly">Weekly</option>
                    <option value="monthly">Monthly</option>
                </select>
            </label>
            {#if current.frequency === 'weekly'}
                <label>Weekday
                    <select value={current.weekday} onchange={e => change({ weekday: Number(e.currentTarget.value) })}>
                        {#each weekdays as day, i}<option value={i + 1}>{day}</option>{/each}
                    </select>
                </label>
            {:else if current.frequency === 'monthly'}
                <label>Day of month
                    <select value={current.date} onchange={e => change({ date: Number(e.currentTarget.value) })}>
                        <option value={0}>Last day</option>
                        {#each Array(31) as _, i}<option value={i + 1}>{i + 1}</option>{/each}
                    </select>
                </label>
            {/if}
            <label>Time<input type="time" required value={current.time}
                onchange={e => e.currentTarget.reportValidity() && change({ time: e.currentTarget.value })} /></label>
            <label>Time zone
                <select value={current.zone} onchange={e => change({ zone: e.currentTarget.value })}>
                    {#each zones as zone}<option value={zone}>{zone}</option>{/each}
                </select>
            </label>
        {:else}
            <span>{describe(current)}</span>
        {/if}
    </div>
    <p>Next expected update in your time zone: {new Date(next).toLocaleString()}</p>
    {#if suggestion}
        <p>Suggested: {describe(suggestion.schedule)} · {suggestion.confidence}% of intervals matched across {suggestion.samples} download days.
            Download times may differ from release times.</p>
        <button class="dm-btn" onclick={() => save(suggestion.schedule)}>Apply suggestion</button>
    {/if}
</fieldset>

<style>
    fieldset { margin: 1rem 0; min-width: 0; }
    legend { font-weight: 600; margin-bottom: .5rem; }
    div { display: flex; flex-wrap: wrap; align-items: end; gap: .75rem; }
    label { display: grid; gap: .25rem; max-width: 100%; }
    select, input { font: inherit; color: inherit; background: var(--cds-field, #333); border: 0; border-bottom: 1px solid currentColor; height: 2rem; padding: 0 .5rem; }
    p { margin: .5rem 0; font-size: .85rem; }
</style>
