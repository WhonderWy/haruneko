import path from 'node:path';
import fs from 'node:fs/promises';
import { Command } from 'commander';
import { Channels, IPC } from './ipc/InterProcessCommunication';
import { RPCServer } from '../../src/rpc/Server';
import { RemoteProcedureCallContract } from './ipc/RemoteProcedureCallContract';
import { downloadOutput, verifyFolder } from '../../src/DownloadOutput';
import { resolveWindowOptions, type WindowBounds, type WorkArea } from '../../src/WindowSize';
import { RemoteProcedureCallManager } from './ipc/RemoteProcedureCallManager';

type CLIOptions = {
    origin?: string;
}

function ParseCLI(): CLIOptions {
    try {
        const argv = new Command()
            .allowUnknownOption(true)
            .allowExcessArguments(true)
            .option('--origin [url]', 'custom location from which the web-app shall be loaded')
            .parse(nw.App.argv, { from: 'user' });
        return argv.opts<CLIOptions>();
    } catch {
        return {};
    }
}

function GetDefaultURL(): string | undefined {
    try {
        return nw.App.manifest.url;
    } catch {
        return undefined;
    }
}

async function OpenWindow() {
    const argv = ParseCLI();
    const ipc = new IPC();
    const contract = new RemoteProcedureCallContract(ipc);
    ipc.Handle(Channels.RemoteProcedureCallContract.OpenPath, async (root, ...parts) => {
        await contract.ShowItemInFolder(root, ...parts);
        return true;
    });
    ipc.Handle(Channels.RemoteProcedureCallContract.Output, downloadOutput);
    ipc.Handle(Channels.RemoteProcedureCallContract.VerifyFolder, verifyFolder);
    const rpc = new RPCServer('/hakuneko', contract);
    new RemoteProcedureCallManager(rpc, ipc);

    const url = argv.origin ?? GetDefaultURL() ?? 'about:blank';

    const stateFile = path.join(nw.App.dataPath, 'window-state.json');
    let saved: unknown;
    try {
        saved = JSON.parse(await fs.readFile(stateFile, 'utf-8'));
    } catch {
        saved = undefined;
    }
    let displays: WorkArea[] = [];
    try {
        nw.Screen.Init();
        displays = nw.Screen.screens.map(screen => screen.work_area).filter(area => area?.width && area?.height);
    } catch {
        // Fall back to the default size below.
    }
    const options = resolveWindowOptions(saved, displays[0] ?? { width: 1280, height: 800 }, displays);
    const saveState = (win: NWJS_Helpers.win) => {
        const bounds: WindowBounds = { x: win.x, y: win.y, width: win.width, height: win.height };
        void fs.writeFile(stateFile, JSON.stringify(bounds)).catch(console.warn);
    };

    // Attach IPC before navigating so the first page load has its NW.js context and tab binding.
    const win = await new Promise<NWJS_Helpers.win>((resolve, reject) => nw.Window.open('about:blank', {
        id: 'hakuneko',
        show: url ? false : true,
        frame: url ? false : true,
        transparent: url ? true : false,
        width: options.width,
        height: options.height,
        min_width: Math.min(640, options.width),
        min_height: Math.min(480, options.height),
        position: options.centered ? 'center' : undefined,
        //title: 'HakuNeko',
    }, win => win ? resolve(win) : reject()));
    if (!options.centered) win.moveTo(options.x, options.y);
    let saveTimer: NodeJS.Timeout | undefined;
    const scheduleSave = () => {
        clearTimeout(saveTimer);
        saveTimer = setTimeout(() => saveState(win), 250);
    };
    win.on('resize', scheduleSave);
    win.on('move', scheduleSave);
    win.on('close', () => {
        clearTimeout(saveTimer);
        saveState(win);
    });

    // NW exposes the backing Chrome window here. onCreated can fire before the tab has a URL.
    const { cWindow } = win as NWJS_Helpers.win & { cWindow: chrome.windows.Window };
    const tabId = cWindow.tabs?.[0]?.id ?? (await chrome.tabs.query({ windowId: cWindow.id }))[0]?.id;
    if (tabId === undefined) throw new Error('Could not identify the application tab');
    ipc.SetTabId(tabId, new URL(url).origin);
    await chrome.tabs.update(tabId, { url });

    if(!url) {
        win.showDevTools();
    }

    const quit = () => {
        rpc.Stop();
        win.close(true);
        nw.App.quit();
    };
    if (process.env.HARUNEKO_TRAY === '1') {
        const tray = new nw.Tray({ icon: 'tray.png', tooltip: 'HaruNeko' });
        const show = () => { win.show(); win.focus(); };
        const menu = new nw.Menu();
        menu.append(new nw.MenuItem({ label: 'Show HaruNeko', click: show }));
        menu.append(new nw.MenuItem({ label: 'Quit', click: quit }));
        tray.menu = menu;
        tray.on('click', show);
        win.on('close', () => { tray.tooltip = 'HaruNeko'; win.hide(); });
    } else win.on('close', quit);
}

OpenWindow();
