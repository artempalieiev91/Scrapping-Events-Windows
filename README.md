# MapYourShow Exhibitor Scraper — Chrome Extension

Scrapes **company names**, **websites**, and booth numbers from any
[MapYourShow](https://mapyourshow.com) event platform page
(exhibitor galleries, floor plans, etc.).

Works on sites like:
- `https://medbos26.mapyourshow.com/8_0/explore/exhibitor-gallery.cfm`
- `https://rema26.mapyourshow.com/8_0/exhview/index.cfm`
- Any `*.mapyourshow.com` subdomain

---

## Installation (Chrome / Edge)

1. Open Chrome and go to `chrome://extensions/`
2. Enable **Developer mode** (toggle, top-right corner)
3. Click **"Load unpacked"**
4. Select this folder: `Scrapping Plagin`
5. The extension icon appears in the toolbar

---

## How to use

### Exhibitor Gallery page (e.g. medbos26…)

1. Open the exhibitor gallery URL in Chrome
2. Click the extension icon (📋) in the toolbar
3. The extension **automatically intercepts** the API calls the page makes
   and begins collecting all exhibitor batches in the background
4. The counter in the popup updates in real time
5. **Scroll down** on the page to trigger more loads
   (the extension captures each batch automatically)
6. Once the counter stops growing, click **⬇️ Export CSV**
7. A CSV file is saved to your Downloads folder

### Floor Plan page (e.g. rema26…)

1. Open the floor plan URL
2. Click the extension icon
3. Wait a few seconds — the extension auto-fetches all exhibitor data
4. Click **⬇️ Export CSV**

### Scan DOM (manual fallback)

If the automatic API interception misses some records, click **🔄 Scan DOM**
to force a scan of all visible HTML cards on the page.

---

## Output CSV format

```
Company Name,Website,Booth
Acme Medical Inc,https://acme.com,B-123
Another Corp,,C-45
```

- **Company Name** — always present
- **Website** — when available on the page
- **Booth** — booth number (when available)

---

## Troubleshooting

| Issue | Fix |
|---|---|
| Counter stays at 0 | Make sure you are on a `*.mapyourshow.com` page and reload it |
| Counter stopped growing | Scroll the page to the bottom to load more batches, then wait |
| Export says "No data" | Click **🔄 Scan DOM** first |
| Some exhibitors missing | The page loads in batches — scroll through all of them |

---

## Technical notes

- Uses **Manifest V3**; works in Chrome 88+ and Edge 88+
- Intercepts both `fetch` and `XMLHttpRequest` to capture API responses
- Also uses a `MutationObserver` to catch HTML-rendered cards
- Deduplicates by company name (case-insensitive)
- No external dependencies, no data leaves your browser
