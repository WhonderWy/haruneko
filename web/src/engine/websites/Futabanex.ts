import { DecoratableMangaScraper, type Manga, type Chapter, type Page } from '../providers/MangaPlugin';
import type { Priority } from '../taskpool/DeferredTask';
import { Tags } from '../Tags';
import Futabanet from './Futabanet';

export default class extends DecoratableMangaScraper {

    private futabanet: Futabanet;

    public constructor() {
        super('futabanex', 'Futabanex', 'https://gaugau.futabanex.jp', Tags.Media.Manga, Tags.Source.Official, Tags.Language.Japanese);
        this.futabanet = new Futabanet();
    }

    public override ValidateMangaURL(url: string): boolean {
        return url.startsWith(this.URI.origin);
    }

    public override async FetchManga(provider: any, url: string): Promise<Manga> {
        const futabanetUrl = url.replace(this.URI.origin, this.futabanet.URI.origin);
        return this.futabanet.FetchManga(provider, futabanetUrl);
    }

    public override async FetchMangas(provider: any): Promise<Manga[]> {
        return this.futabanet.FetchMangas(provider);
    }

    public override async FetchChapters(manga: Manga): Promise<Chapter[]> {
        return this.futabanet.FetchChapters(manga);
    }

    public override async FetchPages(chapter: Chapter): Promise<Page[]> {
        return this.futabanet.FetchPages(chapter);
    }

    public override async FetchImage(page: Page, priority: Priority, signal: AbortSignal): Promise<Blob> {
        return this.futabanet.FetchImage(page, priority, signal);
    }
}
