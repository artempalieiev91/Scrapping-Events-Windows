#!/usr/bin/env python3
"""
Exhibitor Scraper
=================
Reads events.csv  (columns: Event Name, URL)
Outputs one  CSV  per event into  output/EventName.csv
  columns: Company Name, Website

Usage:
    python scraper.py              # reads events.csv
    python scraper.py my_list.csv  # reads custom file
"""

import asyncio
import csv
import json
import re
import sys
from pathlib import Path

from playwright.async_api import async_playwright, Page, BrowserContext

# ── Config ────────────────────────────────────────────────────────────────────
OUTPUT_DIR       = Path("output")
HEADLESS         = False   # set True to hide browser window
ACTION_WAIT_MS   = 2_000   # ms to wait after click / scroll
MAX_PAGES        = 300     # safety cap for pagination loops
MAX_STALL_ROUNDS = 4       # infinite-scroll: stop after N empty rounds

# MapYourShow API pattern
API_RE = re.compile(
    r"cfcs/(search|utils|floorplan|exhibitor|exhdata)\.cfc"
    r"|getExhibitor|exhibitorList|searchExhibitor|getboothinfo|getExhibitorsByBooth",
    re.I,
)


# ── Data helpers ──────────────────────────────────────────────────────────────

class EventData:
    """Holds deduplicated exhibitor records for one event."""

    def __init__(self):
        self._map: dict[str, dict] = {}   # normalized_name → record

    def add(self, name: str, website: str = "") -> bool:
        name = (name or "").strip()
        if not name:
            return False
        key = name.lower()
        if key not in self._map:
            self._map[key] = {
                "Company Name": name,
                "Website": _clean_url(website),
            }
            return True
        # Enrich website if we now have one
        if not self._map[key]["Website"] and website:
            self._map[key]["Website"] = _clean_url(website)
        return False

    def rows(self) -> list[dict]:
        return sorted(self._map.values(), key=lambda r: r["Company Name"].lower())

    def __len__(self):
        return len(self._map)


def _clean_url(u: str) -> str:
    u = (u or "").strip()
    if re.match(r"https?://", u, re.I):
        return u
    if re.match(r"www\.", u, re.I):
        return "https://" + u
    return ""


# ── MapYourShow JSON extractor ────────────────────────────────────────────────

_NAME_KEYS = ("name", "companyName", "exhibitorName", "boothName", "displayName",
              "NAME", "COMPANYNAME", "EXHIBITORNAME", "BOOTHNAME", "DISPLAYNAME")
_URL_KEYS  = ("website", "url", "webAddress", "webUrl", "websiteUrl",
              "WEBSITE", "URL", "WEBADDRESS", "WEBURL")


def _looks_exhibitor(obj: dict) -> bool:
    keys_low = {k.lower() for k in obj}
    return bool(keys_low & {"name", "companyname", "exhibitorname", "boothname", "displayname"})


def extract_from_json(data, ev: EventData) -> int:
    added = 0
    if isinstance(data, list):
        for item in data:
            if isinstance(item, dict):
                if _looks_exhibitor(item):
                    name = next((item[k] for k in _NAME_KEYS if item.get(k)), "")
                    url  = next((item[k] for k in _URL_KEYS  if item.get(k)), "")
                    if ev.add(name, url):
                        added += 1
                else:
                    added += extract_from_json(item, ev)
    elif isinstance(data, dict):
        for v in data.values():
            if isinstance(v, (dict, list)):
                added += extract_from_json(v, ev)
    return added


def _read_total(data) -> int:
    if not isinstance(data, dict):
        return 0
    for k in ("totalResults", "totalCount", "total",
              "TOTALRESULTS", "TOTALCOUNT", "TOTAL"):
        v = data.get(k) or (data.get("data") or {}).get(k)
        if v:
            try:
                return int(v)
            except (TypeError, ValueError):
                pass
    return 0


def _patch_body(body: str, page_num: int, per_page: int) -> str:
    if not body:
        return f"currentPage={page_num}&resultsPerPage={per_page}"
    body = re.sub(r"(currentPage|pageNum|page)=\d+",
                  lambda m: f"{m.group(1)}={page_num}", body, flags=re.I)
    body = re.sub(r"(resultsPerPage|pageSize|numRows|perPage)=\d+",
                  lambda m: f"{m.group(1)}={per_page}", body, flags=re.I)
    if not re.search(r"currentPage", body, re.I):
        body += f"&currentPage={page_num}"
    return body


# ── DOM scraper ───────────────────────────────────────────────────────────────

_JS_SCRAPE = """
() => {
  const CARD = [
    ".exhibitor-card",".exhibitorCard","[class*='exhibitor-item']",
    "[class*='exhibitorItem']","[data-exhibitorid]","[data-exhibitor-id]",
    ".company-card","[class*='company-card']","[class*='companyCard']",
    "[class*='booth-card']","[class*='boothCard']",
    "article","[role='listitem']",
    "[class*='tile']","[class*='result-item']","[class*='resultItem']",
  ].join(",");

  const NAME = [
    "[class*='company-name']","[class*='companyName']",
    "[class*='exhibitor-name']","[class*='exhibitorName']",
    "h2","h3","h4","strong",
    "[class*='name']","[class*='title']",
  ].join(",");

  const out = [];
  document.querySelectorAll(CARD).forEach(card => {
    const nameEl = card.querySelector(NAME);
    if (!nameEl) return;
    const name = (nameEl.innerText || "").trim();
    if (!name || name.length > 200 || name.length < 2) return;

    let website = "";
    for (const a of card.querySelectorAll("a[href]")) {
      const h = a.href || "";
      if (h && !/^(javascript|mailto|tel|#)/i.test(h) &&
          !h.includes(location.hostname)) {
        website = h; break;
      }
    }

    let booth = "";
    const bEl = card.querySelector(
      "[class*='booth-number'],[class*='boothNumber'],[class*='stand']"
    );
    if (bEl) booth = (bEl.innerText || "").replace(/stand\\s*[:#]?\\s*/i,"").trim();
    if (!booth) {
      const m = (card.innerText||"").match(/\\bstand\\s*[:#]?\\s*([A-Z0-9\\-]+)/i);
      if (m) booth = m[1];
    }

    out.push({ name, website, booth });
  });
  return out;
}
"""


async def scrape_dom(page: Page, ev: EventData) -> int:
    try:
        rows = await page.evaluate(_JS_SCRAPE)
        added = 0
        for r in (rows or []):
            if ev.add(r.get("name", ""), r.get("website", "")):
                added += 1
        return added
    except Exception as exc:
        print(f"    [dom] {exc}")
        return 0


# ── Pagination button finders ─────────────────────────────────────────────────

_LOAD_MORE_RE = re.compile(
    r"load\s*more|show\s*more|view\s*more|see\s*more|load\s*results"
    r"|більше|ещё|загрузить|завантажити",
    re.I,
)
_NEXT_RE = re.compile(r"^\s*(next|next\s*page|›|»|>|>>)\s*$", re.I)


async def _find_load_more(page: Page):
    for sel in (
        "button", "a[role='button']",
        "[class*='load-more']", "[class*='loadMore']",
        "[id*='loadMore']", "[id*='load-more']",
    ):
        for el in await page.query_selector_all(sel):
            if not await el.is_visible():
                continue
            text = (await el.inner_text() or "").strip()
            if _LOAD_MORE_RE.search(text):
                disabled = await el.get_attribute("disabled")
                if disabled is None:
                    return el
    return None


async def _find_next(page: Page):
    # rel="next"
    el = await page.query_selector("a[rel='next']")
    if el and await el.is_visible():
        return el

    # aria-label
    for sel in ("[aria-label*='next' i]", "[aria-label*='Next']"):
        el = await page.query_selector(sel)
        if el and await el.is_visible():
            if await el.get_attribute("disabled") is None:
                return el

    # text / class match
    for sel in (
        "a", "button", "[role='button']",
        "[class*='next']", "[class*='pagination'] a", "[class*='pager'] a",
    ):
        for el in await page.query_selector_all(sel):
            if not await el.is_visible():
                continue
            text = (await el.inner_text() or "").strip()
            if _NEXT_RE.match(text):
                if await el.get_attribute("disabled") is None:
                    return el
    return None


# ── Pagination strategies ─────────────────────────────────────────────────────

async def _run_load_more(page: Page, ev: EventData, label: str):
    clicks = 0
    while clicks < MAX_PAGES:
        await scrape_dom(page, ev)
        btn = await _find_load_more(page)
        if btn is None:
            break
        before = len(ev)
        try:
            await btn.scroll_into_view_if_needed()
            await btn.click()
        except Exception:
            break
        clicks += 1
        print(f"    [{label}] Load More ×{clicks}  ({len(ev)} so far)…")
        await page.wait_for_timeout(ACTION_WAIT_MS)
        await scrape_dom(page, ev)
        if len(ev) == before:
            await page.wait_for_timeout(3_000)
            await scrape_dom(page, ev)
            if len(ev) == before:
                break
    print(f"    [{label}] Load More done  ({clicks} clicks, {len(ev)} total)")


async def _run_pagination(page: Page, ev: EventData, label: str):
    page_num = 1
    while page_num <= MAX_PAGES:
        await scrape_dom(page, ev)

        # record how many cards are visible now
        card_count_before = await page.evaluate(
            "() => document.querySelectorAll("
            "\"article,[role='listitem'],[class*='exhibitor-card'],"
            "[class*='result-item'],[class*='tile']\").length"
        )

        btn = await _find_next(page)
        if btn is None:
            break
        try:
            await btn.scroll_into_view_if_needed()
            await btn.click()
        except Exception:
            break

        page_num += 1
        print(f"    [{label}] Page {page_num}…")

        # Wait until card count changes or time out
        try:
            await page.wait_for_function(
                f"""() => document.querySelectorAll(
                    "article,[role='listitem'],[class*='exhibitor-card'],"
                    + "[class*='result-item'],[class*='tile']"
                ).length !== {card_count_before}""",
                timeout=8_000,
            )
        except Exception:
            await page.wait_for_timeout(ACTION_WAIT_MS)

    print(f"    [{label}] Pagination done  ({page_num} pages, {len(ev)} total)")


async def _run_infinite_scroll(page: Page, ev: EventData, label: str):
    stalls, rounds, last = 0, 0, 0
    while stalls < MAX_STALL_ROUNDS and rounds < MAX_PAGES:
        await page.evaluate("window.scrollTo(0, document.body.scrollHeight)")
        await page.wait_for_timeout(ACTION_WAIT_MS)
        await scrape_dom(page, ev)
        current = len(ev)
        rounds += 1
        if current == last:
            stalls += 1
        else:
            stalls = 0
            last = current
            print(f"    [{label}] Scroll round {rounds}: {current} total")
    print(f"    [{label}] Infinite scroll done  ({rounds} rounds, {len(ev)} total)")


async def _detect_strategy(page: Page) -> str:
    if await _find_load_more(page) is not None:
        return "load-more"
    if await _find_next(page) is not None:
        return "pagination"
    scrollable = await page.evaluate(
        "() => document.body.scrollHeight > window.innerHeight + 300"
    )
    return "infinite-scroll" if scrollable else "static"


# ── MapYourShow API: fetch all pages from inside the browser ──────────────────

async def _mys_api_all_pages(page: Page, ev: EventData,
                              api_url: str, method: str, body: str,
                              label: str):
    per_page = 100
    page_num = 1
    total = 0
    empty = 0

    while empty < 2:
        patched = _patch_body(body or "", page_num, per_page)
        try:
            raw = await page.evaluate(
                """async ([url, method, body]) => {
                    const r = await fetch(url, {
                        method,
                        headers: {
                            'Content-Type':
                                'application/x-www-form-urlencoded; charset=UTF-8',
                            'X-Requested-With': 'XMLHttpRequest',
                        },
                        credentials: 'same-origin',
                        body,
                    });
                    return r.json();
                }""",
                [api_url, method, patched],
            )
        except Exception as exc:
            print(f"    [{label}] API page {page_num} error: {exc}")
            break

        if not isinstance(raw, (dict, list)):
            empty += 1
            page_num += 1
            continue

        if not total:
            total = _read_total(raw) if isinstance(raw, dict) else 0

        before = len(ev)
        extract_from_json(raw, ev)
        gained = len(ev) - before

        if gained == 0:
            empty += 1
        else:
            empty = 0
            print(f"    [{label}] API page {page_num}: +{gained} ({len(ev)} total)")

        if total and len(ev) >= total:
            break

        page_num += 1

    print(f"    [{label}] API done  ({page_num} pages, {len(ev)} total)")


# ── Single-URL scrape ─────────────────────────────────────────────────────────

async def scrape_url(
    context: BrowserContext,
    event_name: str,
    url: str,
) -> list[dict]:
    ev    = EventData()
    label = event_name[:30]

    # Where we store the first detected API call
    api_hit: dict = {}

    page = await context.new_page()

    async def on_response(resp):
        if api_hit:
            return
        if not API_RE.search(resp.url):
            return
        try:
            body_bytes = await resp.body()
            data = json.loads(body_bytes)
            added = extract_from_json(data, ev)
            if added:
                api_hit["url"]    = resp.url
                api_hit["method"] = resp.request.method
                api_hit["body"]   = resp.request.post_data or ""
                print(f"    [{label}] MapYourShow API: +{added} on first hit")
        except Exception:
            pass

    page.on("response", on_response)

    try:
        print(f"  → Opening {url}")
        await page.goto(url, wait_until="domcontentloaded", timeout=45_000)
        await page.wait_for_timeout(3_000)   # let initial XHR fire

        if api_hit:
            # ── MapYourShow: fetch all pages via same-origin fetch ──────────
            await _mys_api_all_pages(
                page, ev,
                api_hit["url"], api_hit["method"], api_hit["body"],
                label,
            )
        else:
            # ── Generic site: DOM + pagination strategy ─────────────────────
            await scrape_dom(page, ev)
            strategy = await _detect_strategy(page)
            print(f"    [{label}] Strategy detected: {strategy}")

            if strategy == "load-more":
                await _run_load_more(page, ev, label)
            elif strategy == "pagination":
                await _run_pagination(page, ev, label)
            elif strategy == "infinite-scroll":
                await _run_infinite_scroll(page, ev, label)
            else:
                print(f"    [{label}] Static page — DOM scraped.")

    except Exception as exc:
        print(f"  ✗ Error on {url}: {exc}")
    finally:
        await page.close()

    print(f"  ✓ {event_name}: {len(ev)} companies collected")
    return ev.rows()


# ── CSV output ────────────────────────────────────────────────────────────────

def _safe_filename(name: str) -> str:
    name = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", name)
    name = name.strip(". ")
    return name[:100] or "event"


def save_csv(event_name: str, rows: list[dict]) -> Path:
    OUTPUT_DIR.mkdir(exist_ok=True)
    path = OUTPUT_DIR / f"{_safe_filename(event_name)}.csv"
    with open(path, "w", newline="", encoding="utf-8-sig") as fh:
        writer = csv.DictWriter(fh, fieldnames=["Company Name", "Website"])
        writer.writeheader()
        writer.writerows(rows)
    return path


# ── Input reader ──────────────────────────────────────────────────────────────

def read_events(path: str) -> list[tuple[str, str]]:
    """
    Accepts CSV or TSV files.
    Tries to find columns named (case-insensitive):
      event name / name  →  first column
      url / link / website  →  second column
    Falls back to positional columns 0 and 1.
    """
    events: list[tuple[str, str]] = []
    with open(path, newline="", encoding="utf-8-sig") as fh:
        # Detect delimiter
        sample = fh.read(4096)
        fh.seek(0)
        delimiter = "\t" if sample.count("\t") > sample.count(",") else ","

        reader = csv.DictReader(fh, delimiter=delimiter)
        headers = [h.lower().strip() for h in (reader.fieldnames or [])]

        name_col = next(
            (reader.fieldnames[i] for i, h in enumerate(headers)
             if h in ("event name", "event_name", "eventname", "name")),
            reader.fieldnames[0] if reader.fieldnames else None,
        )
        url_col = next(
            (reader.fieldnames[i] for i, h in enumerate(headers)
             if h in ("url", "link", "website", "href")),
            reader.fieldnames[1] if reader.fieldnames and len(reader.fieldnames) > 1 else None,
        )

        for row in reader:
            name = (row.get(name_col) or "").strip()
            url  = (row.get(url_col)  or "").strip()
            if name and url:
                if not url.startswith("http"):
                    url = "https://" + url
                events.append((name, url))

    return events


# ── Entry point ───────────────────────────────────────────────────────────────

async def main():
    input_file = sys.argv[1] if len(sys.argv) > 1 else "events.csv"

    if not Path(input_file).exists():
        print(f"\n  Input file not found: {input_file}")
        print("  Create  events.csv  with two columns: Event Name, URL\n")
        sys.exit(1)

    events = read_events(input_file)
    if not events:
        print("  No valid rows found in the input file.")
        sys.exit(1)

    print(f"\n  Loaded {len(events)} event(s) from {input_file}\n")
    print("=" * 60)

    results_summary: list[tuple[str, int, Path]] = []

    async with async_playwright() as pw:
        browser = await pw.chromium.launch(headless=HEADLESS)
        context = await browser.new_context(
            viewport={"width": 1280, "height": 900},
            user_agent=(
                "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
                "AppleWebKit/537.36 (KHTML, like Gecko) "
                "Chrome/124.0.0.0 Safari/537.36"
            ),
        )

        try:
            for idx, (event_name, url) in enumerate(events, 1):
                print(f"\n[{idx}/{len(events)}]  {event_name}")
                rows = await scrape_url(context, event_name, url)

                if rows:
                    csv_path = save_csv(event_name, rows)
                    results_summary.append((event_name, len(rows), csv_path))
                    print(f"  💾 Saved → {csv_path}  ({len(rows)} rows)")
                else:
                    print(f"  ⚠  No companies found for: {event_name}")
        finally:
            await browser.close()

    print("\n" + "=" * 60)
    print("SUMMARY")
    print("=" * 60)
    for name, count, path in results_summary:
        print(f"  {count:>4}  companies   {path.name}")
    print(f"\n  All files saved to: {OUTPUT_DIR.resolve()}\n")


if __name__ == "__main__":
    asyncio.run(main())
