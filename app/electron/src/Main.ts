import path from 'path';
import fs from 'fs/promises';
import { app, Menu, Tray, screen } from 'electron';
import { Command } from 'commander';
import { Logger } from './Logger';
import { IPC } from './ipc/InterProcessCommunication';
import { ApplicationWindow } from './ipc/ApplicationWindow';
import { FetchProvider } from './ipc/FetchProvider';
import { InitializeMenu } from './Menu';
import { BloatGuard } from './ipc/BloatGuard';
import { RemoteBrowserWindowController } from './ipc/RemoteBrowserWindow';
import { RPCServer } from '../../src/rpc/Server';
import { RemoteProcedureCallManager } from './ipc/RemoteProcedureCallManager';
import { RemoteProcedureCallContract } from './ipc/RemoteProcedureCallContract';
import { downloadOutput, verifyFolder } from '../../src/DownloadOutput';
import { resolveWindowOptions, type WindowBounds } from '../../src/WindowSize';
import { Channels } from './ipc/InterProcessCommunicationChannels';
process.env['ELECTRON_DISABLE_SECURITY_WARNINGS'] = 'true';

type CLIOptions = {
    origin?: string;
}

app.commandLine.appendSwitch('allow-running-insecure-content');
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');

function ParseCLI(): CLIOptions {
    try {
        const argv = new Command()
            .allowUnknownOption(true)
            .allowExcessArguments(true)
            .option('--origin [url]', 'custom location from which the web-app shall be loaded')
            .parse(process.argv, { from: 'electron' });
        return argv.opts<CLIOptions>();
    } catch {
        return {};
    }
}

type Manifest = {
    url: string;
    'user-agent': undefined | string;
    'user-data-dir': undefined | string;
};

async function LoadManifest(): Promise<Manifest> {
    const file = path.resolve(app.getAppPath(), 'package.json');
    const content = await fs.readFile(path.normalize(file), { encoding: 'utf-8' });
    return JSON.parse(content) as Manifest;
}

async function SetupUserDataDirectory(manifest: Manifest): Promise<void> {
    const userDataDir = manifest['user-data-dir'];
    // TODO: Do not replace when already set via commandline
    if(/* !argv['user-data-dir'] && */ userDataDir) {
        app.setPath('userData', path.isAbsolute(userDataDir) ? userDataDir : path.resolve(path.dirname(app.getPath('exe')), userDataDir));
    }
}

const WindowStateFile = 'window-state.json';

async function LoadWindowState(): Promise<unknown> {
    try {
        return JSON.parse(await fs.readFile(path.join(app.getPath('userData'), WindowStateFile), 'utf-8'));
    } catch {
        return undefined;
    }
}

function SaveWindowState(win: ApplicationWindow) {
    const bounds: WindowBounds = { ...win.getNormalBounds(), maximized: win.isMaximized() };
    void fs.writeFile(path.join(app.getPath('userData'), WindowStateFile), JSON.stringify(bounds)).catch(console.warn);
}

async function CreateApplicationWindow(): Promise<ApplicationWindow> {
    const options = resolveWindowOptions(await LoadWindowState(), screen.getPrimaryDisplay().workArea,
        screen.getAllDisplays().map(display => display.workArea));
    const win = new ApplicationWindow({
        show: false,
        width: options.width,
        height: options.height,
        x: options.centered ? undefined : options.x,
        y: options.centered ? undefined : options.y,
        center: options.centered,
        minWidth: Math.min(640, options.width),
        minHeight: Math.min(480, options.height),
        frame: false,
        transparent: true,
        //icon: path.join(process.env.VITE_PUBLIC, 'electron-vite.svg'),
        webPreferences: {
            sandbox: false,
            webSecurity: false, // Bypass CORS checks
            contextIsolation: true,
            nodeIntegration: false,
            nodeIntegrationInWorker: false,
            nodeIntegrationInSubFrames: false,
            disableBlinkFeatures: 'AutomationControlled',
            preload: path.resolve(app.getAppPath(), 'preload.js'),
        },
    });

    let saveTimer: NodeJS.Timeout | undefined;
    const scheduleSave = () => {
        clearTimeout(saveTimer);
        saveTimer = setTimeout(() => SaveWindowState(win), 250);
    };
    win.on('resize', scheduleSave);
    win.on('move', scheduleSave);
    win.on('maximize', scheduleSave);
    win.on('unmaximize', scheduleSave);
    win.on('close', () => {
        clearTimeout(saveTimer);
        SaveWindowState(win);
    });
    if (options.maximized) win.maximize();

    win.setMenuBarVisibility(false);
    if (process.env.HARUNEKO_TRAY === '1') {
        const tray = new Tray(path.join(app.getAppPath(), 'tray.png'));
        let quitting = false;
        app.on('before-quit', () => { quitting = true; });
        tray.setToolTip('HaruNeko');
        tray.setContextMenu(Menu.buildFromTemplate([
            { label: 'Show HaruNeko', click: () => win.show() },
            { label: 'Quit', click: () => app.quit() }
        ]));
        tray.on('click', () => win.show());
        win.on('close', event => {
            if (quitting || tray.isDestroyed()) return;
            event.preventDefault();
            win.hide();
        });
    }
    win.on('closed', () => app.quit());

    return win;
}

function CheckHostPermission(url: string, appURI: URL) {
    try {
        return new URL(url).hostname === appURI.hostname;
    } catch {
        return false;
    }
}

function UpdatePermissions(session: Electron.Session, appURI: URL) {
    // Electron reports the native directory during queryPermission, even
    // when a file obtained through the handle has no webUtils path.
    let directory = '';
    session.setPermissionCheckHandler((_, permission, requestingOrigin, details) => {
        if (!CheckHostPermission(requestingOrigin, appURI)) return false;
        if (permission === 'fileSystem' && details.isDirectory && details.fileAccessType === 'writable'
            && new URL(requestingOrigin).origin === appURI.origin) directory = details.filePath ?? '';
        return true;
    });
    session.setPermissionRequestHandler((webContents, permission, callback, details) => callback(CheckHostPermission(details.requestingUrl, appURI)));
    // TODO: May remove the following workaround when https://github.com/electron/electron/issues/41957 is solved
    session.on('file-system-access-restricted', (event, details, callback) => callback(CheckHostPermission(details.origin, appURI) ? 'allow' : 'deny'));
    // A concurrent operation might have checked a different directory.
    // Never return the hint unless the selected handle created the marker there.
    return (root: string, marker: string) => verifyFolder(root || directory, marker);
}

async function OpenWindow(): Promise<void> {
    try {
        InitializeMenu();
        const argv = ParseCLI();
        const manifest = await LoadManifest();
        await SetupUserDataDirectory(manifest);
        app.userAgentFallback = manifest['user-agent'] ?? app.userAgentFallback.split(/\s+/).filter(segment => !/(hakuneko|electron)/i.test(segment)).join(' ');
        await app.whenReady();
        const win = await CreateApplicationWindow();
        const uri = new URL(argv.origin ?? manifest.url ?? 'about:blank');
        const verifyMediaFolder = UpdatePermissions(win.webContents.session, uri);

        new Logger(win.webContents);
        const ipc = new IPC(win.webContents);
        const contract = new RemoteProcedureCallContract(ipc, win.webContents);
        ipc.Handle(Channels.RemoteProcedureCallContract.OpenPath, contract.ShowItemInFolder.bind(contract));
        ipc.Handle(Channels.RemoteProcedureCallContract.Output, downloadOutput);
        ipc.Handle(Channels.RemoteProcedureCallContract.VerifyFolder, verifyMediaFolder);
        const rpc = new RPCServer('/hakuneko', contract);
        new RemoteProcedureCallManager(rpc, ipc);
        new FetchProvider(ipc, win.webContents);
        new RemoteBrowserWindowController(ipc);
        new BloatGuard(ipc, win.webContents);
        win.RegisterChannels(ipc);
        await win.loadURL(uri.href).catch(error => console.warn(error));
    } catch(error) {
        console.error(error);
        app.quit();
    }
}

OpenWindow();
