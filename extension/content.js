// HakuNeko Assistant - Content Script
// Detects manga chapter pages and injects an "Open in HakuNeko" button.

let button = null;
let statusIndicator = null;

function createButton() {
    button = document.createElement('div');
    button.id = 'hakuneko-assistant-button';
    button.style.cssText = `
        position: fixed;
        bottom: 20px;
        right: 20px;
        z-index: 2147483647;
        background: #2c3e50;
        color: white;
        padding: 10px 16px;
        border-radius: 8px;
        cursor: pointer;
        font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
        font-size: 14px;
        font-weight: 500;
        box-shadow: 0 4px 12px rgba(0, 0, 0, 0.3);
        display: flex;
        align-items: center;
        gap: 8px;
        transition: all 0.2s ease;
        user-select: none;
    `;

    button.innerHTML = `
        <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor">
            <path d="M8 1a7 7 0 1 0 0 14A7 7 0 0 0 8 1zm0 2a5 5 0 1 1 0 10A5 5 0 0 1 8 3zm-1 3h2v5H7V6zm0 6h2v1H7v-1z"/>
        </svg>
        Open in HakuNeko
    `;

    button.addEventListener('mouseenter', () => {
        button.style.background = '#34495e';
        button.style.transform = 'translateY(-2px)';
    });

    button.addEventListener('mouseleave', () => {
        button.style.background = '#2c3e50';
        button.style.transform = 'translateY(0)';
    });

    button.addEventListener('click', () => {
        sendCurrentURL();
    });

    document.body.appendChild(button);
}

function createStatusIndicator() {
    statusIndicator = document.createElement('div');
    statusIndicator.id = 'hakuneko-assistant-status';
    statusIndicator.style.cssText = `
        position: fixed;
        bottom: 70px;
        right: 20px;
        z-index: 2147483647;
        background: #27ae60;
        color: white;
        padding: 8px 14px;
        border-radius: 6px;
        font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
        font-size: 12px;
        font-weight: 500;
        box-shadow: 0 2px 8px rgba(0, 0, 0, 0.2);
        opacity: 0;
        transition: opacity 0.3s ease;
        pointer-events: none;
    `;
    document.body.appendChild(statusIndicator);
}

function showStatus(message, type = 'success') {
    if (!statusIndicator) {
        createStatusIndicator();
    }

    statusIndicator.textContent = message;
    statusIndicator.style.background = type === 'success' ? '#27ae60' : '#e74c3c';
    statusIndicator.style.opacity = '1';

    setTimeout(() => {
        statusIndicator.style.opacity = '0';
    }, 3000);
}

function sendCurrentURL() {
    if (!button) return;

    const originalText = button.innerHTML;
    button.innerHTML = 'Sending...';
    button.style.pointerEvents = 'none';

    browser.runtime.sendMessage({ type: 'SEND_URL', url: window.location.href })
        .then((response) => {
            if (response.success) {
                showStatus('Sent to HakuNeko!', 'success');
            } else {
                showStatus('Error: ' + response.error, 'error');
            }
        })
        .catch((error) => {
            showStatus('Error: ' + error.message, 'error');
        })
        .finally(() => {
            button.innerHTML = originalText;
            button.style.pointerEvents = 'auto';
        });
}

// Detect if current page is likely a manga chapter page
function isMangaChapterPage() {
    const url = window.location.href.toLowerCase();

    // Common manga site patterns
    const patterns = [
        /\/chapter\//i,
        /\/read\//i,
        /\/manga\/[^\/]+\/[^\/]+\/\d+/i,
        /\/comic\/[^\/]+\/[^\/]+\/\d+/i,
        /\/view\/\d+/i,
        /\/page\/\d+/i,
        /\/episode\//i,
        /\/ch\d+/i,
        /\/chapter-\d+/i,
        /\/read-manga\//i,
        /\/manga-reader\//i,
    ];

    return patterns.some(pattern => pattern.test(url));
}

// Initialize
function init() {
    if (isMangaChapterPage()) {
        createButton();
    }

    // Listen for URL changes (SPA navigation)
    let lastURL = window.location.href;
    const observer = new MutationObserver(() => {
        if (window.location.href !== lastURL) {
            lastURL = window.location.href;

            if (isMangaChapterPage()) {
                if (!button) {
                    createButton();
                }
            } else {
                if (button) {
                    button.remove();
                    button = null;
                }
            }
        }
    });

    observer.observe(document.body, { childList: true, subtree: true });
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
} else {
    init();
}
