/**
 * content.js — runs in the extension's ISOLATED world.
 * Injects injected.js into the page world, then bridges
 * messages between the page and the extension popup/background.
 */

(function () {
  'use strict';

  // ── Inject the page-world script ─────────────────────────────────────────
  const script = document.createElement('script');
  script.src = chrome.runtime.getURL('injected.js');
  script.onload = () => script.remove();
  (document.head || document.documentElement).appendChild(script);

  // ── Bridge: page → extension ──────────────────────────────────────────────
  window.addEventListener('message', (event) => {
    if (event.source !== window) return;
    if (!event.data?.__mys_scraper) return;

    // Forward to background / popup
    chrome.runtime.sendMessage(event.data).catch(() => {});
  });

  // ── Bridge: extension popup → page ───────────────────────────────────────
  const FORWARD_TYPES = new Set([
    'GET_DATA', 'GET_COUNT', 'SCRAPE_DOM', 'AUTO_PAGINATE', 'DETECT_STRATEGY'
  ]);
  chrome.runtime.onMessage.addListener((msg) => {
    if (FORWARD_TYPES.has(msg.type)) {
      window.postMessage({ __mys_scraper: true, type: msg.type }, '*');
    }
  });
})();
