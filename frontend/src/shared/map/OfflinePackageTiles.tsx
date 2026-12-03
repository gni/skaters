import L from 'leaflet';
import { useCallback, useMemo } from 'react';
import type { OfflineMapBridge } from '@/shared/platform/native/offlineMapBridge';
import type { OfflineMapPackage } from '@/shared/platform/native/offlineMaps';
import NativeMapTiles, { type NativeTileLoader } from './NativeMapTiles';

interface OfflinePackageTilesProps {
  bridge: OfflineMapBridge;
  entry: OfflineMapPackage;
  onTileUnavailable?: () => void;
}

/** An installed basemap never requests online tiles, even when a local tile is missing. */
export default function OfflinePackageTiles({ bridge, entry, onTileUnavailable }: OfflinePackageTilesProps) {
  const [west, south, east, north] = entry.bounds;
  const bounds = useMemo(() => L.latLngBounds([south, west], [north, east]), [west, south, east, north]);

  const loadTile = useCallback<NativeTileLoader>(async (z, x, y, signal) => {
    signal.throwIfAborted();
    const encoded = await bridge.tile(entry, z, x, y, signal);
    signal.throwIfAborted();
    if (encoded === null) throw new Error('Tile not included in installed region');
    return `data:image/png;base64,${encoded}`;
  }, [bridge, entry]);

  return <NativeMapTiles
    loadTile={loadTile}
    bounds={bounds}
    minZoom={entry.minZoom}
    maxNativeZoom={entry.maxZoom}
    noWrap
    onTileUnavailable={onTileUnavailable}
  />;
}
