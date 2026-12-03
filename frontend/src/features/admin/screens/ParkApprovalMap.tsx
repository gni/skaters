import { useEffect } from 'react';
import { CircleMarker, MapContainer, TileLayer, useMap, useMapEvents } from 'react-leaflet';
import { config } from '@/shared/config';
import MapContainerResize from '@/shared/map/MapContainerResize';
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
  return <MapContainer center={[props.latitude, props.longitude]} zoom={17} maxZoom={19} minZoom={2} scrollWheelZoom={false} attributionControl={true} className="h-56 w-full rounded-lg border border-border" style={{ zIndex: 0 }}>
    <MapContainerResize />
    <TileLayer url={config.mapTileUrl} maxNativeZoom={19} maxZoom={19} attribution={'© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer">OpenStreetMap</a> contributors'} />
    <Pin {...props} />
  </MapContainer>;
}
