// @vitest-environment jsdom
// The prefix/tail paths publish results through pdf-highlights, which needs a DOM.
import { describe, it, expect, beforeEach } from 'vitest';
import {
    processTextContent,
    buildOffsetMap,
    findStartItem,
    findEndItem,
    computeMatchCoords,
    precomputeAllSearches,
    precomputePrefix,
    precomputeRemaining,
    isIndexing,
    cancelIndexing,
} from '../pdf-search';
import { state } from '../state';
import { setKeywords } from '../cross';
import { clearKeywordRegexCache, getKeywordRegex } from '../keyword-regex';

describe('processTextContent', () => {
    it('handles empty items', () => {
        const result = processTextContent({ items: [] });
        expect(result.text).toBe('');
        expect(result.items).toEqual([]);
    });

    it('concatenates single item', () => {
        const result = processTextContent({
            items: [{ str: 'hello', transform: [10, 0, 0, 10, 0, 0], width: 30, height: 10 }],
        });
        expect(result.text).toBe('hello');
        expect(result.items).toHaveLength(1);
    });

    it('inserts spaces between items on the same line with a gap', () => {
        const items = [
            { str: 'hello', transform: [10, 0, 0, 10, 0, 100], width: 30, height: 10 },
            { str: 'world', transform: [10, 0, 0, 10, 35, 100], width: 30, height: 10 },
        ];
        const result = processTextContent({ items });
        expect(result.text).toBe('hello world');
    });

    it('does not insert space for adjacent items without gap', () => {
        const items = [
            { str: 'hello', transform: [10, 0, 0, 10, 0, 100], width: 30, height: 10 },
            { str: 'world', transform: [10, 0, 0, 10, 30, 100], width: 30, height: 10 },
        ];
        const result = processTextContent({ items });
        expect(result.text).toBe('helloworld');
    });

    it('joins rotated runs along their vertical advance axis', () => {
        // 90 degree text: glyphs advance upward, so width and gaps are on y.
        const items = [
            { str: 'hello', transform: [0, 10, -10, 0, 100, 0], width: 30, height: 10 },
            { str: 'world', transform: [0, 10, -10, 0, 100, 30], width: 30, height: 10 },
        ];
        // The x/gap logic used to treat these as different lines and pad them.
        expect(processTextContent({ items }).text).toBe('helloworld');
    });

    it('inserts a space between rotated runs with a vertical gap', () => {
        const items = [
            { str: 'hello', transform: [0, 10, -10, 0, 100, 0], width: 30, height: 10 },
            { str: 'world', transform: [0, 10, -10, 0, 100, 35], width: 30, height: 10 },
        ];
        expect(processTextContent({ items }).text).toBe('hello world');
    });

    it('treats a sideways move as a new line for rotated runs', () => {
        const items = [
            { str: 'hello', transform: [0, 10, -10, 0, 100, 0], width: 30, height: 10 },
            { str: 'world', transform: [0, 10, -10, 0, 120, 40], width: 30, height: 10 },
        ];
        expect(processTextContent({ items }).text).toBe('hello world');
    });

    it('handles 270 degree runs, which advance downward', () => {
        const items = [
            { str: 'hello', transform: [0, -10, 10, 0, 100, 100], width: 30, height: 10 },
            { str: 'world', transform: [0, -10, 10, 0, 100, 70], width: 30, height: 10 },
        ];
        expect(processTextContent({ items }).text).toBe('helloworld');
    });

    it('inserts space for newline without hyphen break', () => {
        const items = [
            { str: 'hello', transform: [10, 0, 0, 10, 0, 100], width: 30, height: 10 },
            { str: 'world', transform: [10, 0, 0, 10, 0, 80], width: 30, height: 10 },
        ];
        const result = processTextContent({ items });
        expect(result.text).toBe('hello world');
    });

    it('removes hyphen break across lines', () => {
        const items = [
            { str: 'help-', transform: [10, 0, 0, 10, 0, 100], width: 30, height: 10 },
            { str: 'less', transform: [10, 0, 0, 10, 0, 80], width: 30, height: 10 },
        ];
        const result = processTextContent({ items });
        expect(result.text).toBe('helpless');
    });
});

describe('buildOffsetMap', () => {
    it('builds correct offsets for text items', () => {
        const items = [{ text: 'ab' }, { text: 'c' }, { text: 'def' }];
        const map = buildOffsetMap(items);
        expect(map.offsets).toEqual([0, 2, 3]);
        expect(map.length).toBe(6);
    });

    it('handles empty items', () => {
        const map = buildOffsetMap([]);
        expect(map.offsets).toEqual([]);
        expect(map.length).toBe(0);
    });
});

describe('findStartItem', () => {
    const items = [{ text: 'ab' }, { text: 'c' }, { text: 'def' }];
    const offsets = [0, 2, 3];

    it('finds item containing position', () => {
        const result = findStartItem(0, offsets, items);
        expect(result.index).toBe(0);
        expect(result.charStart).toBe(0);

        const result2 = findStartItem(3, offsets, items);
        expect(result2.index).toBe(2);
        expect(result2.charStart).toBe(3);
    });
});

describe('findEndItem', () => {
    const items = [{ text: 'ab' }, { text: 'c' }, { text: 'def' }];
    const offsets = [0, 2, 3];

    it('finds item containing end position', () => {
        // endPos=3 is within 'c' (offset 2, length 1)
        const result = findEndItem(3, 0, offsets, items);
        expect(result.item.text).toBe('c');
    });
});

describe('computeMatchCoords', () => {
    it('computes coordinates for a match span', () => {
        const textItems = [
            { text: 'hello', transform: [10, 0, 0, 10, 0, 100], width: 30, height: 10 },
            { text: 'world', transform: [10, 0, 0, 10, 35, 100], width: 30, height: 10 },
        ];
        const viewport = { width: 500, height: 800, offsetY: 20 };
        const offsetMap = buildOffsetMap(textItems);

        const coords = computeMatchCoords(0, 5, viewport, textItems, offsetMap);
        expect(coords).toHaveProperty('x');
        expect(coords).toHaveProperty('y');
        expect(coords).toHaveProperty('width');
        expect(coords).toHaveProperty('height');
        expect(coords.width).toBeGreaterThanOrEqual(4);
    });

    it('falls back to legacy math when no transform is present', () => {
        const textItems = [{ text: 'hello', transform: [10, 0, 0, 10, 0, 100], width: 30, height: 10 }];
        const viewport = { width: 500, height: 800, offsetY: 20 };
        const offsetMap = buildOffsetMap(textItems);

        const coords = computeMatchCoords(0, 5, viewport, textItems, offsetMap);
        expect(coords.x).toBeCloseTo(0, 1);
        expect(coords.y).toBeCloseTo(800 + 20 - (100 + 10), 1);
        expect(coords.height).toBe(10);
    });

    it('projects coords through the y-flip transform on an unrotated page', () => {
        const textItems = [
            { text: 'hello', transform: [10, 0, 0, 10, 0, 100], width: 30, height: 10 },
            { text: 'world', transform: [10, 0, 0, 10, 35, 100], width: 30, height: 10 },
        ];
        const viewport = { width: 500, height: 800, transform: [1, 0, 0, -1, 0, 800] };
        const offsetMap = buildOffsetMap(textItems);

        const coords = computeMatchCoords(0, 5, viewport, textItems, offsetMap);
        expect(coords.x).toBeCloseTo(0, 1);
        expect(coords.y).toBeCloseTo(800 - (100 + 10), 1);
        expect(coords.width).toBeCloseTo(30, 1);
        expect(coords.height).toBe(10);
    });

    it('interpolates along the advance direction for a partial char offset', () => {
        const textItems = [{ text: 'hello', transform: [10, 0, 0, 10, 0, 100], width: 30, height: 10 }];
        const viewport = { width: 500, height: 800, transform: [1, 0, 0, -1, 0, 800] };
        const offsetMap = buildOffsetMap(textItems);

        const coords = computeMatchCoords(3, 5, viewport, textItems, offsetMap);
        expect(coords.x).toBeCloseTo(18, 1);
    });

    it('projects coords for a 90-degree rotated page', () => {
        // Raw page 500x800 with rotation 90 -> viewport 800x500, transform [0,1,1,0,0,0].
        const textItems = [{ text: 'hello', transform: [10, 0, 0, 10, 0, 100], width: 30, height: 10 }];
        const viewport = { width: 800, height: 500, transform: [0, 1, 1, 0, 0, 0] };
        const offsetMap = buildOffsetMap(textItems);

        const coords = computeMatchCoords(0, 5, viewport, textItems, offsetMap);
        // raw (x, y) -> viewport (y, x). The run spans raw x[0,30] y[100,110],
        // so its box is viewport x[100,110] y[0,30]: the long axis is vertical.
        expect(coords.x).toBeCloseTo(100, 1);
        expect(coords.y).toBeCloseTo(0, 1);
        expect(coords.width).toBeCloseTo(10, 1);
        expect(coords.height).toBeCloseTo(30, 1);
    });

    it('does not collapse the box for a 180-degree rotated page', () => {
        const textItems = [{ text: 'hello', transform: [10, 0, 0, 10, 0, 100], width: 30, height: 10 }];
        const viewport = { width: 500, height: 800, transform: [-1, 0, 0, 1, 500, 0] };
        const offsetMap = buildOffsetMap(textItems);

        const coords = computeMatchCoords(0, 5, viewport, textItems, offsetMap);
        // 180 flips the advance direction, so x must be measured from the far end.
        expect(coords.width).toBeCloseTo(30, 1);
        expect(coords.height).toBeCloseTo(10, 1);
    });

    it('honors a non-zero viewBox (cropBox) origin', () => {
        // viewBox [50,0,550,800] -> transform [1,0,0,-1,-50,800]
        const textItems = [{ text: 'hello', transform: [10, 0, 0, 10, 100, 100], width: 30, height: 10 }];
        const viewport = { width: 500, height: 800, transform: [1, 0, 0, -1, -50, 800] };
        const offsetMap = buildOffsetMap(textItems);

        const coords = computeMatchCoords(0, 5, viewport, textItems, offsetMap);
        expect(coords.x).toBeCloseTo(50, 1);
        expect(coords.y).toBeCloseTo(800 - (100 + 10), 1);
    });

    it('returns one box per line fragment when the match wraps', () => {
        // "heat bonded" with the break between the two words: the second run
        // sits on the next baseline, so it cannot be unioned into the first box.
        const textItems = [
            { text: 'heat', transform: [10, 0, 0, 10, 0, 100], width: 22, height: 10 },
            { text: ' ', transform: [10, 0, 0, 10, 22, 80], width: 3, height: 10 },
            { text: 'bonded', transform: [10, 0, 0, 10, 0, 80], width: 36, height: 10 },
        ];
        const viewport = { width: 500, height: 800, transform: [1, 0, 0, -1, 0, 800] };
        const offsetMap = buildOffsetMap(textItems);

        const coords = computeMatchCoords(0, 11, viewport, textItems, offsetMap);

        expect(coords.boxes).toHaveLength(2);
        // The anchor stays on the first fragment, which is what scrolling uses.
        expect(coords.x).toBeCloseTo(0, 1);
        expect(coords.width).toBeCloseTo(22, 1);
        expect(coords.boxes[1].y).toBeCloseTo(coords.y + 20, 1);
        expect(coords.boxes[1].width).toBeCloseTo(36, 1);
    });

    it('keeps one box for a match that stays on one line', () => {
        const textItems = [
            { text: 'heat', transform: [10, 0, 0, 10, 0, 100], width: 22, height: 10 },
            { text: ' ', transform: [10, 0, 0, 10, 22, 100], width: 3, height: 10 },
            { text: 'bonded', transform: [10, 0, 0, 10, 25, 100], width: 36, height: 10 },
        ];
        const viewport = { width: 500, height: 800, transform: [1, 0, 0, -1, 0, 800] };
        const offsetMap = buildOffsetMap(textItems);

        const coords = computeMatchCoords(0, 11, viewport, textItems, offsetMap);

        expect(coords.boxes).toHaveLength(1);
        expect(coords.width).toBeCloseTo(61, 1);
        expect(coords.boxes[0]).toEqual({ x: coords.x, y: coords.y, width: coords.width, height: coords.height });
    });
});

describe('precomputeAllSearches', () => {
    beforeEach(() => {
        state.searchCache = Object.create(null);
        state.searchDeduplicated = false;
        state.textPageCache = {};
        state.totalPages = 1;
        state.docGeneration = 0;
        state.pdfDoc = null;
        state.textPageCache[1] = {
            text: 'hello world',
            viewport: { width: 600, height: 800, transform: [1, 0, 0, -1, 0, 800] },
            items: [{ text: 'hello world', transform: [10, 0, 0, 10, 0, 100], width: 60, height: 10 }],
        };
    });

    it('does not throw when the active keyword list is empty', async () => {
        setKeywords([]);
        clearKeywordRegexCache();
        await expect(precomputeAllSearches()).resolves.not.toThrow();
        expect(state.searchDeduplicated).toBe(true);
    });

    it('records matches for a populated keyword list', async () => {
        setKeywords(['world']);
        clearKeywordRegexCache();
        await precomputeAllSearches();
        expect(state.searchCache.world).toHaveLength(1);
        expect(state.searchDeduplicated).toBe(true);
    });

    it('keeps keywords that collide with Object.prototype', async () => {
        state.textPageCache[1] = {
            text: 'a __proto__ b constructor c toString d',
            viewport: { width: 600, height: 800, transform: [1, 0, 0, -1, 0, 800] },
            items: [
                {
                    text: 'a __proto__ b constructor c toString d',
                    transform: [10, 0, 0, 10, 0, 100],
                    width: 60,
                    height: 10,
                },
            ],
        };
        setKeywords(['__proto__', 'constructor', 'toString']);
        clearKeywordRegexCache();
        await precomputeAllSearches();

        // A plain {} cache would read these as inherited members (or write
        // through the prototype setter) instead of storing match lists.
        expect(Array.isArray(state.searchCache['__proto__'])).toBe(true);
        expect(state.searchCache['__proto__']).toHaveLength(1);
        expect(state.searchCache.constructor).toHaveLength(1);
        expect(state.searchCache.toString).toHaveLength(1);
        expect(Object.getPrototypeOf(state.searchCache)).toBeNull();
    });

    it('abandons precompute when the document changes mid-flight', async () => {
        setKeywords(['world']);
        clearKeywordRegexCache();

        // Force the lazy item fetch so there is an await to race against.
        state.textPageCache[1].items = null;
        state.pdfDoc = {
            getPage: async () => ({
                getTextContent: async () => {
                    // Simulate the user opening another document mid-extraction.
                    state.docGeneration++;
                    return {
                        items: [{ str: 'hello world', transform: [10, 0, 0, 10, 0, 100], width: 60, height: 10 }],
                    };
                },
            }),
        };

        await precomputeAllSearches();

        // The stale run must not mark the cache complete, otherwise the newly
        // opened document would skip its own precompute.
        expect(state.searchDeduplicated).toBe(false);
        expect(state.searchCache.world).toBeUndefined();
    });
});

// ── prefix / tail indexing ──

function cachePage(text, y = 700) {
    return {
        text,
        viewport: { width: 600, height: 800, transform: [1, 0, 0, -1, 0, 800] },
        items: [{ text, transform: [10, 0, 0, 10, 0, y], width: Math.max(text.length * 5, 4), height: 10 }],
    };
}

function resetSearchState() {
    state.searchCache = Object.create(null);
    state.searchDeduplicated = false;
    state.textPageCache = {};
    state.totalPages = 0;
    state.docGeneration = 0;
    state.pdfDoc = null;
    state.searchResults = [];
    state.activeKeyword = '';
    state.currentMatchIndex = -1;
    state.allKeywordMode = false;
    state._gsPageCacheReady = false;
    state._pdfInteractive = false;
    state.currentDocUrl = '';
    state.docDataCache = {};
}

describe('precomputePrefix', () => {
    beforeEach(() => {
        resetSearchState();
        setKeywords(['alpha']);
        clearKeywordRegexCache();
    });

    it('stops at the first page with a match and leaves the tail behind', async () => {
        state.totalPages = 5;
        for (let p = 1; p <= 5; p++) state.textPageCache[p] = cachePage(p >= 4 ? 'alpha here' : 'nothing at all');

        const { needsTail } = await precomputePrefix({ budgetMs: 1000 });

        expect(needsTail).toBe(true);
        expect(state.searchCache.alpha).toHaveLength(1);
        expect(state.searchCache.alpha[0].page).toBe(4);
        // Interactive is not indexed: the landing jump is ready, the counts are not.
        expect(state.searchDeduplicated).toBe(false);
        expect(state._gsPageCacheReady).toBe(false);
        expect(isIndexing()).toBe(true);
    });

    it('falls back to the full scan when nothing matches and the budget expires', async () => {
        state.totalPages = 4;
        for (let p = 1; p <= 4; p++) state.textPageCache[p] = cachePage('nothing at all');

        const { needsTail } = await precomputePrefix({ budgetMs: 0 });

        expect(needsTail).toBe(false);
        expect(state.searchDeduplicated).toBe(true);
        expect(state._gsPageCacheReady).toBe(true);
    });

    it('lands on the requested keyword rather than the first one in the document', async () => {
        setKeywords(['alpha', 'beta']);
        clearKeywordRegexCache();
        state.totalPages = 3;
        state.textPageCache[1] = cachePage('alpha alpha');
        state.textPageCache[2] = cachePage('nothing');
        state.textPageCache[3] = cachePage('beta here');

        // Requested keyword spelled differently from the list: it must still
        // resolve to the list's spelling.
        const { needsTail } = await precomputePrefix({ preferredKeyword: 'BETA', budgetMs: 1000 });

        expect(needsTail).toBe(false);
        expect(state.searchCache.beta).toHaveLength(1);
        expect(state.searchCache.beta[0].page).toBe(3);
        // Earlier keyword matches are still recorded — they are not skipped.
        expect(state.searchCache.alpha).toHaveLength(2);
    });

    it('does not duplicate earlier matches when the budget expires before the requested keyword', async () => {
        setKeywords(['alpha', 'beta']);
        clearKeywordRegexCache();
        state.totalPages = 4;
        state.textPageCache[1] = cachePage('alpha one');
        state.textPageCache[2] = cachePage('alpha two');
        state.textPageCache[3] = cachePage('beta three');
        state.textPageCache[4] = cachePage('beta four');

        // The prefix scans pages 1-2 for alpha, then runs out of budget before
        // beta matches on page 3. The rest of the pages are scanned next; the
        // pages already scanned must not be counted a second time.
        const { needsTail } = await precomputePrefix({ preferredKeyword: 'beta', budgetMs: 0 });

        expect(needsTail).toBe(false);
        expect(state.searchDeduplicated).toBe(true);
        expect(state.searchCache.alpha.map((r) => r.page)).toEqual([1, 2]);
        expect(state.searchCache.beta.map((r) => r.page)).toEqual([3, 4]);
    });

    it('does not duplicate matches when the requested keyword never appears', async () => {
        setKeywords(['alpha', 'beta']);
        clearKeywordRegexCache();
        state.totalPages = 3;
        for (let p = 1; p <= 3; p++) state.textPageCache[p] = cachePage('alpha here');

        const { needsTail } = await precomputePrefix({ preferredKeyword: 'beta', budgetMs: 0 });

        expect(needsTail).toBe(false);
        expect(state.searchDeduplicated).toBe(true);
        expect(state.searchCache.alpha.map((r) => r.page)).toEqual([1, 2, 3]);
        expect(state.searchCache.beta).toBeUndefined();
    });
});

describe('precomputeRemaining', () => {
    beforeEach(() => {
        resetSearchState();
        setKeywords(['alpha']);
        clearKeywordRegexCache();
    });

    it('finishes the document without duplicating a match', async () => {
        state.totalPages = 3;
        state.textPageCache[1] = cachePage('nothing');
        state.textPageCache[2] = cachePage('alpha');
        state.textPageCache[3] = cachePage('alpha two');

        await precomputePrefix({ budgetMs: 1000 });
        expect(state.searchCache.alpha).toHaveLength(1);

        await precomputeRemaining();

        expect(state.searchCache.alpha.map((r) => r.page)).toEqual([2, 3]);
        expect(state.searchDeduplicated).toBe(true);
        expect(state._gsPageCacheReady).toBe(true);
        expect(isIndexing()).toBe(false);
    });

    it('cannot be tripped by the shared regex being reset mid-run', async () => {
        state.totalPages = 4;
        state.textPageCache[1] = cachePage('alpha');
        state.textPageCache[2] = cachePage('alpha');
        state.textPageCache[3] = cachePage('alpha');
        state.textPageCache[4] = cachePage('alpha');

        await precomputePrefix({ budgetMs: 1000 });
        // Every lookup resets lastIndex on the shared instance, which is exactly
        // what a concurrent drop-scan does while the tail is running.
        getKeywordRegex(['alpha']);
        getKeywordRegex(['alpha']);

        await precomputeRemaining();

        expect(state.searchCache.alpha.map((r) => r.page)).toEqual([1, 2, 3, 4]);
    });

    it('appends to the active search without moving the current match', async () => {
        state.totalPages = 3;
        state.textPageCache[1] = cachePage('alpha');
        state.textPageCache[2] = cachePage('nothing');
        state.textPageCache[3] = cachePage('alpha again');

        await precomputePrefix({ budgetMs: 1000 });
        state.activeKeyword = 'alpha';
        state.searchResults = [...state.searchCache.alpha];
        state.currentMatchIndex = 0;
        const current = state.searchResults[0];

        await precomputeRemaining();

        expect(state.searchResults).toHaveLength(2);
        // Same object, same index: the highlight and scroll do not jump.
        expect(state.searchResults[0]).toBe(current);
        expect(state.currentMatchIndex).toBe(0);
    });

    it('abandons the tail when the document changes', async () => {
        state.totalPages = 3;
        state.textPageCache[1] = cachePage('alpha');
        state.textPageCache[2] = cachePage('alpha');
        state.textPageCache[3] = cachePage('alpha');

        await precomputePrefix({ budgetMs: 1000 });
        state.docGeneration++;

        await precomputeRemaining();

        expect(state.searchDeduplicated).toBe(false);
        expect(state.searchCache.alpha).toHaveLength(1);
    });

    it('finishes indexing a second document opened while the first tail is running', async () => {
        // Document A: prefix lands on page 1, then its tail suspends on page 2
        // waiting for a slow page fetch.
        state.totalPages = 3;
        state.textPageCache[1] = cachePage('alpha');
        state.textPageCache[2] = cachePage('alpha');
        state.textPageCache[2].items = null;
        state.textPageCache[3] = cachePage('alpha');
        let releaseA = null;
        state.pdfDoc = {
            getPage: () =>
                new Promise((resolve) => {
                    releaseA = () =>
                        resolve({
                            getTextContent: async () => ({
                                items: [
                                    {
                                        str: 'alpha',
                                        transform: [10, 0, 0, 10, 0, 100],
                                        width: 30,
                                        height: 10,
                                    },
                                ],
                            }),
                        });
                }),
        };

        const first = await precomputePrefix({ budgetMs: 1000 });
        expect(first.needsTail).toBe(true);
        const aTail = precomputeRemaining();
        // Let A's tail reach the slow fetch and park there.
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(releaseA).not.toBeNull();

        // Document B opens: new generation, fresh caches.
        state.docGeneration++;
        state.searchCache = Object.create(null);
        state.searchDeduplicated = false;
        state._gsPageCacheReady = false;
        state.searchResults = [];
        state.currentMatchIndex = -1;
        state.activeKeyword = '';
        state.totalPages = 2;
        state.textPageCache = { 1: cachePage('alpha b'), 2: cachePage('alpha c') };
        state.pdfDoc = null;

        const second = await precomputePrefix({ budgetMs: 1000 });
        expect(second.needsTail).toBe(true);
        // A is still parked in its fetch, but it must not block B's tail.
        await precomputeRemaining();

        expect(state.searchDeduplicated).toBe(true);
        expect(state._gsPageCacheReady).toBe(true);
        expect(isIndexing()).toBe(false);
        expect(state.searchCache.alpha.map((r) => r.page)).toEqual([1, 2]);

        // The stale tail unwinds without touching document B's state.
        releaseA();
        await aTail;
        expect(state.searchDeduplicated).toBe(true);
        expect(state._gsPageCacheReady).toBe(true);
        expect(isIndexing()).toBe(false);
        expect(state.searchCache.alpha.map((r) => r.page)).toEqual([1, 2]);
    });

    it('publishes completed counts for the open document', async () => {
        state.currentDocUrl = 'blob:doc';
        state.docDataCache['blob:doc'] = {
            name: 'a.pdf',
            counts: { alpha: 1 },
            folder: '',
            fullPath: 'a.pdf',
            url: 'blob:doc',
            type: 'pdf',
        };
        state.totalPages = 2;
        state.textPageCache[1] = cachePage('alpha');
        state.textPageCache[2] = cachePage('alpha');

        await precomputePrefix({ budgetMs: 1000 });
        await precomputeRemaining();

        expect(state.docDataCache['blob:doc'].counts.alpha).toBe(2);
    });
});

describe('cancelIndexing', () => {
    beforeEach(() => {
        resetSearchState();
        setKeywords(['alpha']);
        clearKeywordRegexCache();
    });

    it('stops a running tail from appending or finishing the index', async () => {
        state.totalPages = 3;
        state.textPageCache[1] = cachePage('alpha');
        state.textPageCache[2] = cachePage('alpha two');
        state.textPageCache[2].items = null;
        state.textPageCache[3] = cachePage('alpha three');
        let release = null;
        state.pdfDoc = {
            getPage: () =>
                new Promise((resolve) => {
                    release = () =>
                        resolve({
                            getTextContent: async () => ({
                                items: [
                                    {
                                        str: 'alpha two',
                                        transform: [10, 0, 0, 10, 0, 100],
                                        width: 50,
                                        height: 10,
                                    },
                                ],
                            }),
                        });
                }),
        };

        await precomputePrefix({ budgetMs: 1000 });
        state.activeKeyword = 'alpha';
        state.searchResults = [...state.searchCache.alpha];
        const tail = precomputeRemaining();
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(release).not.toBeNull();

        // The keyword list changed while the tail waited on page 2.
        cancelIndexing();
        state.searchCache = Object.create(null);
        state.searchDeduplicated = false;
        state.activeKeyword = '';
        state.searchResults = [];
        expect(isIndexing()).toBe(false);

        release();
        await tail;

        // The cancelled tail must not repopulate the cleared cache, publish a
        // finished index, or leave the document marked as indexing.
        expect(Object.keys(state.searchCache)).toEqual([]);
        expect(state.searchResults).toEqual([]);
        expect(state.searchDeduplicated).toBe(false);
        expect(state._gsPageCacheReady).toBe(false);
        expect(isIndexing()).toBe(false);

        // A fresh index for the new keyword list can still start and finish.
        setKeywords(['beta']);
        clearKeywordRegexCache();
        state.totalPages = 2;
        state.textPageCache = { 1: cachePage('beta one'), 2: cachePage('beta two') };
        state.pdfDoc = null;
        await precomputePrefix({ budgetMs: 1000 });
        await precomputeRemaining();
        expect(state.searchDeduplicated).toBe(true);
        expect(state.searchCache.beta.map((r) => r.page)).toEqual([1, 2]);
    });

    it('drops a pending cursor so the tail does not run', async () => {
        state.totalPages = 3;
        state.textPageCache[1] = cachePage('alpha');
        state.textPageCache[2] = cachePage('alpha');
        state.textPageCache[3] = cachePage('alpha');

        const { needsTail } = await precomputePrefix({ budgetMs: 1000 });
        expect(needsTail).toBe(true);
        expect(isIndexing()).toBe(true);

        cancelIndexing();
        expect(isIndexing()).toBe(false);

        await precomputeRemaining();
        expect(state.searchCache.alpha.map((r) => r.page)).toEqual([1]);
        expect(state.searchDeduplicated).toBe(false);
    });
});
