import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
    readRaster,
    writeRaster,
    clearRasterCache,
    entriesToPrune,
    RASTER_CACHE_VERSION,
    RASTER_CACHE_DB,
} from '../raster-store';

function entry(key, size, savedAt) {
    return {
        key,
        v: RASTER_CACHE_VERSION,
        page: 1,
        scale: 1,
        dpr: 1,
        quality: 'medium',
        blob: new Blob([new Uint8Array(size)]),
        savedAt,
        _size: size,
    };
}

function rawGet(key) {
    return new Promise((resolve) => {
        const request = indexedDB.open(RASTER_CACHE_DB);
        request.onsuccess = () => {
            const db = request.result;
            const get = db.transaction('rasters', 'readonly').objectStore('rasters').get(key);
            get.onsuccess = () => {
                db.close();
                resolve(get.result);
            };
            get.onerror = () => {
                db.close();
                resolve(null);
            };
        };
        request.onerror = () => resolve(null);
    });
}

describe('raster cache least-recently-used eviction', () => {
    beforeEach(async () => {
        await clearRasterCache();
    });

    afterEach(async () => {
        await clearRasterCache();
    });

    it('refreshes savedAt on a read so touched bitmaps are not evicted first', async () => {
        await writeRaster(entry('older', 10, 1));
        await writeRaster(entry('newer', 10, 2));

        const hit = await readRaster('older');
        expect(hit).not.toBeNull();
        expect(hit.savedAt).toBeGreaterThan(2);

        // The DB copy is touched too, so a later prune sorts by real use time.
        const stored = await rawGet('older');
        expect(stored.savedAt).toBeGreaterThan(2);

        const pruned = entriesToPrune([stored, entry('newer', 10, 2)], 1, 1000);
        expect(pruned).toEqual(['newer']);
    });

    it('still returns the entry when it was never read before', async () => {
        await writeRaster(entry('fresh', 10, 5));
        const hit = await readRaster('fresh');
        expect(hit).not.toBeNull();
        expect(hit.key).toBe('fresh');
    });
});
