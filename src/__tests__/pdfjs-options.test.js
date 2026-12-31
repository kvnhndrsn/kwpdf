import { describe, it, expect, afterEach } from 'vitest';
import fs from 'fs';
import { getDocumentOptions, isPasswordException } from '../pdfjs-options';
import { setBasePath } from '../cross';

const HERE = new URL('.', import.meta.url);

function read(rel) {
    return fs.readFileSync(new URL('../' + rel, HERE), 'utf8');
}

afterEach(() => {
    setBasePath('./');
});

describe('getDocumentOptions', () => {
    it('supplies every pdf.js 6 decoder path from the app base path', () => {
        setBasePath('https://example.test/app/');

        expect(getDocumentOptions()).toEqual({
            cMapUrl: 'https://example.test/app/cmaps/',
            cMapPacked: true,
            standardFontDataUrl: 'https://example.test/app/standard_fonts/',
            wasmUrl: 'https://example.test/app/wasm/',
            iccUrl: 'https://example.test/app/iccs/',
        });
    });

    it('keeps caller options and lets them override defaults', () => {
        setBasePath('https://example.test/app/');

        const options = getDocumentOptions({ data: new Uint8Array(1), url: 'blob:x' });

        expect(options.url).toBe('blob:x');
        expect(options.data).toBeInstanceOf(Uint8Array);
        expect(options.wasmUrl).toBe('https://example.test/app/wasm/');
    });
});

describe('isPasswordException', () => {
    it('matches only pdf.js PasswordException errors', () => {
        expect(isPasswordException({ name: 'PasswordException' })).toBe(true);
        expect(isPasswordException(new Error('nope'))).toBe(false);
        expect(isPasswordException(null)).toBe(false);
    });
});

// Every getDocument call must go through the shared helper (so wasm/icc
// decoders work in the viewer, batch extraction and OCR alike), and OCR/batch
// must not install an onPassword callback that never calls updatePassword —
// pdf.js 6 waits for that call forever and the OCR badge never clears.
describe('pdf.js getDocument configuration', () => {
    for (const file of ['pdf-loader.ts', 'file-handler.ts', 'ocr.ts']) {
        it(`${file} loads through getDocumentOptions and has no obsolete options`, () => {
            const source = read(file);
            const calls = source.match(/\bgetDocument\(/g) || [];
            const configured = source.match(/\bgetDocument\(\s*getDocumentOptions\(/g) || [];

            expect(calls.length).toBeGreaterThan(0);
            expect(configured.length).toBe(calls.length);
            expect(source).not.toMatch(/isEvalSupported\s*:/);
        });
    }

    it('does not install an onPassword callback on the OCR or batch loads', () => {
        expect(read('ocr.ts')).not.toMatch(/\bonPassword\s*[:=]/);
        expect(read('file-handler.ts')).not.toMatch(/\bonPassword\s*[:=]/);
    });
});
