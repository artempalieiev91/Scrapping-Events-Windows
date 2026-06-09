/**
 * popup.js
 */

(async () => {
  'use strict';

  // ── DOM refs ─────────────────────────────────────────────────────────────
  const statusText     = document.getElementById('status-text');
  const countNum       = document.getElementById('count-num');
  const btnExport      = document.getElementById('btn-export');
  const btnRefresh     = document.getElementById('btn-refresh');
  const btnAuto        = document.getElementById('btn-auto');
  const previewSection = document.getElementById('preview-section');
  const previewBody    = document.getElementById('preview-body');
  const previewCount   = document.getElementById('preview-count');
  const pageCheck      = document.getElementById('page-check');
  const mainPanel      = document.getElementById('main-panel');
  const tipBlock       = document.getElementById('tip-block');
  const strategyRow    = document.getElementById('strategy-row');
  const strategyIcon   = document.getElementById('strategy-icon');
  const strategyLabel  = document.getElementById('strategy-label');

  // ── Active tab ───────────────────────────────────────────────────────────
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const tabId = tab?.id;
  const isSupported = tab?.url &&
    !tab.url.startsWith('chrome://') &&
    !tab.url.startsWith('chrome-extension://') &&
    !tab.url.startsWith('about:');

  if (!isSupported) {
    pageCheck.classList.remove('hidden');
    mainPanel.classList.add('hidden');
    return;
  }

  // ── Strategy display ──────────────────────────────────────────────────────
  const STRATEGY_INFO = {
    'load-more':       { icon: '🔵', label: '"Load More" button detected' },
    'pagination':      { icon: '📄', label: 'Numbered pagination detected' },
    'infinite-scroll': { icon: '🔄', label: 'Infinite scroll detected' },
    'static':          { icon: '🟢', label: 'Static page' },
  };

  function showStrategy(s) {
    const info = STRATEGY_INFO[s];
    if (!info) return;
    strategyIcon.textContent  = info.icon;
    strategyLabel.textContent = info.label;
    strategyRow.classList.remove('hidden');
  }

  // ── Poll background for data ──────────────────────────────────────────────
  async function loadData() {
    try {
      const resp = await chrome.runtime.sendMessage({ type: 'POPUP_GET', tabId });
      if (resp) updateUi(resp.exhibitors || [], resp.status || '', resp.strategy);
    } catch { /* service worker still waking */ }
  }

  function updateUi(exhibitors, status, strategy) {
    const count = exhibitors.length;
    setStatus(status || (count > 0 ? `Found ${count} exhibitors.` : 'Monitoring…'));
    countNum.textContent = count;
    btnExport.disabled   = count === 0;
    if (strategy) showStrategy(strategy);
    if (count > 0) {
      tipBlock.classList.add('hidden');
      renderPreview(exhibitors);
    }
  }

  function setStatus(msg) { statusText.textContent = msg; }

  function renderPreview(exhibitors) {
    const slice = exhibitors.slice(0, 10);
    previewBody.innerHTML = slice.map(e => `
      <tr>
        <td title="${esc(e.name)}">${esc(e.name)}</td>
        <td class="link-cell" title="${esc(e.website)}">
          ${e.website
            ? `<a href="${esc(e.website)}" target="_blank">${esc(shortUrl(e.website))}</a>`
            : '—'}
        </td>
        <td>${esc(e.booth || '—')}</td>
      </tr>`).join('');
    previewCount.textContent = `${exhibitors.length} total`;
    previewSection.classList.remove('hidden');
  }

  const esc = s => String(s||'')
    .replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
  const shortUrl = u => { try { return new URL(u).hostname.replace(/^www\./,''); } catch { return u.slice(0,28); } };

  // ── Poll timer ────────────────────────────────────────────────────────────
  loadData();
  const timer = setInterval(loadData, 1200);
  window.addEventListener('unload', () => clearInterval(timer));

  // ── Auto-paginate button ──────────────────────────────────────────────────
  btnAuto.addEventListener('click', () => {
    setStatus('Starting auto-paginate…');
    btnAuto.disabled = true;
    btnAuto.textContent = '⏳ Running…';
    chrome.tabs.sendMessage(tabId, { type: 'AUTO_PAGINATE' });
    // Re-enable after 60 s in case page has no supported strategy
    setTimeout(() => {
      btnAuto.disabled = false;
      btnAuto.textContent = '▶ Auto-paginate';
    }, 60000);
  });

  // ── Scan DOM button ───────────────────────────────────────────────────────
  btnRefresh.addEventListener('click', () => {
    setStatus('Scanning DOM…');
    chrome.tabs.sendMessage(tabId, { type: 'SCRAPE_DOM' });
    setTimeout(loadData, 800);
  });

  // ── Export CSV ────────────────────────────────────────────────────────────
  btnExport.addEventListener('click', async () => {
    btnExport.disabled   = true;
    btnExport.textContent = '⏳ Exporting…';
    try {
      const resp = await chrome.runtime.sendMessage({ type: 'POPUP_EXPORT', tabId });
      if (resp?.ok) {
        btnExport.textContent = `✅ Saved ${resp.count} rows`;
      } else {
        btnExport.textContent = `❌ ${resp?.error || 'Error'}`;
      }
    } catch {
      btnExport.textContent = '❌ Error';
    }
    setTimeout(() => {
      btnExport.textContent = '⬇️ Export CSV';
      btnExport.disabled    = false;
    }, 2800);
  });

  // ── Real-time messages from background ───────────────────────────────────
  chrome.runtime.onMessage.addListener((msg) => {
    if (msg.type === 'STATUS_UPDATE') {
      if (msg.payload?.status) setStatus(msg.payload.status);
      if (msg.payload?.count  !== undefined) countNum.textContent = msg.payload.count;
      if (msg.payload?.strategy) showStrategy(msg.payload.strategy);
      // re-enable auto button when done
      if (msg.payload?.done) {
        btnAuto.disabled    = false;
        btnAuto.textContent = '▶ Auto-paginate';
      }
    }
  });
})();
