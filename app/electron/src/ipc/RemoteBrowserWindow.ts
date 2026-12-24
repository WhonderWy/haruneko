import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import { BrowserWindow, session, type BrowserWindowConstructorOptions, type LoadURLOptions } from 'electron';
import type { IPC } from './InterProcessCommunication';
import { Channels } from './InterProcessCommunicationChannels';
import { ParseProxyConfig, ProxyURL } from '../../../src/ProxyConfig';
import { NormalizeReferrer } from '../../../src/Referrer';

export class RemoteBrowserWindowController {

    constructor (private readonly ipc: IPC) {
        this.ipc.Handle(Channels.RemoteBrowserWindowController.OpenWindow, this.OpenWindow.bind(this));
        this.ipc.Handle(Channels.RemoteBrowserWindowController.CloseWindow, this.CloseWindow.bind(this));
        this.ipc.Handle(Channels.RemoteBrowserWindowController.SetVisibility, this.SetVisibility.bind(this));
        this.ipc.Handle(Channels.RemoteBrowserWindowController.ExecuteScript, this.ExecuteScript.bind(this));
        this.ipc.Handle(Channels.RemoteBrowserWindowController.SendDebugCommand, this.SendDebugCommand.bind(this));
        this.ipc.Handle(Channels.RemoteBrowserWindowController.LoadURL, this.LoadURL.bind(this));
        this.ipc.Handle(Channels.RemoteBrowserWindowController.SetProxy, this.SetProxy.bind(this));
    }

    private Throw(message: string): never {
        throw new Error(message);
    }

    private FindWindow(windowID: number): BrowserWindow {
        return BrowserWindow.fromId(windowID) ?? this.Throw(`Failed to find window with id ${windowID}!`);
    }

    private async CreatePreloadScriptFile(content: string): Promise<string> {
        const file = path.resolve(os.tmpdir(), Date.now().toString(36) + Math.random().toString(36));
        await fs.writeFile(file, content);
        return file;
    }

    private async OpenWindow(options: string): Promise<number> {
        const windowOptions: BrowserWindowConstructorOptions = JSON.parse(options);
        if (windowOptions.webPreferences?.preload) {
            windowOptions.webPreferences.preload = await this.CreatePreloadScriptFile(windowOptions.webPreferences.preload);
        } else {
            delete windowOptions.webPreferences?.preload;
        }
        const win = new BrowserWindow(windowOptions);
        win.autoHideMenuBar = true;
        win.setMenuBarVisibility(false);
        win.webContents.debugger.attach('1.3');
        win.webContents.setWindowOpenHandler(() => { return { action: 'deny' }; });
        win.webContents.on('dom-ready', () => this.ipc.Send(Channels.RemoteBrowserWindowController.OnDomReady, win.id));
        win.webContents.on('did-start-navigation', event => this.ipc.Send(Channels.RemoteBrowserWindowController.OnBeforeNavigate, win.id, event.url, event.isMainFrame, event.isSameDocument));
        win.once('closed', () => windowOptions.webPreferences?.preload && fs.rm(windowOptions.webPreferences?.preload).catch(console.warn));
        win.once('close', () => this.Close(win).catch(console.warn));
        return win.id;
    }

    private CloseWindow(windowID: number): Promise<void> {
        // Closing is idempotent: the window may already have been destroyed
        // by the 'close' handler, a timeout, or a previous Close call.
        const win = BrowserWindow.fromId(windowID);
        if (!win) return Promise.resolve();
        return this.Close(win);
    }

    private async Close(win: BrowserWindow) {
        if (win.isDestroyed()) return;
        if (win.webContents.debugger.isAttached()) win.webContents.debugger.detach();
        win.removeAllListeners();
        win.destroy();
    }

    private async SetVisibility(windowID: number, show: boolean): Promise<void> {
        const win = this.FindWindow(windowID);
        return show ? win.show() : win.hide();
    }

    private async ExecuteScript<T extends JSONElement>(windowID: number, script: string): Promise<T> {
        return this.FindWindow(windowID).webContents.executeJavaScript(script, true);
    }

    private async SendDebugCommand<T extends void | JSONElement>(windowID: number, method: string, parameters?: JSONObject): Promise<T> {
        const remoteDebugger = this.FindWindow(windowID).webContents.debugger;
        if(remoteDebugger.isAttached()) {
            return remoteDebugger.sendCommand(method, parameters) as Promise<T>;
        } else {
            this.Throw(`The debugger is not attached to the window with id ${windowID}!`);
        }
    }

    private async LoadURL(windowID: number, url: string, options: string): Promise<void> {
        const loadOptions = JSON.parse(options) as LoadURLOptions;
        const referrer = NormalizeReferrer(loadOptions.httpReferrer);
        if (referrer) {
            loadOptions.httpReferrer = referrer;
        } else {
            delete loadOptions.httpReferrer;
        }
        await this.FindWindow(windowID).loadURL(url, loadOptions);
    }

    private appliedProxy: string | undefined = '';

    private async SetProxy(input: unknown): Promise<void> {
        // Older web clients encoded the settings as JSON.
        const config = ParseProxyConfig(typeof input === 'string' ? JSON.parse(input) : input);
        const rules = config.enabled ? ProxyURL(config) : '';
        if (rules === this.appliedProxy) return;
        const client = session.defaultSession;
        await client.setProxy(rules ? { mode: 'fixed_servers', proxyRules: rules } : { mode: 'system' });
        // Invalidate the cached route even if closing the old pool fails.
        this.appliedProxy = undefined;
        await client.closeAllConnections();
        this.appliedProxy = rules;
    }
}
