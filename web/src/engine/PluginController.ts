import type { MediaInfoTracker } from './trackers/IMediaInfoTracker';
import type { MediaContainer, MediaChild } from './providers/MediaPlugin';
import type { SettingsManager } from './SettingsManager';
import type { StorageController } from './StorageController';
import * as mocks from './websites/_mocks_/_index';
import * as websites from './websites/_index';
import { Kitsu } from './trackers/Kitsu';
import { MangaPlugin } from './providers/MangaPlugin';

declare const __PARSER_REVISIONS__: Record<string, string>;

type TWebsite = MediaContainer<MediaContainer<MediaChild>>;

export class PluginController {

    private readonly _websites: TWebsite[];
    private readonly _trackers: MediaInfoTracker[];

    constructor(storageController: StorageController, settingsManager: SettingsManager) {
        this._trackers = [
            new Kitsu(settingsManager)
        ];
        const revisions = typeof __PARSER_REVISIONS__ === 'undefined' ? {} : __PARSER_REVISIONS__;
        this._websites = [
            ... globalThis?.location?.hostname === 'localhost' ? Object.entries(mocks) : [],
            ... Object.entries(websites),
        ].map(([name, website]) => {
            const plugin = new website().CreatePlugin(storageController, settingsManager);
            if (plugin instanceof MangaPlugin) plugin.ParserRevision = revisions[name];
            return plugin;
        });
    }

    public get WebsitePlugins(): ReadonlyArray<TWebsite> {
        return this._websites;
    }

    public get InfoTrackers(): ReadonlyArray<MediaInfoTracker> {
        return this._trackers;
    }
}
