// VTheme theme by V DEV : https://discord.com/invite/yz3UN72qPd

import { FetchJSON } from '../../platform/FetchProvider';
import { Chapter, DecoratableMangaScraper, type MangaPlugin, Manga } from '../../providers/MangaPlugin';
import * as Common from '../decorators/Common';

type APIManga = {
    post: {
        id: number;
        postTitle: string;
    };
};

type APIMangas = {
    posts: APIManga['post'][];
};

type APIChapters = {
    post: {
        chapters: {
            slug: string;
            number: number;
            title: string;
            isLocked: boolean;
            chapterPurchased: boolean;
            mangaPost: {
                slug: string;
            };
        }[];
    };
};

@Common.PagesSinglePageCSS('section[itemprop="articleBody"] figure img:not([itemprop])')
@Common.ImageAjax(true)
export class VTheme extends DecoratableMangaScraper {

    private apiURL = new URL('//api.' + this.URI.hostname + '/api/', this.URI);

    public WithApiUrl(url: URL): VTheme {
        this.apiURL = url;
        return this;
    }

    public override ValidateMangaURL(url: string): boolean {
        return new RegExpSafe(`^${this.URI.origin}/series/[^/]+$`).test(url);
    }

    public override async FetchManga(provider: MangaPlugin, url: string): Promise<Manga> {
        const { post: { id, postTitle } } = await this.FetchAPI<APIManga>(`./post?postSlug=${url.split('/').at(-1)}`);
        return new Manga(this, provider, `${id}`, postTitle);
    }

    public override async FetchMangas(provider: MangaPlugin): Promise<Manga[]> {
        type This = typeof this;
        return Array.fromAsync(async function* (this: This) {
            for (let page = 1, run = true; run; page++) {
                const { posts } = await this.FetchAPI<APIMangas>(`./query?perPage=100&page=${page}`);
                const mangas = posts.map(({ id, postTitle }) => new Manga(this, provider, `${id}`, postTitle));
                mangas.length > 0 ? yield* mangas : run = false;
            }
        }.call(this));
    }

    public override async FetchChapters(manga: Manga): Promise<Chapter[]> {
        type This = typeof this;
        return Array.fromAsync(async function* (this: This) {
            const nextPage = Common.chapterPageGuard();
            for (let offset = 0; ;) {
                const { post: { chapters: chaptersData } } = await FetchJSON<APIChapters>(new Request(new URL(`./chapters?postId=${manga.Identifier}&take=999&skip=${offset}`, this.apiURL)));
                if (!nextPage(chaptersData.map(entry => entry.slug))) break;
                offset += chaptersData.length;
                for (const entry of chaptersData) {
                    const { number, title, slug, mangaPost, isLocked, chapterPurchased } = entry;
                    const name = 'Chapter ' + number + (title ? ` - ${title}` : '');
                    yield new Chapter(this, manga, `/series/${mangaPost.slug}/${slug}`, name)
                        .WithMetadata(entry, !isLocked || chapterPurchased ? 'viewable' : 'paid');
                }
            }
        }.call(this));
    }

    private async FetchAPI<T extends JSONElement>(endpoint: string): Promise<T> {
        return FetchJSON<T>(new Request(new URL(endpoint, this.apiURL), {
            headers: {
                Origin: this.URI.origin, // Origin is necessary for NyxScans, better leave it here
                Referer: this.URI.href,
            }
        }));
    }
}
