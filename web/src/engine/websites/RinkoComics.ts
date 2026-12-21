import { Tags } from '../Tags';
import icon from './RinkoComics.webp';
import { DecoratableMangaScraper, type Manga, Chapter, Page } from '../providers/MangaPlugin';
import * as Common from './decorators/Common';
import { FetchCSS, FetchJSON, FetchWindowScript } from '../platform/FetchProvider';
import { GetBytesFromBase64, GetUTF8FromBytes } from '../BufferEncoder';
import { XOR } from '../Crypto';

@Common.MangaCSS(/^{origin}\/comic\/[^/]+\/$/, 'nav[aria-label="Breadcrumb"] span:last-of-type')
@Common.MangasMultiPageCSS<HTMLAnchorElement>('section ul.grid li > a', Common.PatternLinkGenerator('/comic/page/{page}/'), 0, anchor => ({
    id: anchor.pathname,
    title: anchor.querySelector('span.leading-snug').textContent.trim()
}))
@Common.ImageAjax()
export default class extends DecoratableMangaScraper {
    private nonce = '';

    public constructor() {
        super('rinkocomics', 'Rinko Comics', 'https://rinkocomics.com', Tags.Media.Manhwa, Tags.Media.Manhua, Tags.Language.English, Tags.Source.Aggregator);
    }

    public override get Icon() {
        return icon;
    }

    public override async Initialize(): Promise<void> {
        this.nonce = await FetchWindowScript<string>(new Request(this.URI), 'comicworld_ajax.nonce;', 500);
    }

    public override async FetchChapters(manga: Manga): Promise<Chapter[]> {
        const mangaId = (await FetchCSS(new Request(new URL(manga.Identifier, this.URI)), '[data-comic-id]')).at(0).dataset.comicId.trim();
        type This = typeof this;
        return Array.fromAsync(async function* (this: This) {
            const nextPage = Common.chapterPageGuard();
            for (let offset = 0; ;) {
                const { data: { html } } = await FetchJSON<{ data: { html: string; } }>(new Request(new URL('/wp-admin/admin-ajax.php', this.URI), {
                    method: 'POST',
                    body: new URLSearchParams({
                        action: 'load_more_chapters',
                        offset: `${offset}`,
                        comic_id: mangaId,
                        nonce: this.nonce,
                    }).toString(),
                    headers: {
                        'Content-Type': 'application/x-www-form-urlencoded',
                        Referer: this.URI.href
                    }
                }));
                const rows = new DOMParser().parseFromString(html, 'text/html').querySelectorAll('li.chapter');
                if (!nextPage(Array.from(rows, row => row.querySelector('a[href]')?.getAttribute('href') || row.textContent))) break;
                offset += rows.length;
                for (const row of rows) {
                    const anchor = row.querySelector<HTMLAnchorElement>('a[href]');
                    const title = row.querySelector('span.chapter-number')?.textContent.trim() || row.textContent.trim();
                    const id = anchor?.pathname || `unlisted:${title}`;
                    if (!anchor?.pathname || row.classList.contains('locked-chapter')) manga.SetChapterAccess(id, 'restricted');
                    yield new Chapter(this, manga, id, title).WithRow(row);
                }
            }
        }.call(this));
    }

    public override async FetchPages(chapter: Chapter): Promise<Page[]> {
        if (chapter.Identifier.startsWith('unlisted:')) throw new Error('Plugin_Common_Chapter_UnavailableError');
        const [el] = await FetchCSS(new Request(new URL(chapter.Identifier, this.URI)), '#cwPages');
        const data = GetBytesFromBase64(el.textContent.trim());
        const pages = <string[]>JSON.parse(GetUTF8FromBytes(XOR(data.slice(16), data.slice(0, 16))));
        return pages.map(page => new Page(this, chapter, new URL(page, this.URI)));
    }
}
