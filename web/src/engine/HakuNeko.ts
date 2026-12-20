import { Initialize as InitGlobalSettings, Key as GlobalKey } from './SettingsGlobal';
import { Tags } from './Tags';
import { PluginController } from './PluginController';
import { BookmarkPlugin } from './providers/BookmarkPlugin';
import { MultiURLPlugin } from './providers/MultiURLPlugin';
import { ItemflagManager } from './ItemflagManager';
import { CreateStorageController, type StorageController } from './StorageController';
import { InteractiveFileContentProvider } from './InteractiveFileContentProvider';
import { SettingsManager, type Check } from './SettingsManager';
import { FeatureFlags } from './FeatureFlags';
import { DownloadManager } from './DownloadManager';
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
        this.#downloadScheduler = new DownloadScheduler(this.#storageController);
        this.#downloadDirectoryScanner = new DownloadDirectoryScanner(this.#storageController, this.#settingsManager, this.#downloadScheduler);
        this.#downloadManager.setDownloadScheduler(this.#downloadScheduler);
        this.#autoDownloadScheduler = new AutoDownloadScheduler(this.#downloadManager, this.#downloadScheduler, this.#bookmarkPlugin, this.#settingsManager);
    }

    public async Initialze(frontends: IFrontendInfo[]): Promise<void> {
        await CreateBloatGuard().Initialize();
        await this.FeatureFlags.Initialize();
        await InitGlobalSettings(this.SettingsManager, frontends);
        await this.ProxyManager.Initialize();
        CreateRemoteProcedureCallManager(this.#settingsManager);
        CreateRemoteProcedureCallContract();
        // Preload bookmarks flags to show content to view
        const checkNewContent = this.SettingsManager.OpenScope().Get<Check>(GlobalKey.CheckNewContent).Value ;
        if (checkNewContent) {
            this.BookmarkPlugin.RefreshAllFlags();
            // Start automatic download scheduler
            this.#autoDownloadScheduler.start();
        }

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
