export type ProxyConfig = { enabled: false } | {
    enabled: true;
    type: 'socks5' | 'http' | 'https';
    host: string;
    port: number;
};

// Validate both persisted settings and IPC input before building Chromium proxy rules.
export function ParseProxyConfig(input: unknown): ProxyConfig {
    if (!input || typeof input !== 'object' || !('enabled' in input)) {
        throw new Error('Invalid proxy configuration.');
    }
    if (input.enabled === false) return { enabled: false };
    const type = 'type' in input ? input.type : undefined;
    if (input.enabled !== true || (type !== 'socks5' && type !== 'http' && type !== 'https')) {
        throw new Error('Select SOCKS5, HTTP or HTTPS.');
    }
    if (!('port' in input) || typeof input.port !== 'number' || !Number.isInteger(input.port) || input.port < 1 || input.port > 65535) {
        throw new Error('Enter a whole port number from 1 to 65535.');
    }

    const host = 'host' in input && typeof input.host === 'string' ? input.host.trim() : '';
    const invalidHost = new Error('Enter a hostname or IP address without a protocol, port or credentials.');
    let normalized: string;
    if (host.includes(':')) {
        const literal = host.startsWith('[') ? host : `[${host}]`;
        if (!/^\[[a-f\d:.]+\]$/i.test(literal) || !URL.canParse(`http://${literal}`)) throw invalidHost;
        normalized = new URL(`http://${literal}`).hostname.slice(1, -1);
    } else {
        if (host.length > 253 || !URL.canParse(`http://${host}`) ||
            host.replace(/\.$/, '').split('.').some(label => !/^[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?$/i.test(label))) {
            throw invalidHost;
        }
        normalized = new URL(`http://${host}`).hostname;
        // Reject shorthand, octal and hexadecimal IPs that Chromium silently rewrites.
        if (normalized !== host.toLowerCase()) throw invalidHost;
    }
    return { enabled: true, type, host: normalized, port: input.port };
}

export function ProxyURL(config: Extract<ProxyConfig, { enabled: true }>): string {
    const host = config.host.includes(':') ? `[${config.host}]` : config.host;
    return `${config.type}://${host}:${config.port}`;
}
