import { describe, test, expect } from 'vitest';
import Futabanet from './Futabanet';

describe('Futabanet', () => {
    let plugin: Futabanet;

    test('should have correct identifier', () => {
        plugin = new Futabanet();
        expect(plugin.Identifier).toBe('futabanet');
    });

    test('should have correct title', () => {
        plugin = new Futabanet();
        expect(plugin.Title).toBe('がうがうモンスター (Futabanet Monster)');
    });

    test('should have correct URL', () => {
        plugin = new Futabanet();
        expect(plugin.URI.href).toBe('https://gaugau.futabanet.jp/');
    });

    test('should validate manga URLs', () => {
        plugin = new Futabanet();
        expect(plugin.ValidateMangaURL('https://gaugau.futabanet.jp/work/123')).toBe(true);
        expect(plugin.ValidateMangaURL('https://gaugau.futabanet.jp/work/456')).toBe(true);
    });

    test('should not validate non-manga URLs', () => {
        plugin = new Futabanet();
        expect(plugin.ValidateMangaURL('https://gaugau.futabanet.jp/')).toBe(false);
        expect(plugin.ValidateMangaURL('https://gaugau.futabanet.jp/list/works')).toBe(false);
        expect(plugin.ValidateMangaURL('https://example.com/work/123')).toBe(false);
    });

    test('should have icon', () => {
        plugin = new Futabanet();
        expect(plugin.Icon).toBeDefined();
    });
});