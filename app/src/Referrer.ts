// Browser Request objects default to the synthetic `about:client` referrer.
// Electron's loadURL rejects that value, so only forward real HTTP(S) referrers.
export function NormalizeReferrer(input: unknown): string | undefined {
    if (typeof input !== 'string' || !URL.canParse(input)) return undefined;
    const url = new URL(input);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : undefined;
}
