import { MinusIcon, PlusIcon } from '@heroicons/react/24/solid';
import { useMap } from 'react-leaflet';
import { useLocale } from '@/shared/i18n/locale';

interface MapZoomButtonsProps {
  zoomInLabel?: string;
  zoomOutLabel?: string;
}

export function MapZoomButtons({ zoomInLabel, zoomOutLabel }: MapZoomButtonsProps) {
  const map = useMap();
  const { text } = useLocale();
  const zoomIn = zoomInLabel ?? text.zoomIn;
  const zoomOut = zoomOutLabel ?? text.zoomOut;
  const button = 'ds-btn ds-btn-ghost map-tool-button shrink-0 ds-map-zoom-control';

  return <>
    <button type="button" className={button} aria-label={zoomIn} title={zoomIn} onClick={() => map.zoomIn()}>
      <PlusIcon className="size-4" aria-hidden="true" />
    </button>
    <button type="button" className={button} aria-label={zoomOut} title={zoomOut} onClick={() => map.zoomOut()}>
      <MinusIcon className="size-4" aria-hidden="true" />
    </button>
  </>;
}
