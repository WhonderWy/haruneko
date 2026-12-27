import { Observable } from './Observable';
import type { MediaChild, MediaContainer } from './providers/MediaPlugin';
import { type StorageController, Store } from './StorageController';

export type ItemFlag = {
    Identifier?: string,
    IdentifierHash: string,
    TitleHash: string,
    kind: FlagType,
}

export const enum FlagType {
    Current,
    Viewed,
}

export type EntryFlagEventData = {
    readonly Entry: MediaContainer<MediaChild>;
    readonly Kind?: FlagType;
};

// TODO: Revise how flags can be handled in a more effcient/optimized and reactive way
// See: Proposalfor managing generic annotation data => https://github.com/manga-download/haruneko/tree/decouple-bookmarks-itemflags-dependency
export class ItemflagManager {

    /**
     * Occures when the flag for a single entry is changed
     */
    public readonly EntryFlagEventChannel = new Observable<EntryFlagEventData, this>(null, this);

    /**
     * Occurs when one or more flags of entries in a container are changed
     */
    public readonly ContainerFlagsEventChannel = new Observable<MediaContainer<MediaChild>, this>(null, this);

    private items = new Map<string, ItemFlag[]>();
    private readonly legacyCollisions = new WeakMap<readonly MediaContainer<MediaChild>[], Set<string>>();
    constructor(private readonly storage: StorageController) {}

    public async LoadContainerFlags(media: MediaContainer<MediaChild>) {
        if(media.Parent) {
            const mediaflags = await this.storage.LoadPersistent<ItemFlag[]>(Store.Itemflags, this.StorageKey(media));
            this.items.set(this.StorageKey(media), mediaflags);
            this.ContainerFlagsEventChannel.Value = media;
        }
    }

    private async SaveContainerFlags(container: MediaContainer<MediaChild>, flags: ItemFlag[]) {
        await this.storage.SavePersistent<ItemFlag[]>(flags, Store.Itemflags, this.StorageKey(container));
    }

    /* Key to store flags by plugin-media */
    private StorageKey(item: MediaContainer<MediaChild>): string {
        return `${item.Parent.Identifier} :: ${item.Identifier}`;
    }

    private Hash(text: string): string {
        return text.split('').reduce((hash, c) => 31 * hash + c.charCodeAt(0) | 0, 0).toString(36);
    }

    private IsContainerSameItem(flag: ItemFlag, container: MediaContainer<MediaChild>): boolean {
        if (flag.Identifier !== undefined) return flag.Identifier === container.Identifier;
        if (flag.IdentifierHash !== this.Hash(container.Identifier)) return false;
        // Legacy marks cannot distinguish different IDs with the same hash.
        const entries = container.Parent.Entries.Value;
        let collisions = this.legacyCollisions.get(entries);
        if (!collisions) {
            const ids = new Map<string, string>();
            collisions = new Set();
            for (const entry of entries) {
                const hash = this.Hash(entry.Identifier);
                if (ids.has(hash) && ids.get(hash) !== entry.Identifier) collisions.add(hash);
                ids.set(hash, entry.Identifier);
            }
            this.legacyCollisions.set(entries, collisions);
        }
        return !collisions.has(flag.IdentifierHash);
    }

    // Legacy hashes and title-only migration matches cannot authorize deletion.
    public async IsConfirmedViewed(item: MediaContainer<MediaChild>) {
        const flags = await this.GetContainerItemsFlags(item.Parent);
        return !!item.Identifier && flags?.find(flag => flag.Identifier === item.Identifier)?.kind === FlagType.Viewed;
    }

    public async MigrateFlags(from: MediaContainer<MediaChild>, to: MediaContainer<MediaChild>) {
        const old = await this.GetContainerItemsFlags(from) ?? [];
        if (!old.length) return;
        const flags = [...await this.GetContainerItemsFlags(to) ?? []];
        const grouped = (container: MediaContainer<MediaChild>) => Map.groupBy(
            container.Entries.Value.filter((item): item is MediaContainer<MediaChild> => 'Identifier' in item),
            item => this.Hash(item.Title));
        const titles = grouped(to);
        const originals = grouped(from);
        for (const flag of old) {
            const matches = titles.get(flag.TitleHash);
            const original = originals.get(flag.TitleHash);
            if (matches?.length !== 1 || original?.length !== 1 || !this.IsContainerSameItem(flag, original[0])
                || matches[0].Title !== original[0].Title || flags.some(existing => this.IsContainerSameItem(existing, matches[0]))) continue;
            flags.push({ IdentifierHash: this.Hash(matches[0].Identifier), TitleHash: flag.TitleHash, kind: flag.kind });
        }
        await this.SaveContainerFlags(to, flags);
        this.items.set(this.StorageKey(to), flags);
    }

    /* Retrieves the flags of a media */
    public async GetContainerItemsFlags(container: MediaContainer<MediaChild>) {
        const storagekey = this.StorageKey(container);
        if (!this.items.has(storagekey)) await this.LoadContainerFlags(container);
        return this.items.get(storagekey);
    }

    /* Add a flag of an item */
    public async FlagItem(entry: MediaContainer<MediaChild>, kind: FlagType) {
        const newflag: ItemFlag = {
            Identifier: entry.Identifier,
            IdentifierHash: this.Hash(entry.Identifier),
            TitleHash: this.Hash(entry.Title),
            kind: kind,
        };
        let flags: ItemFlag[] = [];
        if (kind === FlagType.Current) {
            // Ignore all previous flags and add flag viewed on all items after entry
            // TODO: Manage flags context per language in case of multiple current flag (1 per language)
            const items = entry.Parent?.Entries.Value;
            const entryIndex = items?.findIndex(item => item.Identifier === entry.Identifier);
            if (entryIndex < 0) return;
            items.forEach((item, index) => {
                if (index > entryIndex) flags.push({
                    Identifier: item.Identifier,
                    IdentifierHash: this.Hash(item.Identifier),
                    TitleHash: this.Hash(item.Title),
                    kind: FlagType.Viewed,
                });
            });
        }
        else flags = await this.GetContainerItemsFlags(entry.Parent) ?? [];
        flags = flags.filter(flag => !this.IsContainerSameItem(flag, entry));
        flags.push(newflag);
        this.items.set(this.StorageKey(entry.Parent), flags);
        await this.SaveContainerFlags(entry.Parent, flags);
        this.EntryFlagEventChannel.Value = {
            Entry: entry,
            Kind: kind,
        };
        this.ContainerFlagsEventChannel.Value = entry.Parent;
    }

    /* Remove the flag of an item */
    public async UnflagItem(itemToRemove: MediaContainer<MediaChild>) {
        let flags = await this.GetContainerItemsFlags(itemToRemove.Parent);
        if (!flags) return;
        flags = flags.filter(flag => {
            return ! this.IsContainerSameItem(flag, itemToRemove);
        });
        this.items.set(this.StorageKey(itemToRemove.Parent), flags);
        await this.SaveContainerFlags(itemToRemove.Parent, flags);
        this.EntryFlagEventChannel.Value = {
            Entry: itemToRemove,
            Kind: undefined,
        };
        this.ContainerFlagsEventChannel.Value = itemToRemove.Parent;
    }

    /* Get the flagType of an item */
    public async GetItemFlagType(item: MediaContainer<MediaChild>) {
        const marks = await this.GetContainerItemsFlags(item.Parent);
        if (!marks) return undefined;
        const mark = marks.find(mark => {
            return this.IsContainerSameItem(mark, item);
        });
        return mark?.kind;
    }

    public async GetUnFlaggedItems(media: MediaContainer<MediaContainer<MediaChild>>) {
        const marks = await this.GetContainerItemsFlags(media);
        return media.Entries.Value.filter(item => {
            const mark = marks?.find(mark => {
                return this.IsContainerSameItem(mark, item);
            });
            return mark === undefined;
        });
    }
}
