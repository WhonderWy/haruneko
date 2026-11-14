// HakuNeko Assistant - Popup Script

document.addEventListener('DOMContentLoaded', async () => {
    const form = document.getElementById('settingsForm');
    const testBtn = document.getElementById('testBtn');
    const testResult = document.getElementById('testResult');
    const statusDot = document.getElementById('statusDot');
    const statusText = document.getElementById('statusText');

    // Load settings
    const settings = await new Promise((resolve) => {
        browser.storage.local.get(['rpcHost', 'rpcPort', 'rpcToken'], (result) => {
            resolve(result);
        });
    });

    document.getElementById('rpcHost').value = settings.rpcHost || 'localhost';
    document.getElementById('rpcPort').value = settings.rpcPort || 3000;
    document.getElementById('rpcToken').value = settings.rpcToken || '';

    // Save settings
    form.addEventListener('submit', (e) => {
        e.preventDefault();

        const host = document.getElementById('rpcHost').value;
        const port = document.getElementById('rpcPort').value;
        const token = document.getElementById('rpcToken').value;

        browser.storage.local.set({ rpcHost: host, rpcPort: port, rpcToken: token }, () => {
            testResult.className = 'test-result success';
            testResult.textContent = 'Settings saved!';
            setTimeout(() => { testResult.className = 'test-result'; }, 2000);
        });
    });

    // Test connection
    testBtn.addEventListener('click', () => {
        testBtn.disabled = true;
        testBtn.textContent = 'Testing...';
        testResult.className = 'test-result';

        browser.runtime.sendMessage({ type: 'TEST_CONNECTION' })
            .then((response) => {
                if (response.success) {
                    testResult.className = 'test-result success';
                    testResult.textContent = response.message;
                    statusDot.className = 'status-dot connected';
                    statusText.textContent = 'Connected';
                } else {
                    testResult.className = 'test-result error';
                    testResult.textContent = response.message;
                    statusDot.className = 'status-dot error';
                    statusText.textContent = 'Connection failed';
                }
            })
            .catch((error) => {
                testResult.className = 'test-result error';
                testResult.textContent = error.message;
                statusDot.className = 'status-dot error';
                statusText.textContent = 'Error';
            })
            .finally(() => {
                testBtn.disabled = false;
                testBtn.textContent = 'Test Connection';
            });
    });
});
