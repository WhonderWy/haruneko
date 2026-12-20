<script lang="ts">
    import {
        InlineNotification,
        Modal,
        Tabs,
        Tab,
        TabContent,
    } from 'carbon-components-svelte';
    import SettingsViewer from './SettingsViewer.svelte';
    import ProxySettings from './ProxySettings.svelte';
    import { frontendClassicSettings, frontendClassicSettingsViewer, GlobalSettings, globalScopeSettings } from '../../stores/Settings.svelte';
    import { Key } from '../../../../engine/SettingsGlobal';

    const rpc = new Set<string>([Key.RPCEnabled, Key.RPCPort, Key.RPCSecret]);
    const network = new Set<string>([...rpc, Key.ProxyEnabled, Key.ProxyType, Key.ProxyHost, Key.ProxyPort]);

    interface Props {
        isSettingsModalOpen: boolean;
        selectedTab: number;
    };
    let { isSettingsModalOpen = $bindable(false), selectedTab = 0}: Props  = $props();
</script>

<Modal
    id="settingModal"
    size="lg"
    bind:open={isSettingsModalOpen}
    passiveModal
    modalHeading="Settings"
    on:click:button--secondary={() => (isSettingsModalOpen = false)}
    on:open
    on:close
    hasForm
>
    <Tabs type="container" bind:selected={selectedTab}>
        <Tab label="General" />
        <Tab label="Interface" />
        <Tab label="Viewer" />
        <Tab label={GlobalSettings.Locale.Settings_Global_Network()} />
        <Tab label="Trackers" />
        {#snippet content()}
            <TabContent class="settingtab">
                <SettingsViewer settings={[...globalScopeSettings].filter(s => !network.has(s.ID))} />
            </TabContent>
            <TabContent class="settingtab">
                <SettingsViewer
                    settings={[
                        ...frontendClassicSettings,
                    ]}
                />
            </TabContent>
            <TabContent class="settingtab">
                <SettingsViewer
                    settings={[
                        ...frontendClassicSettingsViewer,
                    ]}
                />
            </TabContent>
            <TabContent class="settingtab">
                <ProxySettings />
                <SettingsViewer settings={[...globalScopeSettings].filter(s => rpc.has(s.ID))} />
            </TabContent>
            <TabContent class="settingtab">
                <InlineNotification
                    kind="warning"
                    title="Not implemented"
                    subtitle="Trackers are currently not used (yet)"
                />
                {#each [...window.HakuNeko.PluginController.InfoTrackers].filter((tracker) => [...tracker.Settings].length > 0) as tracker}
                    <h4>{tracker.Title}</h4>
                    <SettingsViewer settings={[...tracker.Settings]} />
                {/each}
            </TabContent>
        {/snippet}
    </Tabs>
</Modal>

<style>
    :global(#settingModal .settingtab) {
        height: 70vh;
    }
</style>
