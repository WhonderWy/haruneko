// HakuNeko Assistant - Background Script (HTTP RPC)
// Uses HTTP POST instead of WebSocket for simpler, more reliable communication.

let settings = {
    host: 'localhost',
    port: 3000,
    token: ''
};

// Load settings on startup
browser.storage.local.get(['rpcHost', 'rpcPort', 'rpcToken'], (result) => {
    if (result.rpcHost) settings.host = result.rpcHost;
    if (result.rpcPort) settings.port = result.rpcPort;
    if (result.rpcToken) settings.token = result.rpcToken;
});

// Listen for settings changes
browser.storage.onChanged.addListener((changes, area) => {
    if (area === 'local') {
        if (changes.rpcHost) settings.host = changes.rpcHost.newValue;
        if (changes.rpcPort) settings.port = changes.rpcPort.newValue;
        if (changes.rpcToken) settings.token = changes.rpcToken.newValue;
    }
});

function getRpcUrl() {
    return `http://${settings.host}:${settings.port}/hakuneko`;
}

async function sendToHakuNeko(url) {
    try {
        const response = await fetch(getRpcUrl(), {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${settings.token}`
            },
            body: JSON.stringify({
                jsonrpc: '2.0',
                id: 1,
                method: 'LoadMediaContainerFromURL',
                params: [url]
            })
        });

        if (!response.ok) {
            throw new Error(`HTTP ${response.status}: ${response.statusText}`);
        }

        const data = await response.json();
        if (data.error) {
            throw new Error(data.error.message);
        }

        return data.result;
    } catch (e) {
        throw e;
    }
}

async function testConnection() {
    try {
        const response = await fetch(getRpcUrl(), {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${settings.token}`
            },
            body: JSON.stringify({
                jsonrpc: '2.0',
                id: 1,
                method: 'ping',
                params: []
            })
        });

        if (!response.ok) {
            return { success: false, message: `HTTP ${response.status}` };
        }

        return { success: true, message: 'Connected successfully' };
    } catch (e) {
        return { success: false, message: e.message };
    }
}

// Handle messages from content script and popup
browser.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message.type === 'SEND_URL') {
        sendToHakuNeko(message.url)
            .then(() => sendResponse({ success: true }))
            .catch((e) => sendResponse({ success: false, error: e.message }));
        return true;
    }

    if (message.type === 'TEST_CONNECTION') {
        testConnection()
            .then((result) => sendResponse(result))
            .catch((e) => sendResponse({ success: false, message: e.message }));
        return true;
    }

    if (message.type === 'GET_STATUS') {
        sendResponse({ connected: true });
        return false;
    }
});
