import L from 'leaflet';
import { useEffect } from 'react';
import { useMap } from 'react-leaflet';
import { getConnectivityHint, platformLifecycle, subscribeToForegroundRecovery } from '@/shared/platform';

/** Synchronize Leaflet with container changes, including native keyboard and split-view resizing. */
export default function MapContainerResize() {
  const map = useMap();

  useEffect(() => {
    const container = map.getContainer();
    let frame: number | null = null;
    let previousWidth = 0;
    let previousHeight = 0;
    const resize = (force = false) => {
      if (frame !== null) cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        frame = null;
        const width = container.clientWidth;
        const height = container.clientHeight;
        if (width === 0 || height === 0) {
          previousWidth = 0;
          previousHeight = 0;
          return;
        }
        if (!force && width === previousWidth && height === previousHeight) return;
        previousWidth = width;
        previousHeight = height;
        map.invalidateSize({ pan: !force, animate: false, debounceMoveend: true });
      });
    };
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => resize());
    observer?.observe(container);
    const failedLayers = new Set<L.GridLayer>();
    const onTileError = (event: L.LeafletEvent) => {
      if (event.target instanceof L.GridLayer) failedLayers.add(event.target);
    };
    const attach = (layer: L.Layer) => {
      if (layer instanceof L.GridLayer) layer.on('tileerror', onTileError);
    };
    const detach = (layer: L.Layer) => {
      if (!(layer instanceof L.GridLayer)) return;
      layer.off('tileerror', onTileError);
      failedLayers.delete(layer);
    };
    const onLayerAdd = (event: L.LayerEvent) => attach(event.layer);
    const onLayerRemove = (event: L.LayerEvent) => detach(event.layer);
    map.eachLayer(attach);
    map.on('layeradd', onLayerAdd);
    map.on('layerremove', onLayerRemove);
    let recoveryTimer: number | undefined;
    let lastRedraw = -Infinity;
    const releaseRecovery = subscribeToForegroundRecovery(() => {
      resize(true);
      window.clearTimeout(recoveryTimer);
      recoveryTimer = window.setTimeout(() => {
        if (platformLifecycle.isHidden() || getConnectivityHint() === 'offline' || !container.clientWidth || !container.clientHeight) return;
        if (performance.now() - lastRedraw < 5000) return;
        map.eachLayer(layer => {
          if (!(layer instanceof L.GridLayer) || (!failedLayers.has(layer) && !layer.isLoading())) return;
          failedLayers.delete(layer);
          lastRedraw = performance.now();
          layer.redraw();
        });
      }, 2000);
    });
    resize();
    return () => {
      observer?.disconnect();
      releaseRecovery();
      window.clearTimeout(recoveryTimer);
      map.off('layeradd', onLayerAdd);
      map.off('layerremove', onLayerRemove);
      map.eachLayer(detach);
      failedLayers.clear();
      if (frame !== null) cancelAnimationFrame(frame);
    };
  }, [map]);

  return null;
}
