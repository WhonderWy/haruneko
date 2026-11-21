import { describe, test, expect } from 'vitest';
import Futabanex from './Futabanex';

describe('Futabanex', () => {
    let plugin: Futabanex;

    test('should have correct identifier', () => {
        plugin = new Futabanex();
        expect(plugin.Identifier).toBe('futabanex');
    });

    test('should have correct title', () => {
        plugin = new Futabanex();
        expect(plugin.Title).toBe('Futabanex');
    });

    test('should have correct URL', () => {
        plugin = new Futabanex();
        expect(plugin.URI.href).toBe('https://gaugau.futabanex.jp/');
    });

    test('should validate futabanex manga URLs', () => {
        plugin = new Futabanex();
        expect(plugin.ValidateMangaURL('https://gaugau.futabanex.jp/work/123')).toBe(true);
        expect(plugin.ValidateMangaURL('https://gaugau.futabanex.jp/work/456')).toBe(true);
    });

    test('should not validate non-futabanex URLs', () => {
        plugin = new Futabanex();
        expect(plugin.ValidateMangaURL('https://gaugau.futabanet.jp/work/123')).toBe(false);
        expect(plugin.ValidateMangaURL('https://example.com/work/123')).toBe(false);
    });

    test('should delegate to futabanet plugin', () => {
        plugin = new Futabanex();
        // Check that futabanet plugin is instantiated
        expect(plugin['futabanet']).toBeDefined();
        expect(plugin['futabanet'].Identifier).toBe('futabanet');
    });
});