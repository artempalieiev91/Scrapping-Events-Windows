/**
 * injected.js — runs in the PAGE's JavaScript world.
 *
 * Handles 4 data sources:
 *  1. MapYourShow API interception (XHR / fetch)
 *  2. Infinite-scroll  → auto-scrolls to bottom until no new items appear
 *  3. "Load More" btn  → clicks the button repeatedly until gone / disabled
 *  4. Numbered pages   → clicks Next-page arrow until it disappears
 *
 * Also scrapes DOM cards after every page change.
 */

(function () {
  'use strict';

  // ── Global state ──────────────────────────────────────────────────────────
  const exhibitorMap = new Map();   // normalised-name → {name, website, booth}
  let   apiDetected   = false;
  let   apiFetching   = false;
  let   paginRunning  = false;

  // ── Messenger ─────────────────────────────────────────────────────────────
  function post(type, payload) {
    window.postMessage({ __mys_scraper: true, type, payload }, '*');
  }
  function sendCount()  { post('COUNT',    { count: exhibitorMap.size }); }
  function sendAll()    { post('ALL_DATA', { exhibitors: [...exhibitorMap.values()] }); }
  function sendStatus(msg) { post('STATUS', { msg }); }

  // ── Add one exhibitor; returns true if new ────────────────────────────────
  function addExhibitor(raw) {
    const name = str(
      raw.name || raw.companyName || raw.exhibitorName ||
      raw.boothName || raw.displayName || raw.title ||
      raw.NAME || raw.COMPANYNAME || raw.EXHIBITORNAME
    );
    if (!name) return false;
    const key = name.toLowerCase();
    if (exhibitorMap.has(key)) return false;
    exhibitorMap.set(key, {
      name,
      website: cleanUrl(
        raw.website || raw.url || raw.webAddress || raw.webUrl ||
        raw.websiteUrl || raw.WEBSITE || raw.URL || raw.WEBADDRESS || ''
      ),
      booth: str(raw.boothNumber || raw.booth || raw.stand ||
                 raw.BOOTHNUMBER || raw.BOOTH || raw.STAND || '')
    });
    return true;
  }

  function str(v)  { return v ? String(v).trim() : ''; }
  function cleanUrl(u) {
    u = str(u);
    return /^(mailto:|tel:|#|javascript:)/i.test(u) ? '' : u;
  }

  // ════════════════════════════════════════════════════════════════════════════
  //  1. MapYourShow API interception
  // ════════════════════════════════════════════════════════════════════════════

  const API_RE = /cfcs\/(search|utils|floorplan|exhibitor)\.cfc|getExhibitor|exhibitorList|searchExhibitor/i;

  function isApiUrl(url) { return API_RE.test(url); }

  function extractFromJson(obj) {
    let added = 0;
    if (Array.isArray(obj)) {
      for (const item of obj) {
        if (!item || typeof item !== 'object') continue;
        if (looksLikeExhibitor(item)) { if (addExhibitor(item)) added++; }
        else added += extractFromJson(item);
      }
    } else if (obj && typeof obj === 'object') {
      for (const val of Object.values(obj)) {
        if (Array.isArray(val) && val.length && looksLikeExhibitor(val[0])) {
          for (const it of val) added += extractFromJson(it);
        } else if (val && typeof val === 'object') {
          added += extractFromJson(val);
        }
      }
    }
    return added;
  }

  function looksLikeExhibitor(o) {
    if (!o || typeof o !== 'object') return false;
    return Object.keys(o).some(k =>
      ['name','companyname','exhibitorname','boothname','displayname','title']
        .includes(k.toLowerCase())
    );
  }

  async function mys_fetchAllPages(urlStr, method, bodyStr) {
    if (apiFetching) return;
    apiFetching = true;
    sendStatus('MapYourShow API detected — fetching all pages…');
    let page = 1, emptyRuns = 0;
    const perPage = guessPerPage(bodyStr) || 100;
    let total = 0;

    while (emptyRuns < 2) {
      const body = patchBody(bodyStr, page, perPage);
      try {
        const r = await window.__orig_fetch(urlStr, {
          method,
          headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
                     'X-Requested-With': 'XMLHttpRequest' },
          credentials: 'same-origin',
          body
        });
        const json = await safeJson(r);
        if (!json) break;
        if (!total) total = readTotal(json);
        const before = exhibitorMap.size;
        extractFromJson(json);
        const gained = exhibitorMap.size - before;
        if (gained === 0) emptyRuns++;
        else { emptyRuns = 0; sendCount(); }
        if (total && exhibitorMap.size >= total) break;
        page++;
      } catch { break; }
    }
    apiFetching = false;
    sendStatus(`API done — ${exhibitorMap.size} exhibitors collected.`);
    sendAll();
  }

  function guessPerPage(b) {
    const m = (b||'').match(/(?:resultsPerPage|pageSize|perPage|numRows)[=%](\d+)/i);
    return m ? +m[1] : 50;
  }
  function patchBody(b, page, perPage) {
    if (!b) return `currentPage=${page}&resultsPerPage=${perPage}`;
    b = b.replace(/(currentPage|pageNum|page)=\d+/gi, `$1=${page}`);
    b = b.replace(/(resultsPerPage|pageSize|numRows|perPage)=\d+/gi, `$1=${perPage}`);
    if (!/currentPage/i.test(b)) b += `&currentPage=${page}`;
    return b;
  }
  function readTotal(j) {
    for (const k of ['totalResults','totalCount','total','TOTALRESULTS','TOTALCOUNT','TOTAL']) {
      const v = j?.[k] ?? j?.data?.[k] ?? j?.results?.[k];
      if (v > 0) return +v;
    }
    return 0;
  }
  async function safeJson(r) {
    try { return await r.json(); } catch { return null; }
  }

  // Intercept fetch
  window.__orig_fetch = window.fetch.bind(window);
  window.fetch = async function (input, init) {
    const url = typeof input === 'string' ? input : input?.url || '';
    const resp = await window.__orig_fetch(input, init);
    if (isApiUrl(url) && !apiDetected) {
      apiDetected = true;
      const clone = resp.clone();
      safeJson(clone).then(json => {
        if (json) {
          extractFromJson(json);
          sendCount();
        }
        const m = init?.method || 'GET';
        let b = init?.body || '';
        if (b instanceof FormData) { const p=new URLSearchParams(); b.forEach((v,k)=>p.append(k,v)); b=p.toString(); }
        mys_fetchAllPages(url, m, b);
      });
    }
    return resp;
  };

  // Intercept XHR
  const _open = XMLHttpRequest.prototype.open;
  const _send = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (m, url) {
    this.__url = url||''; this.__method = m||'GET';
    return _open.apply(this, arguments);
  };
  XMLHttpRequest.prototype.send = function (body) {
    this.__body = body||'';
    this.addEventListener('load', function () {
      if (!isApiUrl(this.__url) || apiDetected) return;
      try {
        const json = JSON.parse(this.responseText);
        extractFromJson(json); sendCount();
        apiDetected = true;
        let b = this.__body;
        if (b instanceof FormData) { const p=new URLSearchParams(); b.forEach((v,k)=>p.append(k,v)); b=p.toString(); }
        mys_fetchAllPages(this.__url, this.__method, b);
      } catch {}
    });
    return _send.apply(this, arguments);
  };

  // ════════════════════════════════════════════════════════════════════════════
  //  2-4. DOM scraping + pagination strategies
  // ════════════════════════════════════════════════════════════════════════════

  // ── DOM card scraper ───────────────────────────────────────────────────────
  //  Works on generic exhibitor-card layouts (MapYourShow, trade show sites, etc.)

  const CARD_SELECTORS = [
    // MapYourShow gallery
    '.exhibitor-card', '.exhibitorCard', '[class*="exhibitor-item"]',
    '[class*="exhibitorItem"]', '[data-exhibitorid]', '[data-exhibitor-id]',
    // Generic
    '.company-card', '[class*="company-card"]', '[class*="companyCard"]',
    '[class*="booth-card"]', '[class*="boothCard"]',
    // List rows
    'tr[data-id]', 'li[data-id]',
    // Tile/grid item with heading
    '[class*="tile"]', '[class*="grid-item"]', '[class*="gridItem"]',
    '[class*="result-item"]', '[class*="resultItem"]',
    // Generic article/section cards
    'article', '[role="listitem"]',
  ].join(',');

  const NAME_SELECTORS = [
    '[class*="company-name"]', '[class*="companyName"]',
    '[class*="exhibitor-name"]', '[class*="exhibitorName"]',
    '[class*="booth-name"]', '[class*="boothName"]',
    'h1','h2','h3','h4','h5',
    '[class*="name"]', '[class*="title"]',
    'strong', 'b',
  ].join(',');

  const BOOTH_SELECTORS = [
    '[class*="booth-number"]','[class*="boothNumber"]',
    '[class*="stand-number"]','[class*="standNumber"]',
    '[class*="booth"]','[class*="stand"]',
  ].join(',');

  function scrapeVisibleCards() {
    let added = 0;
    const cards = document.querySelectorAll(CARD_SELECTORS);

    cards.forEach(card => {
      const nameEl = card.querySelector(NAME_SELECTORS);
      if (!nameEl) return;
      const name = nameEl.innerText?.trim();
      if (!name || name.length > 200) return;

      // Collect website: prefer explicit link, fallback to any external link
      let website = '';
      const links = card.querySelectorAll('a[href]');
      for (const a of links) {
        const h = a.href;
        if (h && !h.startsWith('javascript') && !h.includes('mapyourshow.com')
            && !h.includes('#') && !h.startsWith('mailto')) {
          website = h;
          break;
        }
      }

      // Booth / stand
      let booth = '';
      const boothEl = card.querySelector(BOOTH_SELECTORS);
      if (boothEl) {
        booth = boothEl.innerText?.replace(/stand\s*:?\s*/i,'').trim() || '';
      }
      // Also try text-content match for "Stand: X20" pattern
      if (!booth) {
        const m = card.innerText?.match(/\bstand\s*[:#]?\s*([A-Z0-9\-]+)/i);
        if (m) booth = m[1];
      }

      if (addExhibitor({ name, website, booth })) added++;
    });

    // Fallback: wide anchor-based scan for pages with no card structure
    if (added === 0 && cards.length === 0) {
      added += fallbackScan();
    }

    return added;
  }

  function fallbackScan() {
    let added = 0;
    // Find any element that looks like a company name next to an optional link
    document.querySelectorAll('td, li, div').forEach(el => {
      if (el.children.length > 5) return; // skip container divs
      const text = el.innerText?.trim();
      if (!text || text.length > 150 || text.length < 3) return;
      // Skip elements that are clearly not company names
      if (/^(load|next|prev|search|filter|home|menu|about)/i.test(text)) return;
      const linkEl = el.closest('a') || el.querySelector('a');
      const website = linkEl?.href?.startsWith('http') ? linkEl.href : '';
      if (text && text === text.toUpperCase() && text.length > 3) {
        if (addExhibitor({ name: text, website })) added++;
      }
    });
    return added;
  }

  // MutationObserver — catch dynamically injected cards
  let mutationTimer;
  const observer = new MutationObserver(() => {
    clearTimeout(mutationTimer);
    mutationTimer = setTimeout(() => {
      const added = scrapeVisibleCards();
      if (added > 0) sendCount();
    }, 300);
  });
  observer.observe(document.documentElement, { childList: true, subtree: true });

  // ════════════════════════════════════════════════════════════════════════════
  //  Pagination strategies
  // ════════════════════════════════════════════════════════════════════════════

  // ── Strategy detection ─────────────────────────────────────────────────────

  function detectStrategy() {
    if (hasLoadMoreButton()) return 'load-more';
    if (hasNextPageButton())  return 'pagination';
    if (pageIsScrollable())   return 'infinite-scroll';
    return 'static';
  }

  function hasLoadMoreButton() {
    return !!findLoadMoreButton();
  }
  function hasNextPageButton() {
    return !!findNextPageButton();
  }
  function pageIsScrollable() {
    return document.body.scrollHeight > window.innerHeight + 200;
  }

  // ── "Load More" button finder ──────────────────────────────────────────────

  const LOAD_MORE_RE = /load\s*more|show\s*more|view\s*more|see\s*more|load\s*results|завантажити|ещё|загрузить/i;

  function findLoadMoreButton() {
    const candidates = document.querySelectorAll(
      'button, a[role="button"], [class*="load-more"], [class*="loadMore"], [class*="load_more"], [id*="loadMore"], [id*="load-more"]'
    );
    for (const el of candidates) {
      const text = (el.innerText || el.value || el.getAttribute('aria-label') || '').trim();
      if (LOAD_MORE_RE.test(text) && isVisible(el) && !el.disabled) return el;
    }
    return null;
  }

  // ── Next-page button finder ────────────────────────────────────────────────

  const NEXT_RE = /^\s*(next|next page|›|»|>|>>|forward|\u003e)\s*$/i;

  function findNextPageButton() {
    // Try rel="next" first (most reliable)
    const relNext = document.querySelector('a[rel="next"]');
    if (relNext && isVisible(relNext)) return relNext;

    // aria-label
    const ariaNext = document.querySelector('[aria-label*="next" i], [aria-label*="Next" i]');
    if (ariaNext && isVisible(ariaNext) && !ariaNext.disabled) return ariaNext;

    // Text / character match
    const candidates = document.querySelectorAll(
      'a, button, [role="button"], [class*="next"], [class*="pagination"] a, [class*="pager"] a'
    );
    for (const el of candidates) {
      if (!isVisible(el) || el.disabled) continue;
      const text = (el.innerText || el.getAttribute('aria-label') || '').trim();
      if (NEXT_RE.test(text)) return el;
    }
    return null;
  }

  function isVisible(el) {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    const style = window.getComputedStyle(el);
    return style.display !== 'none' && style.visibility !== 'hidden'
           && style.opacity !== '0' && r.width > 0 && r.height > 0;
  }

  // ── Wait helpers ───────────────────────────────────────────────────────────

  function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

  async function waitForNewContent(before, timeoutMs = 8000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      await sleep(400);
      if (exhibitorMap.size > before) return true;
      // Also check DOM count
      if (document.querySelectorAll(CARD_SELECTORS).length > before) return true;
    }
    return false;
  }

  // ── Strategy 2: infinite scroll ───────────────────────────────────────────

  async function runInfiniteScroll() {
    sendStatus('Infinite scroll detected — auto-scrolling…');
    let lastCount = 0, stalls = 0;

    while (stalls < 3) {
      window.scrollTo({ top: document.body.scrollHeight, behavior: 'smooth' });
      await sleep(1800);
      scrapeVisibleCards();
      const current = exhibitorMap.size;
      if (current === lastCount) stalls++;
      else { stalls = 0; lastCount = current; sendCount(); }
    }

    // Scroll back to top
    window.scrollTo({ top: 0, behavior: 'smooth' });
    sendStatus(`Infinite scroll done — ${exhibitorMap.size} exhibitors.`);
    sendAll();
  }

  // ── Strategy 3: Load More button ──────────────────────────────────────────

  async function runLoadMore() {
    sendStatus('"Load More" detected — clicking automatically…');
    let clicks = 0;

    while (true) {
      scrapeVisibleCards();
      sendCount();

      const btn = findLoadMoreButton();
      if (!btn) break;

      const before = exhibitorMap.size;
      btn.click();
      clicks++;
      await sleep(300); // give React/Vue a tick to start loading
      sendStatus(`Clicked "Load More" (×${clicks}), waiting for results…`);

      const got = await waitForNewContent(before, 10000);
      if (!got) break; // no new items appeared → we're done
    }

    sendStatus(`Load More done (${clicks} clicks) — ${exhibitorMap.size} exhibitors.`);
    sendAll();
  }

  // ── Strategy 4: numbered pagination ──────────────────────────────────────

  async function runPagination() {
    sendStatus('Numbered pagination detected — iterating pages…');
    let pageNum = 1;

    while (true) {
      scrapeVisibleCards();
      sendCount();

      const next = findNextPageButton();
      if (!next) break;

      const before = exhibitorMap.size;
      const beforeCards = document.querySelectorAll(CARD_SELECTORS).length;

      next.click();
      pageNum++;
      await sleep(400);
      sendStatus(`Page ${pageNum} loading…`);

      // Wait until the cards on the page change
      const deadline = Date.now() + 10000;
      let changed = false;
      while (Date.now() < deadline) {
        await sleep(500);
        if (document.querySelectorAll(CARD_SELECTORS).length !== beforeCards) {
          changed = true; break;
        }
        if (exhibitorMap.size > before) { changed = true; break; }
      }
      if (!changed) break;
    }

    sendStatus(`Pagination done (${pageNum} pages) — ${exhibitorMap.size} exhibitors.`);
    sendAll();
  }

  // ── Master: auto-detect and run ───────────────────────────────────────────

  async function runAutoStrategy() {
    if (paginRunning) { sendStatus('Already running…'); return; }
    paginRunning = true;

    // Initial scrape
    scrapeVisibleCards();
    sendCount();

    const strategy = detectStrategy();
    post('STRATEGY', { strategy });

    if (strategy === 'load-more')      await runLoadMore();
    else if (strategy === 'pagination') await runPagination();
    else if (strategy === 'infinite-scroll') await runInfiniteScroll();
    else {
      sendStatus('Static page — DOM scraped.');
      sendAll();
    }
    paginRunning = false;
  }

  // ── Manual DOM scan ───────────────────────────────────────────────────────

  function manualDomScan() {
    const added = scrapeVisibleCards();
    sendStatus(`DOM scan: ${added} new, ${exhibitorMap.size} total.`);
    sendAll();
  }

  // ════════════════════════════════════════════════════════════════════════════
  //  Message bridge (from content.js)
  // ════════════════════════════════════════════════════════════════════════════

  window.addEventListener('message', (e) => {
    if (!e.data?.__mys_scraper) return;
    switch (e.data.type) {
      case 'GET_DATA':       sendAll();          break;
      case 'GET_COUNT':      sendCount();        break;
      case 'SCRAPE_DOM':     manualDomScan();    break;
      case 'AUTO_PAGINATE':  runAutoStrategy();  break;
      case 'DETECT_STRATEGY':
        post('STRATEGY', { strategy: detectStrategy() });
        break;
    }
  });

  // ── Init ──────────────────────────────────────────────────────────────────
  window.addEventListener('load', () => {
    scrapeVisibleCards();
    sendCount();
    // Auto-detect strategy after a small delay (page JS may add buttons late)
    setTimeout(() => {
      const s = detectStrategy();
      post('STRATEGY', { strategy: s });
      sendStatus(STRATEGY_LABELS[s] || 'Ready.');
    }, 1200);
  });

  const STRATEGY_LABELS = {
    'load-more':       '🔵 "Load More" button detected — click Auto-paginate to start.',
    'pagination':      '🔵 Numbered pagination detected — click Auto-paginate to start.',
    'infinite-scroll': '🔵 Infinite scroll detected — click Auto-paginate to auto-scroll.',
    'static':          '🟢 Static page — all data visible.',
  };

  post('READY', { url: location.href });
  console.log('[Scraper] Injected ✓');
})();
