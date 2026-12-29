import JSZip from 'jszip';
import * as mammoth from 'mammoth';
import * as pdfjsLib from 'pdfjs-dist';

const scriptUrl = document.currentScript && document.currentScript.src;
const basePath = scriptUrl ? scriptUrl.substring(0, scriptUrl.lastIndexOf('/') + 1) : './';
pdfjsLib.GlobalWorkerOptions.workerSrc = basePath + 'pdf.worker.min.mjs';
// Canvas drawing runs in a second, *sibling* worker in pdf.js 6 — not a nested
// one, so it is not limited to browsers that support nested workers. pdf.js
// falls back to the main thread by itself when the platform or the document
// cannot use it, so there is nothing to detect here.
pdfjsLib.GlobalWorkerOptions.rendererSrc = basePath + 'pdf.renderer.min.mjs';

setPdfjsLib(pdfjsLib);
setJSZip(JSZip);
setMammoth(mammoth);
setBasePath(basePath);

import { state, createSearchCache } from './state';
import * as dom from './dom';
import { register, fn, setPdfjsLib, setJSZip, setMammoth, setBasePath } from './cross';

import * as pdfRenderer from './pdf-renderer';
import * as pdfSearch from './pdf-search';
import * as pdfHighlights from './pdf-highlights';
import * as docxEngine from './docx-engine';
import * as pdfLoader from './pdf-loader';
import * as fileHandler from './file-handler';
import * as rendering from './rendering';
import * as ui from './ui';
import * as keywords from './keywords';
import * as ocr from './ocr';
import * as measure from './measure';
import { dumpPerf, dumpLongTasks, perfEnabled } from './perf';
import { CustomDropdown } from './dropdown';

register('setupVirtualPages', pdfRenderer.setupVirtualPages);
register('teardownPdf', pdfRenderer.teardownPdf);
register('isPageRendered', pdfRenderer.isPageRendered);
register('renderPageNow', pdfRenderer.renderPageNow);
register('tryApplyCachedRaster', pdfRenderer.tryApplyCachedRaster);
register('setZoom', pdfRenderer.setZoom);
register('startPrerender', pdfRenderer.startPrerender);
register('rebuildTextLayers', pdfRenderer.rebuildTextLayers);
register('setRenderQuality', pdfRenderer.setRenderQuality);

register('precomputeAllSearches', pdfSearch.precomputeAllSearches);
register('performSearch', pdfSearch.performSearch);
register('cycleSearch', pdfSearch.cycleSearch);
register('cycleAllKeywords', pdfSearch.cycleAllKeywords);
register('clearHighlights', pdfHighlights.clearHighlights);
register('renderAllHighlights', pdfHighlights.renderAllHighlights);
register('renderHighlightsForPage', pdfHighlights.renderHighlightsForPage);
register('updateCurrentMatch', pdfHighlights.updateCurrentMatch);
register('repositionHighlights', pdfHighlights.repositionHighlights);

register('loadDocxDoc', docxEngine.loadDocxDoc);
register('performDocSearch', docxEngine.performDocSearch);
register('cycleDocSearch', docxEngine.cycleDocSearch);
register('cycleAllDocKeywords', docxEngine.cycleAllDocKeywords);
register('renderDocHighlights', docxEngine.renderDocHighlights);
register('goToDocMatch', docxEngine.goToDocMatch);
register('clearDocQueryCache', docxEngine.clearDocQueryCache);

register('loadDocument', pdfLoader.loadDocument);

register('handleDrop', fileHandler.handleDrop);
register('extractPdfText', fileHandler.extractPdfText);
register('extractDocText', fileHandler.extractDocText);
register('rescanAllDocuments', fileHandler.rescanAllDocuments);

register('renderPlaceholderCard', rendering.renderPlaceholderCard);
register('renderCard', rendering.renderCard);
register('renderNoMatchCard', rendering.renderNoMatchCard);
register('renderResultsArea', rendering.renderResultsArea);
register('beginResultsBatch', rendering.beginResultsBatch);
register('endResultsBatch', rendering.endResultsBatch);
register('updateStats', rendering.updateStats);
register('updateSidebarBadge', rendering.updateSidebarBadge);
register('updateKeywordGrid', rendering.updateKeywordGrid);
register('updateProgressMainThread', rendering.updateProgressMainThread);
register('finishResultsIfComplete', rendering.finishResultsIfComplete);

register('clearSearch', ui.clearSearch);
register('showSearchOverlay', ui.showSearchOverlay);
register('closeSearchOverlay', ui.closeSearchOverlay);
register('closeMobileSidebar', ui.closeMobileSidebar);
register('toggleTheme', ui.toggleTheme);
register('zoomIn', ui.zoomIn);
register('zoomOut', ui.zoomOut);
register('updateZoomDisplay', ui.updateZoomDisplay);
register('updatePageInfo', ui.updatePageInfo);
register('findNext', ui.findNext);
register('findPrev', ui.findPrev);
register('goToMatch', ui.goToMatch);
register('toggleSettings', ui.toggleSettings);
register('clearAllResults', ui.clearAllResults);
register('performGlobalSearch', ui.performGlobalSearch);
register('activateGlobalSearch', ui.activateGlobalSearch);
register('cycleGlobalSearch', ui.cycleGlobalSearch);
register('cycleGlobalSearchPrev', ui.cycleGlobalSearchPrev);

register('populateKeywordSelect', keywords.populateKeywordSelect);

register('toggleOcrGlobal', ocr.toggleOcrGlobal);
register('toggleOcrForFile', ocr.toggleOcrForFile);
register('isOcrEnabled', ocr.isOcrEnabled);
register('getOcrState', ocr.getOcrState);
register('getOcrMatchesForKeyword', ocr.getOcrMatchesForKeyword);
register('resetOcrState', ocr.resetOcrState);

register('setScale', measure.setScale);
register('getActiveTool', measure.getActiveTool);
register('activateTool', measure.activateTool);
register('deactivateTool', measure.deactivateTool);
register('clearMeasurements', measure.clearMeasurementsForCurrentDoc);
register('refreshAllMeasurements', measure.refreshAllMeasurements);
register('renderAllMeasurements', measure.renderAllMeasurements);
register('cancelCalibration', measure.cancelCalibration);
register('startCalibration', measure.startCalibration);
register('getIsCalibrating', measure.getIsCalibrating);

register('_performSearch', () => {
    if (state.activeKeyword) {
        if (state.currentDocType === 'pdf') fn.performSearch(state.activeKeyword);
        else fn.performDocSearch(state.activeKeyword);
    }
});

rendering.setCallbacks({
    loadDocument: pdfLoader.loadDocument,
    cycleSearch: pdfSearch.cycleSearch,
    cycleDocSearch: docxEngine.cycleDocSearch,
    cycleAllKeywords: pdfSearch.cycleAllKeywords,
    cycleAllDocKeywords: docxEngine.cycleAllDocKeywords,
    closeMobileSidebar: ui.closeMobileSidebar,
});

state.on('results-changed', fn.renderResultsArea);
state.on('stats-changed', fn.updateStats);
state.on('badge-changed', fn.updateSidebarBadge);
state.on('keywords-changed', fn.populateKeywordSelect);

// Only when instrumented: `?perf=1` (or localStorage) enables the marks.
if (perfEnabled()) {
    window.__kwpdfPerf = dumpPerf;
    window.__kwpdfPerfLongTasks = dumpLongTasks;
}

// A newly built service worker takes over mid-load (skipWaiting/clients.claim).
// Without a reload the document can keep the previous build's markup while its
// CSS/JS are already fresh — the toolbar looked wrong until a manual refresh.
// Reload once when a *replacement* worker takes over. The first-ever claim has
// no old controller to replace, so it is skipped.
if ('serviceWorker' in navigator) {
    let skipFirstClaim = !navigator.serviceWorker.controller;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (skipFirstClaim) {
            skipFirstClaim = false;
            return;
        }
        // A reload discards the loaded library: scans, OCR runs and open callout
        // edits live only in memory. Leave the update for the next visit and
        // tell the user instead of reloading under them.
        if (fileHandler.isScanRunning() || ocr.isOcrRunning() || measure.isEditingCallout()) {
            if (dom.statusBar) dom.statusBar.textContent = 'A new version is ready — reload when you finish to update.';
            return;
        }
        window.location.reload();
    });
}

ocr.initOcr();

keywords.initKeywordBridge();

document.addEventListener('DOMContentLoaded', async () => {
    dom.init();

    new CustomDropdown(dom.keywordListSelect);
    new CustomDropdown(dom.keywordSelect);
    new CustomDropdown(dom.kwListSelector);

    keywords.setupKeywordManager();
    fileHandler.initFileHandler();
    dom.keywordListSelect.addEventListener('change', () => {
        const listName = dom.keywordListSelect.value;
        if (keywords.switchKeywordList(listName)) {
            // The open document's index belongs to the old list: stop it before
            // clearing its cache so it cannot publish stale or partial counts.
            pdfSearch.cancelIndexing();
            state.searchCache = createSearchCache();
            state.searchDeduplicated = false;
            ui.clearSearch();
            if (state.objectUrls.length > 0) fileHandler.rescanAllDocuments();
        }
    });
    await keywords.loadKeywords();
    // A keyword list that failed to load used to be a console line and an empty
    // list: every document then reported "no matches". Say so on screen.
    keywords.showKeywordLoadError();
    keywords.populateListSelector();
    keywords.syncKeywordsToWindow();
    ui.setupEventListeners();
});
