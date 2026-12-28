import { Initialize as InitGlobalSettings, Key as GlobalKey } from './SettingsGlobal';
import { Tags } from './Tags';
import { PluginController } from './PluginController';
import { BookmarkPlugin } from './providers/BookmarkPlugin';
import { MultiURLPlugin } from './providers/MultiURLPlugin';
import { ItemflagManager } from './ItemflagManager';
import { CreateStorageController, type StorageController } from './StorageController';
import { InteractiveFileContentProvider } from './InteractiveFileContentProvider';
import { SettingsManager, type Check, type DirectoryPath, type Text } from './SettingsManager';
import { FeatureFlags } from './FeatureFlags';
import { DownloadManager } from './DownloadManager';
import { LibraryBackup } from './LibraryBackup';
import { DownloadScheduler } from './DownloadScheduler';
import { DownloadDirectoryScanner } from './DownloadDirectoryScanner';
import { AutoDownloadScheduler } from './AutoDownloadScheduler';
import { CreateBloatGuard } from './platform/BloatGuard';
import { SetupFetchProvider } from './platform/FetchProvider';
import type { ProxyManager } from './ProxyManager';
import { CreateRemoteProcedureCallManager } from './platform/RemoteProcedureCallManager';
import { CreateRemoteProcedureCallContract } from './platform/RemoteProcedureCallContract';
import type { IFrontendInfo } from '../frontend/IFrontend';
import { Observable } from './Observable';
import { MediaFolder } from './MediaFolder';

export class HakuNeko {

    readonly #storageController: StorageController;
    readonly #settingsManager: SettingsManager;
    readonly #featureFlags: FeatureFlags;
    readonly #pluginController: PluginController;
    readonly #bookmarkPlugin: BookmarkPlugin;
    readonly #multiURLPlugin: MultiURLPlugin;
    readonly #itemflagManager: ItemflagManager;
    readonly #downloadManager: DownloadManager;
    readonly #downloadScheduler: DownloadScheduler;
    readonly #downloadDirectoryScanner: DownloadDirectoryScanner;
    readonly #autoDownloadScheduler: AutoDownloadScheduler;
    readonly #pastedClipboardURL = new Observable<URL>(null);
    public readonly ProxyManager: ProxyManager;
    public readonly LibraryBackup: LibraryBackup;
    public MediaFolder: MediaFolder;

    constructor() {
        this.#storageController = CreateStorageController();
        this.#settingsManager = new SettingsManager(this.#storageController);
        this.#featureFlags = new FeatureFlags(this.#settingsManager);
        this.#pluginController = new PluginController(this.#storageController, this.#settingsManager);
        this.#bookmarkPlugin = new BookmarkPlugin(this.#storageController, this.#pluginController, new InteractiveFileContentProvider());
        this.#multiURLPlugin = new MultiURLPlugin(this.#pluginController);
        this.#itemflagManager = new ItemflagManager(this.#storageController);
        const provider = SetupFetchProvider(this.#featureFlags);
        this.ProxyManager = provider.CreateProxyManager(this.#settingsManager.OpenScope());
        this.#downloadManager = new DownloadManager(this.#storageController, this.#settingsManager, this.ProxyManager);
        this.LibraryBackup = new LibraryBackup(this.#storageController, this.#bookmarkPlugin, this.#settingsManager, this.#downloadManager.Policy, this.#itemflagManager);
        this.#downloadScheduler = new DownloadScheduler(this.#storageController);
        this.#downloadDirectoryScanner = new DownloadDirectoryScanner(this.#storageController, this.#settingsManager, this.#downloadScheduler, this.#downloadManager.Policy);
        this.#downloadManager.setDownloadScheduler(this.#downloadScheduler);
        this.#downloadManager.Scanner = this.#downloadDirectoryScanner;
        this.#downloadManager.ConfirmDownload = chapter => window.confirm(
            `${chapter.Parent.Title} — ${chapter.Title} is already downloaded. Download again and replace the existing output?`);
        this.#autoDownloadScheduler = new AutoDownloadScheduler(this.#downloadManager, this.#downloadDirectoryScanner, this.#bookmarkPlugin, this.#settingsManager, this.#itemflagManager);
    }

    public async Initialze(frontends: IFrontendInfo[]): Promise<void> {
        await CreateBloatGuard().Initialize();
        await this.FeatureFlags.Initialize();
        await InitGlobalSettings(this.SettingsManager, frontends);
        await this.ProxyManager.Initialize();
        CreateRemoteProcedureCallManager(this.#settingsManager);
        const desktop = CreateRemoteProcedureCallContract();
        await this.BookmarkPlugin.Ready;
        const scope = this.SettingsManager.OpenScope();
        this.MediaFolder = new MediaFolder(this.DownloadDirectoryScanner.Directory, scope.Get<DirectoryPath>(GlobalKey.MediaDirectoryPath), desktop);
        await this.MediaFolder.Verify();
        this.#downloadManager.CheckSpace = async () => {
            const root = await this.MediaFolder.Resolve();
            if (root) return desktop.Output(root, '', []);
            const { quota, usage } = await navigator.storage.estimate();
            return quota - usage;
        };
        this.#downloadManager.AfterDownload = async chapter => {
            const path = chapter.OutputPath;
            const command = scope.Get<Text>(GlobalKey.PostCommand).Value;
            if (command) {
                const root = await this.MediaFolder.Resolve();
                if (!root || chapter.OutputRoot !== this.MediaFolder.Directory.Value) throw new Error('Verify the media folder in Settings before running a post command.');
                await desktop.Output(root, command, path.split('/'));
            }
            return path;
        };
        await this.#downloadManager.Restore(this.PluginController);
        this.#autoDownloadScheduler.RestoreDeferred();
        window.addEventListener('pagehide', () => void this.#downloadManager.Policy.Flush());
        const enabled = this.SettingsManager.OpenScope().Get<Check>(GlobalKey.CheckNewContent);
        enabled.Subscribe(value => value ? this.#autoDownloadScheduler.Start() : this.#autoDownloadScheduler.Stop());
        if (enabled.Value) await this.#autoDownloadScheduler.Start();

    }

    public get Tags() {
        return Tags;
    }

    public get PluginController(): PluginController {
        return this.#pluginController;
    }

    public get FeatureFlags(): FeatureFlags {
        return this.#featureFlags;
    }

    public get SettingsManager(): SettingsManager {
        return this.#settingsManager;
    }

    public get BookmarkPlugin(): BookmarkPlugin {
        return this.#bookmarkPlugin;
    }

    public get MultiURLPlugin(): MultiURLPlugin {
        return this.#multiURLPlugin;
    }

    public get ItemflagManager(): ItemflagManager {
        return this.#itemflagManager;
    }

    public get StorageController(): StorageController {
        return this.#storageController;
    }

    public get DownloadManager(): DownloadManager {
        return this.#downloadManager;
    }

    public get DownloadScheduler(): DownloadScheduler {
        return this.#downloadScheduler;
    }

    public get DownloadDirectoryScanner(): DownloadDirectoryScanner {
        return this.#downloadDirectoryScanner;
    }

    public get AutoDownloadScheduler(): AutoDownloadScheduler {
        return this.#autoDownloadScheduler;
    }

    public get PastedClipboardURL(): Observable<URL> {
        return this.#pastedClipboardURL;
    }
}
