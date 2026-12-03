export const MAP_DESKTOP_QUERY = '(min-width: 48rem)';

export function isMapDesktop(): boolean {
  return typeof window !== 'undefined' && window.matchMedia(MAP_DESKTOP_QUERY).matches;
}

export function subscribeToMapDesktop(listener: () => void): () => void {
  const media = window.matchMedia(MAP_DESKTOP_QUERY);
  media.addEventListener('change', listener);
  return () => media.removeEventListener('change', listener);
}

export function supportsMapHover(): boolean {
  return isMapDesktop() && window.matchMedia('(hover: hover) and (pointer: fine)').matches;
}
