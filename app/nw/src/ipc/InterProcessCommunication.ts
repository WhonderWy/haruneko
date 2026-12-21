type Payload = {
    channel: string,
    parameters: JSONArray,
}

export namespace Channels {

    /**
     * Supported IPC Channels for managing the RPC service.
     */
    export enum RemoteProcedureCallManager {
        Stop = 'RemoteProcedureCallManager::Stop',
        Restart = 'RemoteProcedureCallManager::Restart',
    };

    /**
     * Supported IPC Channels for using the RPC service.
     */
    export enum RemoteProcedureCallContract {
        LoadMediaContainerFromURL = 'RemoteProcedureCallContract::LoadMediaContainerFromURL',
        OpenPath = 'RemoteProcedureCallContract::OpenPath',
        Output = 'RemoteProcedureCallContract::Output',
        VerifyFolder = 'RemoteProcedureCallContract::VerifyFolder',
    };
}

type MessageCallback<TParameters extends JSONArray = JSONArray> = (...parameters: TParameters) => void | Promise<void>;
type RequestCallback<TParameters extends JSONArray = JSONArray, TReturn extends JSONElement | undefined = JSONElement | undefined> = (...parameters: TParameters) => TReturn | Promise<TReturn>;

export class IPC {

    private readonly messageHandlers = new Map<string, MessageCallback>;
    private readonly requestHandlers = new Map<string, RequestCallback>;
    private tabId: number | null = null;
    private origin: string | null = null;

    constructor() {
        chrome.runtime.onMessage.addListener((message, sender, respond) => {
            if (!this.messageHandlers.has(message.channel) && !this.requestHandlers.has(message.channel)) return false;
            void this.OnMessage(message, sender, respond);
            // Keep the response channel alive while the native operation is pending.
            return true;
        });
    }

    public SetTabId(tabId: number, origin: string) {
        this.tabId = tabId;
        this.origin = origin;
    }

    private async IsMainDocument(sender: chrome.runtime.MessageSender) {
        if (this.tabId === null || sender.frameId !== 0 || sender.origin !== this.origin) return false;
        if (sender.tab) return sender.tab.id === this.tabId;
        // NW.js extension messages can omit sender.tab. Verify the active document instead.
        if (!sender.documentId) return false;
        const frame = await chrome.webNavigation.getFrame({ tabId: this.tabId, frameId: 0 });
        return frame?.documentId === sender.documentId;
    }

    private async OnMessage(message: Payload, sender: chrome.runtime.MessageSender, sendResponse: (response?: JSONElement) => void): Promise<void> {
        try {
            if (message.channel === Channels.RemoteProcedureCallContract.Output || message.channel === Channels.RemoteProcedureCallContract.OpenPath
                || message.channel === Channels.RemoteProcedureCallContract.VerifyFolder) {
                if (!await this.IsMainDocument(sender)) throw new Error('Download actions require the main application window');
            }
            if (this.messageHandlers.has(message.channel)) {
                const handle = <MessageCallback>this.messageHandlers.get(message.channel);
                await handle(...message.parameters);
                sendResponse();
                return;
            }
            if (this.requestHandlers.has(message.channel)) {
                const handle = <RequestCallback>this.requestHandlers.get(message.channel);
                sendResponse(await handle(...message.parameters));
                return;
            }
            console.warn('No appropriate handler registered for:', message.channel);
        } catch (error) {
            sendResponse({ error: String(error) });
        }
    }

    On(channel: never, callback: never): void;

    /**
     * Register a {@link callback} to handle a message from the _Web_ context via `IPC.Send(channel, ...parameters)`.
     * The sender does not receive a response (fire & forget).
     */
    public On<TParameters extends JSONArray>(channel: string, callback: MessageCallback<TParameters>): void {
        this.messageHandlers.set(channel, <MessageCallback>callback);
    }

    Send(channel: Channels.RemoteProcedureCallContract.LoadMediaContainerFromURL, url: string): void;

    /**
     * Send a message to the _Web_ context handled by `IPC.On(channel, callback)`.
     * The sender does not receive a response (fire & forget).
     */
    public async Send<TParameters extends JSONArray>(channel: string, ...parameters: TParameters): Promise<void> {
        if (this.tabId === null) {
            throw new Error('Tab ID not set');
        }
        return chrome.tabs.sendMessage<Payload, void>(this.tabId, { channel, parameters });
    }

    Handle(channel: Channels.RemoteProcedureCallManager.Stop, callback: () => Promise<undefined>): void;
    Handle(channel: Channels.RemoteProcedureCallContract.OpenPath, callback: (root: string, ...parts: string[]) => Promise<boolean>): void;
    Handle(channel: Channels.RemoteProcedureCallContract.Output, callback: (root: string, command: string, segments: string[]) => Promise<number>): void;
    Handle(channel: Channels.RemoteProcedureCallContract.VerifyFolder, callback: (root: string, marker: string) => Promise<string>): void;
    Handle(channel: Channels.RemoteProcedureCallManager.Restart, callback: (port: number, secret: string) => Promise<undefined>): void;

    /**
     * Register a {@link callback} to handle a request from the _Web_ context via `IPC.Invoke(channel, ...parameters)`.
     * The sender receives a response with the result from the {@link callback}.
     */
    public Handle<TParameters extends JSONArray, TReturn extends JSONElement>(channel: string, callback: RequestCallback<TParameters, TReturn | undefined>): void {
        this.requestHandlers.set(channel, <RequestCallback>callback);
    }

    Invoke(channel: never, ...parameters: never): never;

    /**
     * Send a request to the _Web_ context handled by `IPC.Handle(channel, callback)`.
     * The sender receives a response with the result from the handler.
     */
    public async Invoke<TParameters extends JSONArray, TReturn extends JSONElement>(channel: string, ...parameters: TParameters): Promise<TReturn | undefined> {
        if (this.tabId === null) {
            throw new Error('Tab ID not set');
        }
        return chrome.tabs.sendMessage<Payload, TReturn>(this.tabId, { channel, parameters });
    }
}
