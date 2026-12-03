import { useEffect, useMemo, useRef } from 'react';
import { Marker, useMap } from 'react-leaflet';
import L from 'leaflet';
import { useLocale } from '@/shared/i18n/locale';
import type { RegionalParkCluster } from '../api';
import './regionalParkMarkers.css';

function RegionalMarker({ cluster }: { cluster: RegionalParkCluster }) {
  const map = useMap();
  const { language, text } = useLocale();
  const count = cluster.count.toLocaleString(language);
  const label = text.homeRegionalCluster.replace('{count}', count);
  const icon = useMemo(() => {
    const content = document.createElement('span');
    content.textContent = cluster.count > 999 ? '999+' : count;
    content.setAttribute('aria-hidden', 'true');
    return L.divIcon({ className: 'ds-regional-park-marker', html: content, iconSize: [44, 44], iconAnchor: [22, 22] });
  }, [cluster.count, count]);
  const marker = useRef<L.Marker>(null);
  useEffect(() => {
    const element = marker.current?.getElement();
    if (!element) return;
    element.setAttribute('role', 'button');
    element.setAttribute('aria-label', label);
    const activate = (event: KeyboardEvent) => {
      if (event.key !== ' ') return;
      event.preventDefault();
      event.stopPropagation();
      marker.current?.fire('click');
    };
    element.addEventListener('keydown', activate);
    return () => element.removeEventListener('keydown', activate);
  }, [label, icon]);
  const longitude = cluster.longitude + 360 * Math.round((map.getCenter().lng - cluster.longitude) / 360);
  return <Marker ref={marker} position={[cluster.latitude, longitude]} icon={icon} title={label} alt={label} keyboard bubblingMouseEvents={false} eventHandlers={{ click: () => map.setView([cluster.latitude, longitude], Math.min(map.getMaxZoom(), Math.max(9, map.getZoom() + 2))) }} />;
}

export default function RegionalParkMarkers({ clusters }: { clusters: readonly RegionalParkCluster[] }) {
  return <>{clusters.map(cluster => <RegionalMarker key={cluster.id} cluster={cluster} />)}</>;
}
