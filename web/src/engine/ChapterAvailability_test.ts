import { afterEach, expect, it, vi } from 'vitest';
import * as fetcher from './platform/FetchProvider';
import { Manga } from './providers/MangaPlugin';
import PixivComics from './websites/PixivComics';
import { VTheme } from './websites/templates/VTheme';
import { FetchChaptersMultiPageAJAXV2 } from './websites/decorators/CoreView';
import ShonenJumpPlus from './websites/ShonenJumpPlus';
import { indicator } from './ChapterIndicators';

afterEach(() => vi.restoreAllMocks());

it('coalesces list refreshes and retains previous access if a later page fails', async () => {
    const site = new PixivComics();
    const manga = new Manga(site, null, '17', 'Series');
    manga.ChapterAccess.set('1', 'paid');
    const load = vi.spyOn(site, 'FetchChapters').mockImplementation(async parent => {
        parent.CreateEntry('1', 'First').WithMetadata({}, 'viewable');
        expect(manga.ChapterAccess.get('1')).toBe('paid');
        throw new Error('page 2');
    });
    const attempts = await Promise.allSettled([manga.Update(), manga.Update()]);
    expect(attempts.map(attempt => attempt.status)).toEqual(['rejected', 'rejected']);
    expect(load).toHaveBeenCalledOnce();
    expect(manga.ChapterAccess.get('1')).toBe('paid');
    load.mockImplementation(async parent => [parent.CreateEntry('1', 'First').WithMetadata({}, 'viewable')]);
    await manga.Update();
    expect(manga.Entries.Value[0].Access).toBe('viewable');
});

it('uses complete CoreView pages and leaves free wording without explicit evidence unknown', async () => {
    const site = new ShonenJumpPlus();
    const manga = new Manga(site, null, '/episode/17', 'Series');
    vi.spyOn(fetcher, 'FetchCSS').mockResolvedValue([{ dataset: { aggregateId: '7' } } as unknown as HTMLElement]);
    const pages = [
        [{ title: '第4話', viewer_uri: null }, { title: '第3話', viewer_uri: '/episode/3', is_readable: false }],
        [{ title: '第2話', viewer_uri: '/episode/2', badge: '有料', has_purchased: true },
            { title: '第1話', viewer_uri: '/episode/1', badge: '無料' }]
    ];
    const offsets: string[] = [];
    vi.spyOn(fetcher, 'FetchJSON').mockImplementation(async request => {
        offsets.push(new URL(request.url).searchParams.get('offset'));
        return pages.shift() ?? [];
    });
    const entries = await FetchChaptersMultiPageAJAXV2.call(site, manga, 'episode');
    expect(offsets).toEqual(['0', '2', '4']);
    expect(entries.map(ch => ch.Access)).toEqual(['restricted', 'restricted', 'viewable', 'unknown']);
    expect(indicator(entries[2])).toBeUndefined();
    expect(entries[3].Row.text).toBe('第1話 無料');
});

it('keeps Pixiv locked rows visible and reads beyond an entirely locked page', async () => {
    const site = new PixivComics();
    const manga = new Manga(site, null, '17', 'Series');
    const pages = [false, false, true].map((readable, i) => ({
        data: { episodes: [{ readable, episode: { id: 3 - i, numbering_title: `第${3 - i}話`, sub_title: '', badge: readable ? '無料' : '会員限定' } }] }
    }));
    const fetch = vi.spyOn(fetcher, 'FetchJSON').mockImplementation(async () => pages.shift() ?? { data: { episodes: [] } });
    const entries = await site.FetchChapters(manga);
    expect(fetch).toHaveBeenCalledTimes(4);
    expect(entries.map(ch => [ch.Identifier, ch.Title, ch.Access])).toEqual([
        ['3', '第3話', 'restricted'], ['2', '第2話', 'restricted'], ['1', '第1話', 'viewable']
    ]);
    expect(entries[2].Row.text).toBe('第1話 無料');
});

it('stops a repeated locked page without publishing a partial list', async () => {
    const site = new PixivComics();
    const manga = new Manga(site, null, '17', 'Series');
    const repeated = { data: { episodes: [{ readable: false, episode: { id: 3, numbering_title: '第3話' } }] } };
    const fetch = vi.spyOn(fetcher, 'FetchJSON').mockResolvedValueOnce(repeated).mockResolvedValueOnce(repeated)
        .mockRejectedValue(new Error('Unexpected request'));
    await expect(manga.Update()).rejects.toThrow('Repeated chapter page');
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(manga.ChapterAccess.size).toBe(0);
});

it('uses the raw VTheme page size even when every row is paid', async () => {
    const site = new VTheme('test', 'Test', 'https://example.org');
    const manga = new Manga(site, null, '17', 'Series');
    const offsets: string[] = [];
    const entry = (number: number, chapterPurchased = false) => ({
        number, slug: `${number}`, mangaPost: { slug: 'book' }, isLocked: true, chapterPurchased
    });
    const pages = [[entry(3), entry(2)], [entry(1, true)]];
    vi.spyOn(fetcher, 'FetchJSON').mockImplementation(async request => {
        offsets.push(new URL(request.url).searchParams.get('skip'));
        return { post: { chapters: pages.shift() ?? [] } };
    });
    const entries = await site.FetchChapters(manga);
    expect(offsets).toEqual(['0', '2', '3']);
    expect(entries.map(ch => ch.Access)).toEqual(['paid', 'paid', 'viewable']);
    expect(entries.at(-1).Identifier).toBe('/series/book/1');
});
