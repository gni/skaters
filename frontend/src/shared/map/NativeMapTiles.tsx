import L from 'leaflet';
import { useLayoutEffect } from 'react';
import { useMap } from 'react-leaflet';
import { platformMapServices } from '@/shared/platform';

const MAX_ACTIVE = 8;
const MAX_QUEUED = 256;
const queue: Array<() => void> = [];
let activeRequests = 0;

function drainQueue(): void {
  while (activeRequests < MAX_ACTIVE && queue.length > 0) {
    queue.shift()?.();
  }
}

function scheduleTile(request: () => Promise<string>, signal: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) { reject(signal.reason); return; }
    if (queue.length >= MAX_QUEUED) { reject(new Error('Map tile queue is full')); return; }
    const cancel = () => {
      const index = queue.indexOf(run);
      if (index >= 0) queue.splice(index, 1);
      reject(signal.reason);
    };
    const run = () => {
      signal.removeEventListener('abort', cancel);
      activeRequests++;
      void Promise.resolve().then(() => {
        signal.throwIfAborted();
        return request();
      }).then(resolve, reject).finally(() => {
        activeRequests--;
        drainQueue();
      });
    };
    queue.push(run);
    signal.addEventListener('abort', cancel, { once: true });
    drainQueue();
  });
}

export type NativeTileLoader = (z: number, x: number, y: number, signal: AbortSignal) => Promise<string>;

interface NativeMapTilesProps {
  loadTile?: NativeTileLoader;
  bounds?: L.LatLngBounds;
  minZoom?: number;
  maxNativeZoom?: number;
  noWrap?: boolean;
  onTileUnavailable?: () => void;
}

const loadOnlineTile: NativeTileLoader = async (z, x, y, signal) => {
  const load = platformMapServices.loadTile;
  if (!load) throw new Error('Native map service unavailable');
  return load(z, x, y, signal);
};

export default function NativeMapTiles({
  loadTile = loadOnlineTile,
  bounds,
  minZoom = 0,
  maxNativeZoom = 19,
  noWrap = false,
  onTileUnavailable,
}: NativeMapTilesProps = {}) {
  const map = useMap();

  useLayoutEffect(() => {
    const pending = new Map<HTMLElement, AbortController>();

    function cancelTile(tile: HTMLElement): void {
      pending.get(tile)?.abort();
      pending.delete(tile);
      if (tile instanceof HTMLImageElement) {
        tile.onload = null;
        tile.onerror = null;
      }
    }

    class NativeGridLayer extends L.GridLayer {
      createTile(coords: L.Coords, done: L.DoneCallback): HTMLElement {
        const tile = document.createElement('img');
        tile.alt = '';
        tile.setAttribute('role', 'presentation');
        tile.draggable = false;
        const controller = new AbortController();
        pending.set(tile, controller);
        const finish = (error?: Error) => {
          if (controller.signal.aborted || !pending.delete(tile)) return;
          tile.onload = null;
          tile.onerror = null;
          if (error) onTileUnavailable?.();
          done(error, tile);
        };
        tile.onload = () => finish();
        tile.onerror = () => finish(new Error('Map tile decoding failed'));
        void scheduleTile(() => loadTile(coords.z, coords.x, coords.y, controller.signal), controller.signal).then(source => {
          if (!controller.signal.aborted) tile.src = source;
        }, () => finish(new Error('Map tile unavailable')));
        return tile;
      }
    }

    const layer = new NativeGridLayer({
      className: 'dreamer-map-tiles',
      tileSize: 256,
      minZoom,
      maxNativeZoom,
      noWrap,
      ...(bounds ? { bounds } : {}),
      keepBuffer: 3,
      updateWhenZooming: false,
    });
    layer.on('tileunload', event => cancelTile((event as L.TileEvent).tile));
    layer.addTo(map);
    return () => {
      for (const tile of pending.keys()) cancelTile(tile);
      layer.remove();
      layer.off();
    };
  }, [map, loadTile, bounds, minZoom, maxNativeZoom, noWrap, onTileUnavailable]);

  return null;
}
