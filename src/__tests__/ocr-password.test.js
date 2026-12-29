// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as dom from '../dom';
import { setBasePath, setPdfjsLib } from '../cross';
import { state, createSearchCache, createKeywordCounts } from '../state';
import { toggleOcrForFile, getOcrState, resetOcrState } from '../ocr';

class FakeWorker {
    constructor() {
        this.onmessage = null;
        this.onerror = null;
    }
    postMessage() {}
    terminate() {}
}

function wait(ms = 0) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(check, attempts = 40) {
    for (let i = 0; i < attempts; i++) {
        if (check()) return;
        await wait(0);
    }
}

describe('OCR on an encrypted PDF', () => {
    let saved;

    beforeEach(() => {
        saved = {
            text: state.docTextCache,
            data: state.docDataCache,
            searchCache: state.searchCache,
            currentDocUrl: state.currentDocUrl,
            pdfDoc: state.pdfDoc,
        };
        document.body.innerHTML = '<div id="statusBar"></div><div id="progressBarFill"></div>';
        dom.init();
        setBasePath('https://app.test/');
        vi.stubGlobal('Worker', FakeWorker);
        vi.stubGlobal('WORKER_BASE', 'https://app.test/');
        vi.stubGlobal('__BUNDLE_HASH__', 'test');
        vi.stubGlobal('fetch', async () => ({ arrayBuffer: async () => new ArrayBuffer(16) }));
    });

    afterEach(() => {
        resetOcrState();
        vi.unstubAllGlobals();
        setPdfjsLib(null);
        setBasePath('./');
        state.docTextCache = saved.text;
        state.docDataCache = saved.data;
        state.searchCache = saved.searchCache;
        state.currentDocUrl = saved.currentDocUrl;
        state.pdfDoc = saved.pdfDoc;
        document.body.innerHTML = '';
    });

    it('lets pdf.js reject at once, reports it, and passes the decoder paths', async () => {
        let seenOptions = null;
        setPdfjsLib({
            getDocument(options) {
                seenOptions = options;
                if (typeof options.onPassword === 'function') {
                    // pdf.js 6 resolves this promise only when the handler calls
                    // updatePassword / updatePassword(error). The old handler was
                    // `() => null`, so the load waited forever (the OCR hang).
                    return { promise: new Promise(() => {}) };
                }
                const err = new Error('No password given');
                err.name = 'PasswordException';
                return { promise: Promise.reject(err) };
            },
        });

        const url = 'blob:locked';
        state.currentDocUrl = '';
        state.pdfDoc = null;
        state.searchCache = createSearchCache();
        state.docDataCache = { [url]: { name: 'locked.pdf', counts: createKeywordCounts() } };
        state.docTextCache = { [url]: { fileName: 'locked.pdf', totalPages: 2 } };

        expect(toggleOcrForFile(url)).toBe(true);
        await waitFor(() => getOcrState(url)?.status === 'error');

        const ocrState = getOcrState(url);
        expect(ocrState.status).toBe('error');
        expect(dom.statusBar.textContent).toContain('password-protected');
        expect(dom.statusBar.textContent).toContain('locked.pdf');

        // The OCR load gets the same decoder paths as the viewer, so scanned
        // JPX/JBIG2/CMYK pages can render, and no password callback.
        expect(seenOptions).not.toBeNull();
        expect(seenOptions.onPassword).toBeUndefined();
        expect(seenOptions.wasmUrl).toBe('https://app.test/wasm/');
        expect(seenOptions.iccUrl).toBe('https://app.test/iccs/');
        expect(seenOptions.cMapUrl).toBe('https://app.test/cmaps/');
        expect(seenOptions.standardFontDataUrl).toBe('https://app.test/standard_fonts/');
    });
});
