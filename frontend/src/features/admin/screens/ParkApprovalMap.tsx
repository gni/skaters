import { useEffect } from 'react';
import { CircleMarker, MapContainer, useMap, useMapEvents } from 'react-leaflet';
import OpenStreetMapTiles from '@/shared/map/OpenStreetMapTiles';
import 'leaflet/dist/leaflet.css';

type Props = {
  latitude: number;
  longitude: number;
  disabled: boolean;
  onChange: (latitude: number, longitude: number) => void;
};

function Pin({ latitude, longitude, disabled, onChange }: Props) {
  const map = useMap();
  useEffect(() => {
    if (!map.getBounds().contains([latitude, longitude])) map.panTo([latitude, longitude], { animate: false });
  }, [map, latitude, longitude]);
  useMapEvents({ click: event => {
    if (disabled) return;
    const point = event.latlng.wrap();
    if (Math.abs(point.lat) > 90 || Math.abs(point.lng) > 180) return;
    onChange(Number(point.lat.toFixed(6)), Number(point.lng.toFixed(6)));
  } });
  return <CircleMarker center={[latitude, longitude]} radius={8} interactive={false} pathOptions={{ color: 'var(--primary)', fillColor: 'var(--primary)', fillOpacity: 0.8, weight: 3 }} />;
}

export default function ParkApprovalMap(props: Props) {
  return <MapContainer center={[props.latitude, props.longitude]} zoom={17} maxZoom={19} minZoom={2} scrollWheelZoom={false} attributionControl={false} className="h-56 w-full rounded-lg border border-border" style={{ zIndex: 0 }}>
    <OpenStreetMapTiles />
    <Pin {...props} />
  </MapContainer>;
}
