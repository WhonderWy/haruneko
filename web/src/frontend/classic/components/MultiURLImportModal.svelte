<script lang="ts">
    import { Modal, TextArea, InlineLoading, Tag } from 'carbon-components-svelte';

    import { Store as UI } from '../stores/Stores.svelte';

    export let isModalOpen = false;

    let urls = '';
    let importResult: Promise<any>;
    let pressedButton: undefined | { text: string } = undefined;
    const importButtonInfo = { text: 'Import' };

    function OnSecondaryButtonClick(event: CustomEvent<{ text: string }>) {
        console.log('[MultiURL] Button clicked:', event.detail.text, 'urls:', urls.length);
        if (event.detail.text === importButtonInfo.text && urls.trim()) {
            pressedButton = importButtonInfo;
            console.log('[MultiURL] Calling ImportURLs');
            importResult = window.HakuNeko.MultiURLPlugin.ImportURLs(urls).then(result => {
                console.log('[MultiURL] ImportURLs completed:', result);
                UI.selectedPlugin = window.HakuNeko.MultiURLPlugin;
                document.dispatchEvent(new Event('media-list-reload'));
                return result;
            }).catch(error => {
                console.error('[MultiURL] ImportURLs error:', error);
                throw error;
            });
        } else {
            console.log('[MultiURL] Condition failed');
        }
    }

    function OnClose() {
        urls = '';
        importResult = undefined;
        pressedButton = undefined;
        isModalOpen = false;
    }
</script>

<Modal
    id="multiUrlModal"
    size="lg"
    bind:open={isModalOpen}
    on:open
    on:close
    on:submit
    modalHeading="Import Multiple URLs"
    preventCloseOnClickOutside
    primaryButtonText="Close"
    secondaryButtons={[importButtonInfo]}
    on:click:button--primary={OnClose}
    on:click:button--secondary={OnSecondaryButtonClick}
>
    <p>Paste multiple manga URLs (one per line). Each URL will be routed to its corresponding plugin.</p>

    <TextArea
        bind:value={urls}
        placeholder="https://example.com/manga/1&#10;https://example.com/manga/2&#10;https://example.org/comic/3"
        rows={10}
    />

    {#if pressedButton === importButtonInfo}
        {#await importResult}
            <InlineLoading
                status="active"
                description="Importing URLs..."
            />
        {:then results}
            {#if results.cancelled}
                <InlineLoading status="error" description="User canceled" />
            {:else}
                <InlineLoading
                    status="finished"
                    description="Import completed"
                />
                <div>
                    <Tag type="cyan">
                        ({results.total})
                    </Tag> total URLs
                </div>
                <div>
                    <Tag type="green">
                        ({results.imported})
                    </Tag> imported
                </div>
                <div>
                    <Tag type="cool-gray">
                        ({results.skipped})
                    </Tag> skipped (duplicates)
                </div>
                <div>
                    <Tag type="red">
                        ({results.errors})
                    </Tag> errors
                </div>
                {#if results.errors > 0}
                    <p style="color: var(--cds-text-error); margin-top: 0.5em;">Check console for error details.</p>
                {/if}
            {/if}
        {:catch error}
            <InlineLoading status="error" description="Error: {error}" />
        {/await}
    {/if}
</Modal>