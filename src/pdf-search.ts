import {
    state,
    isCurrentGeneration,
    beginSearch,
    isCurrentSearch,
    createSearchCache,
    createKeywordCounts,
} from './state';
import * as dom from './dom';
import { getKeywordRegex, normalizeKeywordMatch } from './keyword-regex';
import { projectItemBox, unionBoxes, sameTextLine } from './pdf-coords';
import { fn, KEYWORDS } from './cross';
import { clearHighlights, renderAllHighlights } from './pdf-highlights';

state.searchResults = [];
state.currentMatchIndex = -1;
state.searchCache = createSearchCache();
state.textPageCache = {};

/** Below this many text runs, cloning to a worker costs more than joining inline. */
const WORKER_ITEM_THRESHOLD = 2000;

/**
 * Gap and line test between two text runs, measured in the direction the text
 * actually runs. A run rotated 90 or 270 degrees (its transform leans on the y
 * axis) advances along y, so its width and the gap live there and "same line"
 * is the distance on x. Comparing x for those runs misjoined lines, which
 * changed the extracted text and with it every match count on the page.
 */
function runSpacing(prevItem, item) {
    const t = item.transform;
    const p = prevItem.transform;
    // The scale factor in either orientation. t[0] is ~0 for a rotated run and
    // used to fall back to a flat 12.
    const fontSize = Math.hypot(t[0], t[1]) || 12;
    if (Math.abs(t[1]) > Math.abs(t[0])) {
        // +1 for 90 degrees (y grows along the run), -1 for 270.
        const sign = Math.sign(t[1]) || 1;
        return {
            sameLine: Math.abs(t[4] - p[4]) <= fontSize * 0.5,
            gap: sign * (t[5] - p[5]) - prevItem.width,
        };
    }
    return {
        sameLine: Math.abs(t[5] - p[5]) <= fontSize * 0.5,
        gap: t[4] - (p[4] + prevItem.width),
    };
}

/**
 * Canonical implementation of pdf.js TextContent → page text.
 *
 * `doc_processor_worker.js` (`processTextContentOnItems`) carries a copy of
 * this — the DOCX/OCR path runs in a worker and cannot import this module — and
 * must be changed in step with it. If the two drift, the same page yields
 * different text, and therefore different matches, depending on which path
 * loaded it.
 */
/**
 * Canonical text-run join. A behaviourally identical copy lives in
 * doc_processor_worker.js; any change here must be mirrored there or counts
 * differ depending on which path processed the page.
 */
export function processTextContent(textContent) {
    let pageText = '';
    const items = [];
    let prevItem = null;
    for (const item of textContent.items) {
        if (prevItem) {
            const { sameLine, gap } = runSpacing(prevItem, item);
            if (sameLine) {
                if (gap > 0) {
                    pageText += ' ';
                    items.push({ text: ' ', transform: item.transform, width: 0, height: item.height });
                }
            } else {
                const hyphenBreak = /-\s*$/.test(prevItem.str) && /^\w/.test(item.str);
                if (hyphenBreak) {
                    pageText = pageText.slice(0, -1);
                    if (items.length > 0) items[items.length - 1].text = items[items.length - 1].text.slice(0, -1);
                } else {
                    pageText += ' ';
                    items.push({ text: ' ', transform: item.transform, width: 0, height: item.height });
                }
            }
        }
        pageText += item.str;
        items.push({ text: item.str, transform: item.transform, width: item.width, height: item.height });
        prevItem = item;
    }
    return { text: pageText, items };
}

export function buildOffsetMap(textItems) {
    const offsets = [];
    let acc = 0;
    for (const item of textItems) {
        offsets.push(acc);
        acc += item.text.length;
    }
    return { offsets, length: acc };
}

export function findStartItem(pos, offsets, items) {
    let lo = 0,
        hi = offsets.length - 1;
    while (lo < hi) {
        const mid = (lo + hi + 1) >>> 1;
        if (offsets[mid] <= pos) lo = mid;
        else hi = mid - 1;
    }
    return { item: items[lo], charStart: offsets[lo], index: lo };
}

export function findEndItem(endPos, startIdx, offsets, items) {
    let lo = startIdx,
        hi = offsets.length - 1;
    while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        const itemEnd = offsets[mid] + items[mid].text.length;
        if (endPos <= itemEnd) hi = mid;
        else lo = mid + 1;
    }
    return { item: items[lo], charStart: offsets[lo], index: lo };
}

/**
 * Project a match onto the page, one box per line fragment.
 *
 * A phrase split by a line break ("heat" / "bonded") used to lose its second
 * fragment: the two boxes do not overlap, so one of them was discarded. Both
 * fragments are returned now, in reading order, and the caller paints each.
 * Runs on the same line are still unioned into a single box so ordinary
 * matches keep one mark.
 */
export function computeMatchBoxes(matchStart, matchEnd, viewport, textItems, offsetMap) {
    const start = findStartItem(matchStart, offsetMap.offsets, textItems);
    const end = findEndItem(matchEnd, start.index, offsetMap.offsets, textItems);

    const startCharFrac = start.item.text.length > 0 ? (matchStart - start.charStart) / start.item.text.length : 0;
    const endCharFrac = end.item.text.length > 0 ? (matchEnd - end.charStart) / end.item.text.length : 1;

    const transform = viewport && viewport.transform;

    if (!transform) {
        const offsetY = viewport.offsetY || 0;
        const sx = start.item.transform[4] + startCharFrac * start.item.width;
        const sy = viewport.height + offsetY - (start.item.transform[5] + start.item.height);
        const endX = end.item.transform[4] + endCharFrac * end.item.width;
        const height = start.item.height;
        const width = Math.max(endX - sx, 4);
        return [{ x: sx, y: sy, width, height }];
    }

    const boxes = [];
    let fragmentItem = null;

    for (let i = start.index; i <= end.index; i++) {
        const item = textItems[i];
        if (!item || !item.text || item.text.length === 0) continue;
        const itemStart = offsetMap.offsets[i];
        const itemEnd = itemStart + item.text.length;
        if (matchEnd <= itemStart) break;
        if (matchStart >= itemEnd) continue;

        const from = Math.max(0, (matchStart - itemStart) / item.text.length);
        const to = Math.min(1, (matchEnd - itemStart) / item.text.length);
        if (to <= from) continue;

        const box = projectItemBox(item, transform, from, to);
        if (fragmentItem && boxes.length > 0 && sameTextLine(fragmentItem, item)) {
            boxes[boxes.length - 1] = unionBoxes(boxes[boxes.length - 1], box);
        } else {
            boxes.push(box);
            fragmentItem = item;
        }
    }

    if (boxes.length === 0) {
        boxes.push(projectItemBox(start.item, transform, startCharFrac, 1));
    }
    return boxes;
}

/**
 * Single-box view of a match, kept for callers that only need an anchor.
 * `x`/`y`/`width`/`height` describe the first fragment and `boxes` carries
 * every fragment for painting.
 */
export function computeMatchCoords(matchStart, matchEnd, viewport, textItems, offsetMap) {
    const boxes = computeMatchBoxes(matchStart, matchEnd, viewport, textItems, offsetMap);
    const first = boxes[0] || { x: 0, y: 0, width: 0, height: 0 };
    return { x: first.x, y: first.y, width: first.width, height: first.height, boxes };
}

const nowMs = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

/** How long the foreground pass may spend before giving up on a first match. */
const PREFIX_BUDGET_MS = 50;
/** Slice length for the background pass, so each slice stays a short task. */
const TAIL_SLICE_MS = 8;
/** Minimum gap between count/DOM updates during the background pass. */
const TAIL_EMIT_MS = 200;

/** Background indexing state for the open document. */
interface PrecomputeCursor {
    generation: number;
    /** Index run that produced this cursor; a cancel or newer run voids it. */
    token: number;
    /** Next page to scan from its first character. */
    nextPage: number;
    /** Canonical spelling of an explicitly requested keyword, or ''. */
    preferred: string;
}
let precomputeCursor: PrecomputeCursor | null = null;
// Token of the tail that currently owns the background pass. Keyed by run
// token rather than a boolean so a tail from a previous document or a
// cancelled run cannot block (or finish) the next one.
let tailToken: number | null = null;
// Every new index run claims a fresh token; `cancelIndexing()` bumps it too.
// A run whose token no longer matches stops at its next check.
let indexRunToken = 0;

/** True while run `token` is still active and belongs to the current document. */
function isActiveIndexRun(token: number, generation: number): boolean {
    return token === indexRunToken && isCurrentGeneration(generation);
}
let activeSearchDirty = false;
// Memoised flattening of every keyword's matches, invalidated whenever the
// cache changes size or the document does.
let allKeywordCache: { source: any; signature: string; results: any[] } | null = null;

/**
 * Scan one page for every keyword and append its matches to the cache.
 *
 * The regex is re-acquired for every page on purpose. `getKeywordRegex()`
 * hands back one shared global regex and resets `lastIndex` on **every** call,
 * so a concurrent `countKeywordMatches()` (a drop-scan, or the batch counter)
 * would otherwise rewind this page to offset 0 and duplicate every match
 * already collected. A page passed to this function is always scanned to its
 * end, which is also what keeps each keyword's array in page/text order without
 * a re-sort.
 *
 * Returns the matches this page produced, in scan order, so a background pass
 * can append the ones belonging to the active search without re-reading the
 * cache.
 */
async function scanPage(
    pageNum: number,
    generation: number,
    token: number,
): Promise<Array<{ keyword: string; result: any }>> {
    const cached = state.textPageCache[pageNum];
    if (!cached) return [];

    if (!cached.items) await fetchPageItems(pageNum);
    if (!isActiveIndexRun(token, generation)) return [];
    const textItems = cached.items;
    if (!textItems || textItems.length === 0) return [];

    const regex = getKeywordRegex(KEYWORDS);
    if (!regex) return [];

    const offsetMap = buildOffsetMap(textItems);
    const pushed: Array<{ keyword: string; result: any }> = [];

    let match;
    while ((match = regex.exec(cached.text)) !== null) {
        const canonical = normalizeKeywordMatch(match, KEYWORDS);
        if (!canonical) continue;

        if (state.searchCache[canonical] === undefined) state.searchCache[canonical] = [];

        const coords = computeMatchCoords(
            match.index,
            match.index + match[0].length,
            cached.viewport,
            textItems,
            offsetMap,
        );
        const result = { page: pageNum, ...coords };
        state.searchCache[canonical].push(result);
        pushed.push({ keyword: canonical, result });
    }

    return pushed;
}

/** Append tail matches, but only ones newer than the current match position. */
function appendTailResults(pushed: Array<{ keyword: string; result: any }>): void {
    const active = state.activeKeyword;
    if (!active || state.allKeywordMode) return;
    for (const { keyword, result } of pushed) {
        if (keyword !== active) continue;
        // Appended, never inserted: tail matches are always on later pages, so
        // every existing index — and the object `currentMatchIndex` points at —
        // keeps its position and the current highlight does not jump.
        state.searchResults.push(result);
        activeSearchDirty = true;
    }
}

/** Publish appended matches to the counter, the marks and the status. */
function flushActiveSearch(): void {
    if (!activeSearchDirty) return;
    activeSearchDirty = false;
    buildSearchResultsByPage();
    if (dom.matchTotal) dom.matchTotal.textContent = String(state.searchResults.length);
    if (dom.matchInput) dom.matchInput.max = String(state.searchResults.length);
    renderAllHighlights();
}

/**
 * Mark the document fully indexed and republish everything derived from the
 * counts. Called exactly once per generation, by whichever pass got to the last
 * page.
 */
function finishIndexing(): void {
    state.searchDeduplicated = true;
    // `_gsPageCacheReady` still means "fully indexed": global search and
    // cycle-all-keyword depend on the whole document, not just the prefix.
    state._gsPageCacheReady = true;
    // The flattened all-keyword list is memoised by cache identity + totals.
    allKeywordCache = null;
    setIndexingFlag(false);

    // Counts were published from the prefix, so the tree row and the totals are
    // understated until this runs.
    const doc = state.docDataCache[state.currentDocUrl];
    if (doc) {
        const counts = createKeywordCounts();
        for (const [kw, matches] of Object.entries(state.searchCache)) counts[kw] = matches.length;
        // OCR hits are added on top of the text counts here for the same reason
        // renderCard() does it: overwriting would silently drop them.
        if (doc._ocrCounts) {
            for (const [kw, c] of Object.entries(doc._ocrCounts)) counts[kw] = (counts[kw] || 0) + c;
        }
        doc.counts = counts;
    }

    flushActiveSearch();
    state.emit('keywords-changed');
    state.emit('stats-changed');
    state.emit('badge-changed');
    state.emit('results-changed');
}

/**
 * Publish "this document is still being indexed" for the UI and for tests.
 *
 * The match counter's *text* is never decorated: callers parse it as a number.
 * The flag lives on the attribute instead.
 */
function setIndexingFlag(on: boolean): void {
    if (typeof document === 'undefined' || !document.body) return;
    document.body.dataset.indexing = on ? '1' : '0';
    const total = dom.matchTotal as HTMLElement | null;
    if (!total) return;
    total.setAttribute('aria-busy', on ? 'true' : 'false');
    if (on) total.title = 'Indexing: the match count is still growing';
    else total.removeAttribute('title');
}

/**
 * Scan pages `startPage..totalPages` in the foreground, then publish the
 * finished index. Pages before `startPage` must already have pushed their
 * matches for this run, or their matches would be missing.
 */
async function scanPagesFrom(startPage: number, generation: number, token: number): Promise<void> {
    for (let pageNum = startPage; pageNum <= state.totalPages; pageNum++) {
        await scanPage(pageNum, generation, token);
        if (!isActiveIndexRun(token, generation)) return;
    }

    if (!isActiveIndexRun(token, generation)) return;
    finishIndexing();
}

/** Full scan. Unchanged behaviour; it is the fallback when the prefix cannot help. */
export async function precomputeAllSearches() {
    if (state.searchDeduplicated) return;

    if (!getKeywordRegex(KEYWORDS)) {
        state.searchDeduplicated = true;
        state._gsPageCacheReady = true;
        state.emit('keywords-changed');
        return;
    }

    const generation = state.docGeneration;
    const runToken = ++indexRunToken;
    precomputeCursor = null;

    await scanPagesFrom(1, generation, runToken);
}

/**
 * Index just far enough to land on the first match, then hand the rest to
 * `precomputeRemaining()`.
 *
 * The landing target is decided by cache insertion order, exactly as the full
 * scan decides it: the first page that produces a match inserts its keyword
 * first, so `loadPDF`'s "first keyword with entries" rule picks the same
 * keyword, and `performSearch()` → `goToMatch(0)` lands on the same occurrence.
 *
 * @returns `needsTail` false when indexing already finished (no keywords, a
 *   scan that reached the last page, or the no-match fallback), true when a
 *   background pass remains.
 */
export async function precomputePrefix(
    options: { preferredKeyword?: string; budgetMs?: number } = {},
): Promise<{ needsTail: boolean }> {
    const { preferredKeyword = '', budgetMs = PREFIX_BUDGET_MS } = options;

    if (state.searchDeduplicated) return { needsTail: false };

    if (!getKeywordRegex(KEYWORDS)) {
        state.searchDeduplicated = true;
        state._gsPageCacheReady = true;
        state.emit('keywords-changed');
        return { needsTail: false };
    }

    const generation = state.docGeneration;
    const runToken = ++indexRunToken;
    precomputeCursor = null;

    // Resolve the requested keyword to the spelling the cache will use, so
    // `loadPDF(url, 'tender')` finds the entries filed under 'Tender'.
    let preferred = '';
    if (preferredKeyword) {
        const lower = preferredKeyword.toLowerCase();
        preferred = (KEYWORDS || []).find((k) => k.toLowerCase() === lower) || preferredKeyword;
    }

    const started = nowMs();
    setIndexingFlag(true);

    let scannedThrough = 0;
    for (let pageNum = 1; pageNum <= state.totalPages; pageNum++) {
        const pushed = await scanPage(pageNum, generation, runToken);
        if (!isActiveIndexRun(runToken, generation)) return { needsTail: false };
        scannedThrough = pageNum;

        const landed = preferred ? pushed.some((p) => p.keyword === preferred) : pushed.length > 0;

        if (landed) {
            if (pageNum >= state.totalPages) {
                finishIndexing();
                return { needsTail: false };
            }
            precomputeCursor = { generation, token: runToken, nextPage: pageNum + 1, preferred };
            return { needsTail: true };
        }

        // Nothing to land on yet and the budget is gone: only a full scan can
        // tell a no-match document from a slow one. Pages 1..pageNum already
        // pushed every keyword's matches, so continue at the next page. Starting
        // over would count those matches twice.
        if (nowMs() - started > budgetMs) break;
    }

    await scanPagesFrom(scannedThrough + 1, generation, runToken);
    return { needsTail: false };
}

/**
 * Scan the remaining pages in short slices and fold the results into the active
 * search as they arrive.
 *
 * Yields with `setTimeout` rather than `requestAnimationFrame`: a hidden tab
 * pauses rAF, which would leave the document half-indexed until it is shown.
 */
export async function precomputeRemaining(): Promise<void> {
    const cursor = precomputeCursor;
    if (!cursor || state.searchDeduplicated) return;

    const { generation, token } = cursor;
    if (!isActiveIndexRun(token, generation)) {
        precomputeCursor = null;
        return;
    }

    // This run's tail is already going. A tail from an older run may still be
    // unwinding its last await; it stops on its next check and must not block
    // this one.
    if (tailToken === token) return;

    tailToken = token;
    precomputeCursor = null;
    let lastEmit = nowMs();

    try {
        while (cursor.nextPage <= state.totalPages) {
            const sliceStart = nowMs();
            while (cursor.nextPage <= state.totalPages && nowMs() - sliceStart < TAIL_SLICE_MS) {
                const pageNum = cursor.nextPage++;
                const pushed = await scanPage(pageNum, generation, token);
                if (!isActiveIndexRun(token, generation)) return;
                appendTailResults(pushed);
            }

            if (!isActiveIndexRun(token, generation)) return;

            if (nowMs() - lastEmit >= TAIL_EMIT_MS) {
                lastEmit = nowMs();
                flushActiveSearch();
            }

            await new Promise<void>((resolve) => setTimeout(resolve, 0));
        }

        if (!isActiveIndexRun(token, generation)) return;
        finishIndexing();
    } finally {
        // Only clear ownership if no newer run has taken it over.
        if (tailToken === token) tailToken = null;
    }
}

/**
 * Abandon the index currently running for the open document. The running tail
 * stops at its next check instead of appending into a cache that was cleared
 * for a new keyword list, and it will not call `finishIndexing()`.
 */
export function cancelIndexing(): void {
    indexRunToken++;
    precomputeCursor = null;
    tailToken = null;
    activeSearchDirty = false;
    setIndexingFlag(false);
}

/** True while the background pass for the open document is still running. */
export function isIndexing(): boolean {
    return (tailToken !== null && tailToken === indexRunToken) || !!precomputeCursor;
}

async function computeSearchForQuery(query) {
    if (!query) return;
    if (state.searchCache[query] !== undefined) return;
    if (state.searchDeduplicated) return;

    const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const localRegex = new RegExp(`\\b${escaped}\\b`, 'gi');
    const results = [];
    const generation = state.docGeneration;

    for (let pageNum = 1; pageNum <= state.totalPages; pageNum++) {
        const cached = state.textPageCache[pageNum];
        if (!cached) continue;

        const pageText = cached.text;
        const viewport = cached.viewport;

        if (!cached.items) await fetchPageItems(pageNum);
        if (!isCurrentGeneration(generation)) return;
        const textItems = cached.items;
        if (!textItems || textItems.length === 0) continue;

        const offsetMap = buildOffsetMap(textItems);

        let match;
        while ((match = localRegex.exec(pageText)) !== null) {
            if (!normalizeKeywordMatch(match)) continue;

            const coords = computeMatchCoords(
                match.index,
                match.index + match[0].length,
                viewport,
                textItems,
                offsetMap,
            );
            results.push({ page: pageNum, ...coords });
        }
    }

    if (!isCurrentGeneration(generation)) return;
    state.searchCache[query] = results;
}

export async function processTextContentAsync(textContent) {
    const pool = state.workerPool;
    const items = textContent.items;
    // postMessage structured-clones the whole items array synchronously on the
    // main thread, then clones the result back. For a normal page that costs
    // more than the linear join; only offload pages large enough to amortise it.
    if (pool && pool.initialized && items && items.length > WORKER_ITEM_THRESHOLD) {
        try {
            return await pool.runProcessTextContent(items);
        } catch (e) {
            // fall back to sync processing
        }
    }
    return processTextContent(textContent);
}

export async function fetchPageItems(pageNum) {
    if (!state.pdfDoc) return null;
    const cached = state.textPageCache[pageNum];
    if (!cached || cached.items) return cached?.items;

    try {
        const page = await state.pdfDoc.getPage(pageNum);
        const content = await page.getTextContent();
        const { items } = processTextContent(content);
        cached.items = items;
        return items;
    } catch (err) {
        console.warn('Failed to fetch page items for page ' + pageNum + ':', (err as Error).message);
        return null;
    }
}

function appendOcrResults(keyword) {
    const getter = fn.getOcrMatchesForKeyword;
    if (!getter) return;
    const matches = getter(keyword, state.currentDocUrl);
    if (!matches || matches.length === 0) return;

    // The old `.some()` per OCR hit made this O(matches x ocrHits). A set of
    // quantised (page, x, y) keys makes the duplicate check O(1) per hit.
    const seen = new Set<string>();
    for (const r of state.searchResults) {
        seen.add(r.x === undefined ? `${r.page}|ocr` : `${r.page}|${Math.round(r.x)}|${Math.round(r.y)}`);
    }

    for (const m of matches) {
        const hasCoords = m.x !== undefined;
        const key = hasCoords ? `${m.page}|${Math.round(m.x)}|${Math.round(m.y)}` : `${m.page}|ocr`;
        if (seen.has(key)) continue;
        seen.add(key);
        if (hasCoords) {
            state.searchResults.push({ page: m.page, x: m.x, y: m.y, width: m.width, height: m.height, ocr: true });
        } else {
            state.searchResults.push({ page: m.page, x: null, y: null, width: null, height: null, ocr: true });
        }
    }
}

function allKeywordResults(): any[] {
    const cache = state.searchCache;
    let entries = 0;
    let count = 0;
    for (const results of Object.values(cache)) {
        entries++;
        count += results.length;
    }
    const signature = entries + ':' + count;

    // Next/prev used to re-flatten and re-sort every match on every step. The
    // flattened list only changes when a page cache or the document does.
    if (allKeywordCache && allKeywordCache.source === cache && allKeywordCache.signature === signature) {
        return allKeywordCache.results;
    }

    const results = [];
    for (const [keyword, matches] of Object.entries(cache)) {
        for (const r of matches) {
            results.push({ ...r, keyword });
        }
    }
    results.sort((a, b) => a.page - b.page || a.y - b.y);
    allKeywordCache = { source: cache, signature, results };
    return results;
}

export function cycleAllKeywords() {
    if (!state.searchDeduplicated) return;

    const allResults = allKeywordResults();

    if (allResults.length === 0) return;

    const wasAlreadyAll = state.allKeywordMode && state.searchResults.length === allResults.length;

    state.allKeywordMode = true;
    state.activeKeyword = '';
    state.searchResults = allResults;
    buildSearchResultsByPage();

    if (wasAlreadyAll) {
        state.currentMatchIndex = (state.currentMatchIndex + 1) % allResults.length;
    } else {
        state.currentMatchIndex = 0;
    }

    dom.navGroup.classList.add('active');
    dom.navSep.style.display = '';
    dom.matchTotal.textContent = String(allResults.length);
    dom.matchInput.max = String(allResults.length);
    dom.matchInput.value = String(state.currentMatchIndex + 1);
    renderAllHighlights();
    state.emit('keywords-changed');
    state.emit('badge-changed');
    state.emit('results-changed');
    fn.startPrerender();
    fn.goToMatch(state.currentMatchIndex);
}

export async function performSearch(query) {
    if (!state.pdfDoc || !query) return;
    state.allKeywordMode = false;

    const generation = state.docGeneration;
    const token = beginSearch();

    let canonicalQuery = query;
    if (state.searchCache[query] === undefined) {
        const lower = query.toLowerCase();
        const found = (KEYWORDS || []).find((k) => k.toLowerCase() === lower);
        if (found && state.searchCache[found] !== undefined) canonicalQuery = found;
    }

    if (state.searchCache[canonicalQuery] !== undefined) {
        // Copy so appendOcrResults cannot mutate the shared cache array.
        state.searchResults = [...state.searchCache[canonicalQuery]];
        appendOcrResults(canonicalQuery);
        buildSearchResultsByPage();
        state.activeKeyword = canonicalQuery;
        state.currentMatchIndex = 0;
        showSearchResults();
        return;
    }

    state.activeKeyword = canonicalQuery;
    state.currentMatchIndex = 0;
    clearHighlights();
    state.searchResults = [];

    await computeSearchForQuery(canonicalQuery);
    if (!isCurrentGeneration(generation) || !isCurrentSearch(token)) return;

    state.searchResults = [...(state.searchCache[canonicalQuery] || [])];
    appendOcrResults(canonicalQuery);
    buildSearchResultsByPage();

    showSearchResults();
}

function showSearchResults() {
    if (state.searchResults.length > 0) {
        dom.navGroup.classList.add('active');
        dom.navSep.style.display = '';
        dom.matchTotal.textContent = String(state.searchResults.length);
        dom.matchInput.max = String(state.searchResults.length);
        dom.matchInput.value = '1';
        state.currentMatchIndex = 0;
        renderAllHighlights();
        state.emit('keywords-changed');
        state.emit('badge-changed');
        fn.startPrerender();
        fn.goToMatch(0);
    } else {
        // A cached query with no hits must still clear the marks painted by the
        // previous query, otherwise they stay on the page with no result behind
        // them.
        clearHighlights();
        state.searchResultsByPage = {};
        dom.navGroup.classList.remove('active');
        dom.navSep.style.display = '';
        dom.matchTotal.textContent = '0';
        dom.matchInput.value = '';
        state.currentMatchIndex = -1;
        state.emit('badge-changed');
        state.emit('keywords-changed');
    }
}

export function cycleSearch(query) {
    if (!state.pdfDoc || !query) return;
    state.allKeywordMode = false;

    if (state.searchCache[query] !== undefined) {
        const prevKeyword = state.activeKeyword;

        state.searchResults = [...state.searchCache[query]];
        appendOcrResults(query);
        buildSearchResultsByPage();
        state.activeKeyword = query;

        if (state.searchResults.length > 0) {
            dom.navGroup.classList.add('active');
            dom.navSep.style.display = '';
            const wasSameQuery = prevKeyword === query && state.currentMatchIndex >= 0;
            state.currentMatchIndex = wasSameQuery ? (state.currentMatchIndex + 1) % state.searchResults.length : 0;
            dom.matchTotal.textContent = String(state.searchResults.length);
            dom.matchInput.max = String(state.searchResults.length);
            dom.matchInput.value = String(state.currentMatchIndex + 1);
            state.emit('keywords-changed');
            renderAllHighlights();
            fn.goToMatch(state.currentMatchIndex);
        } else {
            clearHighlights();
            state.searchResultsByPage = {};
            dom.navGroup.classList.remove('active');
            dom.navSep.style.display = 'none';
            dom.matchTotal.textContent = '0';
            dom.matchInput.value = '';
            state.currentMatchIndex = -1;
            state.emit('keywords-changed');
        }
        return;
    }

    performSearch(query);
}

// Navigation rebuilds this index over every match even when neither the result
// array nor its length changed. Memoise by array identity + length; result
// objects themselves are shared, so in-place coordinate edits still show up.
const byPageMemo = new WeakMap<object, Map<number, Record<number, any[]>>>();

function buildSearchResultsByPage() {
    const results = state.searchResults;
    let versions = byPageMemo.get(results);
    const byPage = versions?.get(results.length);
    if (byPage) {
        state.searchResultsByPage = byPage;
        return;
    }

    const next: Record<number, any[]> = {};
    results.forEach((r, i) => {
        if (!next[r.page]) next[r.page] = [];
        next[r.page].push({ result: r, globalIndex: i });
    });
    if (!versions) {
        versions = new Map();
        byPageMemo.set(results, versions);
    }
    versions.set(results.length, next);
    state.searchResultsByPage = next;
}
