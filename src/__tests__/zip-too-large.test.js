// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as dom from '../dom';
import { state } from '../state';
import { handleDrop } from '../file-handler';

describe('dropping an oversized ZIP', () => {
    let savedMax;
    let savedBase;

    beforeEach(() => {
        savedMax = state.MAX_ZIP_FILE_SIZE;
        savedBase = state.basePath;
        document.body.innerHTML =
            '<div id="statusBar"></div><div id="progressBarFill"></div><div id="results"></div>';
        dom.init();
    });

    afterEach(() => {
        state.MAX_ZIP_FILE_SIZE = savedMax;
        state.basePath = savedBase;
        document.body.innerHTML = '';
    });

    it('keeps the "too large" reason instead of overwriting it with "No supported files found"', async () => {
        state.MAX_ZIP_FILE_SIZE = 900 * 1024 * 1024;
        const fakeZip = { name: 'huge.zip', size: 1000 * 1024 * 1024 };
        const entry = {
            isFile: true,
            isDirectory: false,
            name: 'huge.zip',
            file(resolve) {
                resolve(fakeZip);
            },
        };
        const event = { dataTransfer: { items: [{ webkitGetAsEntry: () => entry }] } };

        await handleDrop(event);

        expect(dom.statusBar.textContent).toContain('ZIP too large');
        expect(dom.statusBar.textContent).toContain('1000.0 MB');
        expect(dom.statusBar.textContent).toContain('900 MB limit');
        expect(dom.statusBar.textContent).not.toContain('No supported files found');
    });
});
