import { Command } from 'commander';
import { Channels, IPC } from './ipc/InterProcessCommunication';
import { RPCServer } from '../../src/rpc/Server';
import { RemoteProcedureCallContract } from './ipc/RemoteProcedureCallContract';
import { downloadOutput } from '../../src/DownloadOutput';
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
    const rpc = new RPCServer('/hakuneko', contract);
    new RemoteProcedureCallManager(rpc, ipc);

    const url = argv.origin ?? GetDefaultURL() ?? 'about:blank';

    // Attach IPC before navigating so the first page load has its NW.js context and tab binding.
    const win = await new Promise<NWJS_Helpers.win>((resolve, reject) => nw.Window.open('about:blank', {
        id: 'hakuneko',
        show: url ? false : true,
        frame: url ? false : true,
        transparent: url ? true : false,
        width: 1280,
        height: 720,
        position: 'center',
        //title: 'HakuNeko',
    }, win => win ? resolve(win) : reject()));

    // NW exposes the backing Chrome window here. onCreated can fire before the tab has a URL.
    const { cWindow } = win as NWJS_Helpers.win & { cWindow: chrome.windows.Window };
    const tabId = cWindow.tabs?.[0]?.id ?? (await chrome.tabs.query({ windowId: cWindow.id }))[0]?.id;
    if (tabId === undefined) throw new Error('Could not identify the application tab');
    ipc.SetTabId(tabId, new URL(url).origin);
    await chrome.tabs.update(tabId, { url });

    if(!url) {
        win.showDevTools();
    }

    win.on('close', () => {
        rpc.Stop();
        nw.App.closeAllWindows();
        nw.App.quit();
    });
}

OpenWindow();
