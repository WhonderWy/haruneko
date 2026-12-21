// Run after building web and app/nw: node --test app/nw/scripts/test-startup.mjs
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { findpath } from 'nw';
import puppeteer from 'puppeteer-core';
import { preview } from 'vite';

async function waitForStartup(page, expectedError = null) {
    await page.waitForSelector('#tasksstatus, #hakuneko-notice h2', { timeout: 15000 });
    const error = await page.evaluate(() => document.querySelector('#hakuneko-notice h2')?.textContent ?? null);
    assert.equal(error, expectedError);
    // The main document can be ready while the native splash window still covers it.
    await page.waitForFunction(async () => {
        const tabs = await chrome.tabs.query({});
        return !document.hidden && !tabs.some(tab => tab.url?.endsWith('/splash.html'));
    }, { polling: 100, timeout: 12000 });
}

test('NW.js starts, reloads and relaunches with persisted rules, and reveals startup errors', async t => {
    const profile = await mkdtemp(path.join(tmpdir(), 'haruneko-nw-'));
    t.after(() => rm(profile, { recursive: true, force: true }));
    const server = await preview({ root: path.resolve(import.meta.dirname, '../../../web'), preview: { port: 0 } });
    t.after(() => server.close());
    const url = server.resolvedUrls.local[0];
    const executablePath = await findpath();
    for (const relaunch of [false, true]) {
        const browser = await puppeteer.launch({
            executablePath, headless: false, ignoreDefaultArgs: true, defaultViewport: null,
            args: [path.resolve(import.meta.dirname, '../build'), `--origin=${url}`, '--ignore-certificate-errors',
                `--user-data-dir=${profile}`, '--remote-debugging-port=0', '--disable-gpu']
        });
        try {
            const target = await browser.waitForTarget(target => target.url() === url, { timeout: 10000 });
            const page = await target.page();
            await waitForStartup(page);
            const previous = await page.evaluate(() => localStorage.getItem('startup-test'));
            assert.equal(previous, relaunch ? 'started' : null);
            if (!relaunch) {
                await page.evaluate(async () => {
                    localStorage.setItem('startup-test', 'started');
                    await chrome.declarativeNetRequest.updateDynamicRules({
                        addRules: [{ id: 42, condition: { urlFilter: 'example.invalid' }, action: { type: 'block' } }]
                    });
                });
                await page.reload();
                await waitForStartup(page);
            }
            const ids = await page.evaluate(async () => (await chrome.declarativeNetRequest.getDynamicRules()).map(r => r.id));
            assert.ok(ids.includes(42), 'unrelated rule was lost');
            assert.ok(ids.includes(1000001), 'BloatGuard rules are missing');
            if (relaunch) {
                await page.evaluateOnNewDocument(() => {
                    chrome.declarativeNetRequest.updateDynamicRules = async () => { throw new Error('Test startup failure'); };
                });
                await page.reload();
                await waitForStartup(page, 'Test startup failure');
            }
        } finally {
            await browser.close();
        }
    }
});
