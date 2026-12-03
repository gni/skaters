import L from 'leaflet';
import { useEffect, useMemo, useRef } from 'react';
import {
    MapContainer,
    Marker,
    Polyline,
    useMap,
} from 'react-leaflet';
type RideMapPath = readonly (readonly [number, number, number])[];
import { mapMarkerIcon } from '@/shared/ui/mapMarkerIcon';
import { useLocale } from '@/shared/i18n/locale';
import OpenStreetMapTiles from '@/shared/map/OpenStreetMapTiles';
import { MapZoomButtons } from '@/shared/map/MapZoomButtons';

function rideEndpointIcon(kind: 'start' | 'finish') {
    const marker = document.createElement('span');
    marker.className = 'block size-full';
    marker.setAttribute('aria-hidden', 'true');
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', '24');
    svg.setAttribute('height', '24');
    svg.setAttribute('aria-hidden', 'true');

    if (kind === 'start') {
        const ring = document.createElementNS(ns, 'circle');
        ring.setAttribute('cx', '12');
        ring.setAttribute('cy', '12');
        ring.setAttribute('r', '8');
        ring.setAttribute('fill', 'var(--ds-surface-overlay)');
        ring.setAttribute('stroke', 'var(--ds-text-primary)');
        ring.setAttribute('stroke-width', '2.5');
        svg.append(ring);
        const center = document.createElementNS(ns, 'circle');
        center.setAttribute('cx', '12');
        center.setAttribute('cy', '12');
        center.setAttribute('r', '2.5');
        center.setAttribute('fill', 'var(--ds-text-primary)');
        svg.append(center);
    } else {
        const pin = document.createElementNS(ns, 'path');
        pin.setAttribute('d', 'M12 2a8 8 0 0 0-8 8c0 5 8 12 8 12s8-7 8-12a8 8 0 0 0-8-8Z');
        pin.setAttribute('fill', 'var(--ds-accent)');
        pin.setAttribute('stroke', 'var(--ds-surface-overlay)');
        pin.setAttribute('stroke-width', '1.5');
        svg.append(pin);
        const center = document.createElementNS(ns, 'circle');
        center.setAttribute('cx', '12');
        center.setAttribute('cy', '10');
        center.setAttribute('r', '3');
        center.setAttribute('fill', 'var(--ds-text-on-accent)');
        svg.append(center);
    }

    marker.append(svg);
    return mapMarkerIcon(marker, {
        className: 'bg-transparent border-0',
        iconSize: [24, 24],
        iconAnchor: kind === 'start' ? [12, 12] : [12, 22],
    });
}

const startIcon = rideEndpointIcon('start');
const finishIcon = rideEndpointIcon('finish');

function RideZoomControl() {
    const { text } = useLocale();
    const controlRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        const controls = controlRef.current;
        if (!controls) return;
        L.DomEvent.disableClickPropagation(controls);
        L.DomEvent.disableScrollPropagation(controls);
    }, []);

    return <div className="leaflet-top leaflet-right ds-map-zoom-control">
        <div ref={controlRef} role="group" aria-label={text.mapControls} className="leaflet-control map-control-cluster ds-map-controls flex flex-col">
            <MapZoomButtons zoomInLabel={text.rideMapZoomIn} zoomOutLabel={text.rideMapZoomOut} />
        </div>
    </div>;
}

export function RideDetailMap({
    points,
}: {
    points: RideMapPath;
}) {
    const { text } = useLocale();
    const pathPositions = useMemo<L.LatLngTuple[]>(() => points.map(point => [
        point[0],
        point[1],
    ]), [points]);

    if (pathPositions.length < 2) {
        return <p className="p-4">{text.rideNoRoute}</p>;
    }

    const bounds = L.latLngBounds(pathPositions);

    return (
        <MapContainer
            bounds={bounds}
            attributionControl={false}
            zoomControl={false}
            scrollWheelZoom
            className="dreamer-black-map h-full w-full"
        >
            <OpenStreetMapTiles />
            <RideZoomControl />
            <Polyline positions={pathPositions} color="var(--ds-surface-overlay)" weight={8} opacity={0.9} interactive={false} />
            <Polyline
                positions={pathPositions}
                color="var(--color-viz-4)"
                weight={4.5}
            />
            <Marker position={pathPositions[0]} icon={startIcon} />
            <Marker
                position={pathPositions[pathPositions.length - 1]}
                icon={finishIcon}
            />
        </MapContainer>
    );
}

function FollowLatestRideFix({
    latitude,
    longitude,
}: {
    latitude?: number;
    longitude?: number;
}) {
    const map = useMap();
    const hasCentered = useRef(false);

    useEffect(() => {
        if (latitude === undefined || longitude === undefined) return;

        const position: L.LatLngTuple = [latitude, longitude];

        if (!hasCentered.current) {
            map.setView(position, 16, { animate: false });
            hasCentered.current = true;
            return;
        }

        map.panTo(position, { animate: false });
    }, [map, latitude, longitude]);

    return null;
}

export function LiveTrackingMap({
    path,
}: {
    path: RideMapPath;
}) {
    const first = path[0];
    const latest = path[path.length - 1];
    const positions = useMemo(() => path.map<L.LatLngTuple>(point => [point[0], point[1]]), [path]);

    return (
        <MapContainer
            center={[0, 0]}
            zoom={2}
            attributionControl={false}
            zoomControl={false}
            scrollWheelZoom={false}
            className="dreamer-black-map h-full w-full"
        >
            <OpenStreetMapTiles />
            <RideZoomControl />
            <FollowLatestRideFix
                latitude={latest?.[0]}
                longitude={latest?.[1]}
            />
            {first && (
                <Marker
                    position={[first[0], first[1]]}
                    icon={startIcon}
                    interactive={false}
                    keyboard={false}
                />
            )}
            {path.length >= 2 && <>
                <Polyline positions={positions} color="var(--ds-surface-overlay)" weight={8} opacity={0.9} interactive={false} />
                <Polyline positions={positions} color="var(--color-viz-4)" weight={4.5} />
            </>}
        </MapContainer>
    );
}