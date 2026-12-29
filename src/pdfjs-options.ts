import { basePath } from './cross';

export interface PdfDocumentOptions {
    cMapUrl: string;
    cMapPacked: boolean;
    standardFontDataUrl: string;
    wasmUrl: string;
    iccUrl: string;
    [key: string]: unknown;
}

/**
 * Shared pdf.js 6 `getDocument` options. Every call site (viewer, batch
 * extraction, OCR) must use this helper.
 *
 * `cmaps/` and `standard_fonts/` keep CJK text and non-embedded standard fonts
 * working. Since pdf.js 5, `wasm/` and `iccs/` are where the JPX, JBIG2, ICC
 * and CMYK decoders load from. Without them those images fail to decode or
 * render blank.
 */
export function getDocumentOptions(extra: Record<string, unknown> = {}): PdfDocumentOptions {
    return {
        cMapUrl: basePath + 'cmaps/',
        cMapPacked: true,
        standardFontDataUrl: basePath + 'standard_fonts/',
        wasmUrl: basePath + 'wasm/',
        iccUrl: basePath + 'iccs/',
        ...extra,
    };
}

/** pdf.js rejects an encrypted file with this error when no password is given. */
export function isPasswordException(err: any): boolean {
    return err?.name === 'PasswordException';
}
