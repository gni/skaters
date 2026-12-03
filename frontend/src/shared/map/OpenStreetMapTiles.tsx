import L from 'leaflet';
import { useEffect } from 'react';
import { TileLayer, useMap } from 'react-leaflet';
import { getNativeOfflineMaps, platformMapServices } from '@/shared/platform';
import NativeMapTiles from './NativeMapTiles';
import NativeBasemapSelector from './NativeBasemapSelector';
import MapContainerResize from './MapContainerResize';
import { config } from '@/shared/config';

function MapTileAttribution({ label, href, prefix = '', suffix = '', mobileAttribution = false }: { label: string; href: string; prefix?: string; suffix?: string; mobileAttribution?: boolean }) {
    const map = useMap();

    useEffect(() => {
        const mobile = window.matchMedia('(width < 48rem)');
        const position = () => mobileAttribution && mobile.matches ? 'topleft' as const : 'bottomright' as const;
        const control = L.control.attribution({ position: position() });
        const applyCreditClass = () => {
            if (mobileAttribution) control.getContainer()?.classList.add('ds-map-provider-credit');
        };
        const reposition = () => {
            control.setPosition(position());
            applyCreditClass();
        };

        const credit = document.createElement('span');

            const link = document.createElement('a');
            link.href = href;
            link.textContent = label;
            link.target = '_blank';
            link.rel = 'noopener noreferrer';
            link.referrerPolicy = 'no-referrer';

        credit.append(prefix, link, suffix);
        control.addAttribution(credit.innerHTML);
        control.addTo(map);
        applyCreditClass();
        if (mobileAttribution) mobile.addEventListener('change', reposition);
        return () => {
            mobile.removeEventListener('change', reposition);
            control.remove();
        };
    }, [map, label, href, prefix, suffix, mobileAttribution]);

    return null;
}

export function OpenStreetMapAttribution({ mobileAttribution = false }: { mobileAttribution?: boolean } = {}) {
    return <MapTileAttribution label="OpenStreetMap" href="https://www.openstreetmap.org/copyright" prefix="© " suffix=" contributors" mobileAttribution={mobileAttribution} />;
}

export default function OpenStreetMapTiles({ satellite = false, mobileAttribution = false }: { satellite?: boolean; mobileAttribution?: boolean }) {
    const tileUrl = platformMapServices.getTileUrl();
    const offlineMaps = tileUrl === null ? getNativeOfflineMaps() : undefined;
    const satelliteLayer = satellite && tileUrl !== null ? config.satellite : null;
    return (
        <>
            <MapContainerResize />
            {satelliteLayer ? <MapTileAttribution label={satelliteLayer.credit} href={satelliteLayer.creditUrl} mobileAttribution={mobileAttribution} /> : <OpenStreetMapAttribution mobileAttribution={mobileAttribution} />}
            {tileUrl === null ? (offlineMaps ? <NativeBasemapSelector bridge={offlineMaps} /> : <NativeMapTiles />) : <TileLayer
                key={satelliteLayer ? 'satellite' : 'street'}
                className={satelliteLayer ? 'dreamer-satellite-tiles' : 'dreamer-map-tiles'}
                url={satelliteLayer?.url ?? tileUrl}
                maxNativeZoom={satelliteLayer?.maxNativeZoom ?? 19}
                maxZoom={satelliteLayer?.maxNativeZoom ?? 19}
                keepBuffer={3}
                updateWhenIdle={false}
                updateWhenZooming={true}
            />}
        </>
    );
}