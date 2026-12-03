import L from 'leaflet';

export function mapMarkerIcon(template: HTMLElement, options: Omit<L.DivIconOptions, 'html'>): L.DivIcon {
  const icon = L.divIcon(options);
  icon.createIcon = (oldIcon) => L.divIcon({
    ...options,
    html: template.cloneNode(true) as HTMLElement,
  }).createIcon(oldIcon);
  return icon;
}
