import { useMemo } from 'react';
import { Marker, Polyline } from 'react-leaflet';
import { mapMarkerIcon } from '@/shared/ui/mapMarkerIcon';
import type { SessionStop } from './SessionPlanner';
import type { LatLngTuple } from 'leaflet';

const stopIcons = Array.from({ length: 6 }, (_, index) => {
  const marker = document.createElement('span');
  marker.className = 'ds-session-stop-marker';
  marker.textContent = String(index + 1);
  marker.setAttribute('aria-hidden', 'true');
  return mapMarkerIcon(marker, { className: 'bg-transparent', iconSize: [24, 24], iconAnchor: [12, 38] });
});

export default function SessionMapLayer({ stops }: { stops: SessionStop[] }) {
  const segments = useMemo(() => {
    const lines: LatLngTuple[][] = [];
    let segment: LatLngTuple[] = [];
    for (const stop of stops) {
      if (!stop.park) {
        if (segment.length > 1) lines.push(segment);
        segment = [];
        continue;
      }
      let longitude = stop.park.longitude;
      const previous = segment[segment.length - 1];
      if (previous) longitude = previous[1] + ((longitude - previous[1] + 540) % 360) - 180;
      segment.push([stop.park.latitude, longitude]);
    }
    if (segment.length > 1) lines.push(segment);
    return lines;
  }, [stops]);

  return <>
    {segments.map((positions, index) => <Polyline key={index} positions={positions} pathOptions={{ color: 'var(--ds-accent)', weight: 3, opacity: 0.9, dashArray: '7 7', interactive: false }} />)}
    {stops.map((stop, index) => stop.park && <Marker key={stop.id} position={[stop.park.latitude, stop.park.longitude]} icon={stopIcons[index]} interactive={false} keyboard={false} zIndexOffset={400} />)}
  </>;
}
