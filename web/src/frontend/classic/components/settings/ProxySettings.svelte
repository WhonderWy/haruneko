<script lang="ts">
    import { Button, NumberInput, Select, SelectItem, TextInput, Toggle } from 'carbon-components-svelte';
    import { ProxyURL } from '../../../../../../app/src/ProxyConfig';
    import { Key } from '../../../../engine/SettingsGlobal';
    import type { Check, Choice, Numeric, Text } from '../../../../engine/SettingsManager';
    import { globalScopeSettings, GlobalSettings } from '../../stores/Settings.svelte';

    const manager = HakuNeko.ProxyManager;
    const enabled = globalScopeSettings.Get<Check>(Key.ProxyEnabled);
    const type = globalScopeSettings.Get<Choice>(Key.ProxyType);
    const host = globalScopeSettings.Get<Text>(Key.ProxyHost);
    const port = globalScopeSettings.Get<Numeric>(Key.ProxyPort);
    let locale = $derived(GlobalSettings.Locale);
    let status = $derived(GlobalSettings.ProxyStatus);
    let active = $state(enabled.Value);
    let testing = $state(false);
    let result = $state.raw<{ route: typeof status; text: string }>();

    $effect(() => {
        const update = (value: boolean) => active = value;
        enabled.Subscribe(update);
        return () => enabled.Unsubscribe(update);
    });

    async function test() {
        const current = status;
        testing = true;
        try {
            const elapsed = await manager.Test();
            result = { route: current, text: locale.Settings_Global_ProxyTestSuccess(String(elapsed)) };
        } catch (error) {
            result = { route: current, text: locale.Settings_Global_ProxyTestFailure(error instanceof Error ? error.message : String(error)) };
        } finally {
            testing = false;
        }
    }
</script>

<section>
    <Toggle labelText={locale.Settings_Global_ProxyEnabled()} toggled={active}
        on:toggle={event => enabled.Value = event.detail.toggled} />
    <p>{locale.Settings_Global_ProxyEnabledInfo()}</p>
    <div class="fields">
        <Select labelText={locale.Settings_Global_ProxyType()} disabled={!active} selected={type.Value}
            on:change={event => type.Value = (event.target as HTMLSelectElement).value}>
            {#each type.Options as option}
                <SelectItem value={option.key} text={locale[option.label]()} />
            {/each}
        </Select>
        <TextInput labelText={locale.Settings_Global_ProxyHost()} disabled={!active} value={host.Value}
            spellcheck={false} on:change={event => host.Value = String(event.detail ?? '')} />
        <NumberInput labelText={locale.Settings_Global_ProxyPort()} disabled={!active} value={port.Value}
            min={port.Min} max={port.Max} allowEmpty on:change={event => port.Value = event.detail ?? 0} />
    </div>
    <div role="status">
        {#if status.state === 'error'}
            {locale.Settings_Global_ProxyError(status.message)}
        {:else if status.state === 'applying'}
            {locale.Settings_Global_ProxyApplying()}
        {:else}
            {status.config.enabled ? locale.Settings_Global_ProxyApplied(ProxyURL(status.config)) : locale.Settings_Global_ProxySystem()}
            {#if status.state === 'waiting'}
                {locale.Settings_Global_ProxyWaiting()}
            {:else if status.config.enabled}
                {testing ? locale.Settings_Global_ProxyTesting() : result?.route === status ? result.text : ''}
            {/if}
        {/if}
    </div>
    <div class="actions">
        {#if status.state === 'error'}
            <Button type="button" kind="secondary" on:click={() => manager.Apply()}>{locale.Settings_Global_ProxyRetry()}</Button>
        {:else}
            <Button type="button" kind="secondary" disabled={!active || testing || status.state !== 'ready'}
                on:click={test}>{locale.Settings_Global_ProxyTest()}</Button>
            <span>{locale.Settings_Global_ProxyTestInfo()}</span>
        {/if}
    </div>
</section>

<style>
    section {
        display: grid;
        gap: 1rem;
        padding: 1rem 2rem;
        overflow-wrap: anywhere;
    }
    .fields, .actions {
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: 1rem;
    }
    .fields :global(.bx--form-item) {
        flex: 1 1 10rem;
    }
    .actions span {
        font-size: 0.875rem;
    }
</style>
