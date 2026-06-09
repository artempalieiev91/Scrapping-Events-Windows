/**
 * background.js — MV3 service worker.
 */

const tabStore = new Map(); // tabId → { exhibitors, status, strategy }

function store(tabId) {
  if (!tabStore.has(tabId)) tabStore.set(tabId, { exhibitors: [], status: '', strategy: '' });
  return tabStore.get(tabId);
}

// ── Messages from content script (page bridge) ────────────────────────────
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  const tabId = sender.tab?.id;

  // ── Page → background ──────────────────────────────────────────────────
  if (msg.__mys_scraper) {
    const s = store(tabId);

    if (msg.type === 'READY') {
      s.status = 'Page detected — monitoring requests…';
      push(tabId, { status: s.status, count: 0 });
    }
    if (msg.type === 'COUNT') {
      s.status = `Found ${msg.payload.count} exhibitors…`;
      push(tabId, { status: s.status, count: msg.payload.count });
    }
    if (msg.type === 'STATUS') {
      s.status = msg.payload.msg;
      const done = /done|complete/i.test(s.status);
      push(tabId, { status: s.status, count: s.exhibitors.length, done });
    }
    if (msg.type === 'STRATEGY') {
      s.strategy = msg.payload.strategy;
      push(tabId, { strategy: s.strategy, count: s.exhibitors.length, status: s.status });
    }
    if (msg.type === 'ALL_DATA') {
      s.exhibitors = msg.payload.exhibitors || [];
      s.status = `Complete — ${s.exhibitors.length} exhibitors.`;
      push(tabId, { status: s.status, count: s.exhibitors.length, done: true });
    }

    sendResponse({ ok: true });
    return;
  }

  // ── Popup → background ────────────────────────────────────────────────
  if (msg.type === 'POPUP_GET') {
    const s = tabStore.get(msg.tabId) || { exhibitors: [], status: 'No data yet.', strategy: '' };
    sendResponse({ exhibitors: s.exhibitors, status: s.status, strategy: s.strategy });
    return true;
  }

  if (msg.type === 'POPUP_SCRAPE') {
    chrome.tabs.sendMessage(msg.tabId, { type: 'SCRAPE_DOM' });
    sendResponse({ ok: true });
    return;
  }

  if (msg.type === 'POPUP_EXPORT') {
    const s = tabStore.get(msg.tabId);
    if (!s || s.exhibitors.length === 0) {
      sendResponse({ error: 'No data to export.' });
      return;
    }
    const csv  = buildCsv(s.exhibitors);
    const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' }); // BOM for Excel
    const url  = URL.createObjectURL(blob);
    chrome.downloads.download({ url, filename: buildFilename(), saveAs: false }, () => {
      URL.revokeObjectURL(url);
      sendResponse({ ok: true, count: s.exhibitors.length });
    });
    return true; // async
  }
});

// ── Push to popup ─────────────────────────────────────────────────────────
function push(tabId, payload) {
  chrome.runtime.sendMessage({ type: 'STATUS_UPDATE', tabId, payload }).catch(() => {});
}

// ── CSV helpers ───────────────────────────────────────────────────────────
function buildCsv(rows) {
  const header = ['Company Name', 'Website', 'Booth'];
  const lines  = rows.map(e => [csv(e.name), csv(e.website), csv(e.booth)]);
  return [header, ...lines].map(r => r.join(',')).join('\r\n');
}
function csv(v) {
  if (!v) return '';
  const s = String(v).replace(/"/g, '""');
  return /[,"\r\n]/.test(s) ? `"${s}"` : s;
}
function buildFilename() {
  const d   = new Date();
  const pad = n => String(n).padStart(2, '0');
  return `exhibitors_${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}.csv`;
}
