import { reverseParkAddress, type ParkAddress } from '../geocoding';
import RegionalParkMarkers from './RegionalParkMarkers';
import type { RegionalParkCluster } from '../api';
import { mapMarkerIcon } from '@/shared/ui/mapMarkerIcon';
import { MapZoomButtons } from '@/shared/map/MapZoomButtons';
import { ToastNotice } from '@/shared/ui/ToastRegion';
import { InfoHint } from '@/shared/ui/InfoHint';
import { FeatureErrorBoundary } from '@/shared/ui/FeatureErrorBoundary';
import { SegmentedControl } from '@/shared/ui/SegmentedControl';
import { formatParkName } from '../formatParkName';
import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { getAppLanguage } from '@/shared/i18n/locale';
import { messages } from '@/shared/i18n/messages';
import { useLocale } from '@/shared/i18n/locale';

import { countryMapStart } from './countryMapStart';
import { useMapMemory, type MapRoute } from '../mapMemory';
import { navigationOwner, readNavigationIntent, rememberNavigation, forgetNavigation, readMapPreferences, rememberMapPreferences, type NavigationIntent } from '../navigationResume';
import { estimatePush } from '../skateMath';
import type { LocalSkateState } from '../localSkateState';
import ParkSkateConditions from './ParkSkateConditions';
import ParkCommunityConditions from './ParkCommunityConditions';
import ParkCorrectionAction from './ParkCorrectionAction';
import { shouldPrioritizeIndoor } from '../skateWeather';
import SpotDNADetails from './SpotDNADetails';
import type { SpotDNA } from '../spotDNA';
import SessionMapLayer from './SessionMapLayer';
import type { SessionStop } from './SessionPlanner';
import { config } from '@/shared/config';
import { Square3Stack3DIcon } from '@heroicons/react/24/outline';

import { MapContainer, Marker, Circle, CircleMarker, Polyline, Popup, Tooltip, useMap, useMapEvents } from 'react-leaflet';
import OpenStreetMapTiles from '@/shared/map/OpenStreetMapTiles';
import { MeetupSpots, type MeetupPickHandler, type MeetupParkRequest } from '@/features/meetups';
import L, { LatLngExpression } from 'leaflet';
import { getMeetupRoute } from '@/features/meetups';
import { getParkRoute } from '../api';
import { firstGrapheme } from '@/shared/utils/unicode';
import { isWithinRouteRadius } from '@/shared/utils/routeLimits';
import type { ParkBounds, Skatepark } from '@/shared/api/contracts';
import type { ParkRoute, ParkRouteMode } from '../api';
import { memo, useState, useMemo, useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import { MapPinIcon, MagnifyingGlassIcon, XMarkIcon } from '@heroicons/react/24/solid';
import { ArrowRightIcon, ArrowUpRightIcon, CheckBadgeIcon, CheckCircleIcon, SignalIcon, StopIcon, UserGroupIcon, ViewfinderCircleIcon } from '@heroicons/react/24/outline';
import { useLocation, broadcastStatusMessage, isBroadcastFailure } from '@/features/location';
import { useCapabilities } from '@/shared/api/CapabilitiesContext';
import { foregroundLocation, isLocationContextTrusted, isNativePlatformRuntime, platformLifecycle, getConnectivityHint, useConnectivityHint } from '@/shared/platform';
import { isMapDesktop, supportsMapHover } from '../mapViewport';
import ParkDetailSection from './ParkDetailSection';
import useMapLocation from './useMapLocation';
import { useWeatherPreference } from '@/shared/privacy/weatherPreference';
import { useAuth } from '@/features/auth';

const makeParkIcon = (selected: boolean, count = 1, saved = false, skated = false) => {
  const marker = document.createElement('span');
  marker.className = selected ? 'dreamer-map-pin dreamer-map-pin--selected' : 'dreamer-map-pin';
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'currentColor');
  const deck = document.createElementNS(ns, 'path');
  deck.setAttribute('d', 'M1.9 6.7a1.2 1.2 0 0 1 1.7.1l2.1 2.3a3 3 0 0 0 2.2.9h8.2a3 3 0 0 0 2.2-.9l2.1-2.3a1.2 1.2 0 0 1 1.8 1.6l-2.1 2.3a5.4 5.4 0 0 1-4 1.7H7.9a5.4 5.4 0 0 1-4-1.7L1.8 8.4a1.2 1.2 0 0 1 .1-1.7Z');
  svg.append(deck);
  for (const x of ['6.8', '17.2']) {
    const wheel = document.createElementNS(ns, 'circle');
    wheel.setAttribute('cx', x);
    wheel.setAttribute('cy', '16.3');
    wheel.setAttribute('r', '2.5');
    svg.append(wheel);
  }
  marker.append(svg);
  if (count === 1) {
    const appendPersonalMark = (kind: 'saved' | 'skated') => {
      const badge = document.createElement('span');
      badge.className = `ds-park-personal-mark ds-park-personal-mark--${kind}`;
      badge.setAttribute('aria-hidden', 'true');
      const symbol = document.createElementNS(ns, 'svg');
      symbol.setAttribute('viewBox', '0 0 24 24');
      symbol.setAttribute('width', '10');
      symbol.setAttribute('height', '10');
      symbol.setAttribute('focusable', 'false');
      const path = document.createElementNS(ns, 'path');
      if (kind === 'saved') {
        path.setAttribute('d', 'M12 2.5 15 8.6 21.7 9.6 16.9 14.3 18 21 12 17.8 6 21 7.1 14.3 2.3 9.6 9 8.6Z');
        path.setAttribute('fill', 'currentColor');
      } else {
        path.setAttribute('d', 'M4.5 12 9.5 17 19.5 7');
        path.setAttribute('fill', 'none');
        path.setAttribute('stroke', 'currentColor');
        path.setAttribute('stroke-width', '3');
        path.setAttribute('stroke-linecap', 'round');
        path.setAttribute('stroke-linejoin', 'round');
      }
      symbol.append(path);
      badge.append(symbol);
      marker.append(badge);
    };
    if (saved) appendPersonalMark('saved');
    if (skated) appendPersonalMark('skated');
  }
  if (count > 1) {
    marker.classList.add('dreamer-map-pin--cluster');
    const counter = document.createElement('span');
    counter.className = 'ds-park-cluster-count';
    counter.textContent = String(count);
    counter.setAttribute('aria-hidden', 'true');
    marker.append(counter);
  }
  return mapMarkerIcon(marker, { className: count > 1 ? 'bg-transparent ds-park-cluster-marker' : 'bg-transparent', iconSize: [28, 28], iconAnchor: [14, 14] });
};
const skateparkIcon = makeParkIcon(false);
const selectedSkateparkIcon = makeParkIcon(true);
const personalParkIcons = new globalThis.Map<number, ReturnType<typeof makeParkIcon>>();
function getPersonalParkIcon(selected: boolean, saved: boolean, skated: boolean) {
  if (!saved && !skated) return selected ? selectedSkateparkIcon : skateparkIcon;
  const key = Number(selected) * 4 + Number(saved) * 2 + Number(skated);
  let icon = personalParkIcons.get(key);
  if (!icon) {
    icon = makeParkIcon(selected, 1, saved, skated);
    personalParkIcons.set(key, icon);
  }
  return icon;
}
const locationMarker = document.createElement('span');
locationMarker.className = 'dreamer-position-pin';
locationMarker.setAttribute('aria-hidden', 'true');
const userLocationIcon = mapMarkerIcon(locationMarker, { className: 'bg-transparent', iconSize: [16, 16] });
const createFriendIcon = (emoji: string) => {
  const marker = document.createElement('span');
  marker.className = 'ds-map-friend-pin';
  marker.textContent = emoji;
  return mapMarkerIcon(marker, { className: 'bg-transparent', iconSize: [32, 32], iconAnchor: [16, 16] });
};

type SkateparkMapProps = {
  onBoundsChange: (bounds: ParkBounds, zoom: number) => void;
  onMovementStart?: () => void;
  onRouteActiveChange?: (active: boolean) => void;
  skateparks: Skatepark[];
  regionalClusters?: readonly RegionalParkCluster[];
  countryCode?: string | null;
  selectedPark: Skatepark | null;
  requestedParkId?: number | null;
  favoriteMapTarget?: Skatepark | null;
  addressMapTarget?: [number, number] | null;
  localParkActions?: (meetupAction: ReactNode) => ReactNode;
  mobileInspectorHost?: HTMLElement | null;
  desktopDirectoryCollapsed?: boolean;
  onIndoorPriorityChange?: (prioritize: boolean) => void;
  selectedDNA?: SpotDNA;
  onChangeDNA?: (value: SpotDNA) => void;
  localMarks?: LocalSkateState['parks'];
  accountFavoriteIds?: ReadonlySet<number>;
  sessionStops?: SessionStop[];
  favoriteError?: string;
  hoveredParkId: number | null;
  onHoverPark?: (parkId: number | null) => void;
  onSelectPark: (park: Skatepark | null) => void;
  onMapBackgroundTap?: () => void;
  logbookCounts: Record<number, number>;
  onCheckIn: (park: Skatepark) => void;
  onOpenAddressModal: () => void;
  onOpenDepartureAddress: (parkId: number, select: (position: [number, number]) => void) => void;
  pickingPark: boolean;
  onPickPark: (coords: { lat: number; lng: number }) => void;
};

function MapBackgroundTap({ onTap }: { onTap: () => void }) {
  useMapEvents({
    click: event => {
      const target = event.originalEvent?.target;
      if (!(target instanceof Element)) return;
      if (target.closest('.leaflet-interactive, .leaflet-marker-pane, .leaflet-shadow-pane, .leaflet-tooltip-pane, .leaflet-popup-pane, .leaflet-control')) return;
      onTap();
    },
  });
  return null;
}

function ViewportObserver({ onChange, onStart, onView }: { onChange: (bounds: ParkBounds, zoom: number) => void; onStart?: () => void; onView: (center: [number, number], zoom: number) => void }) {
  const map = useMap();
  const onViewRef = useRef(onView);
  useLayoutEffect(() => { onViewRef.current = onView; }, [onView]);
  useEffect(() => {
    const report = () => {
      const center = map.getCenter().wrap();
      onViewRef.current([center.lat, center.lng], map.getZoom());
      const bounds = map.getBounds();
      const west = bounds.getWest();
      const east = bounds.getEast();
      const allLongitudes = east - west >= 360;
      const wrap = (value: number) => ((value + 180) % 360 + 360) % 360 - 180;
      onChange({
        south: Math.max(-90, bounds.getSouth()),
        west: allLongitudes ? -180 : wrap(west),
        north: Math.min(90, bounds.getNorth()),
        east: allLongitudes ? 180 : wrap(east),
      }, map.getZoom());
    };
    let moving = false;
    const start = () => { moving = true; onStart?.(); };
    const finish = () => { moving = false; report(); };
    const resize = () => { if (!moving) report(); };
    map.on('movestart zoomstart', start);
    map.on('moveend', finish);
    map.on('resize', resize);
    report();
    return () => {
      map.off('movestart zoomstart', start);
      map.off('moveend', finish);
      map.off('resize', resize);
    };
  }, [map, onChange, onStart]);
  return null;
}

function visibleMapCameraCenter(map: L.Map, target: LatLngExpression, zoom: number): L.LatLng {
  const container = map.getContainer();
  const workspace = container.closest<HTMLElement>('.ds-map-workspace');
  const rail = workspace?.querySelector<HTMLElement>(':scope > .ds-map-rail');
  if (isMapDesktop()) {
    const bounds = container.getBoundingClientRect();
    const directory = rail?.getBoundingClientRect();
    const overlap = rail?.dataset.directoryCollapsed !== 'true' && directory && directory.width > 0 && directory.height > 0 && directory.left < bounds.right && directory.right > bounds.left && directory.bottom > bounds.top && directory.top < bounds.bottom
      ? Math.min(Math.max(0, bounds.width - 80), Math.max(0, directory.right - bounds.left + 12)) : 0;
    return map.unproject(map.project(L.latLng(target), zoom).subtract(L.point(overlap / 2, 0)), zoom);
  }
  const header = rail?.querySelector<HTMLElement>('.ds-park-sheet-header');
  if (!workspace?.dataset.parkSheet || !rail || !header) return L.latLng(target);

  const fullHeight = rail.offsetHeight;
  const measuredPeek = Number.parseFloat(workspace.style.getPropertyValue('--park-sheet-peek'));
  const peekHeight = Math.min(fullHeight, Number.isFinite(measuredPeek) ? measuredPeek : header.offsetHeight + rail.offsetHeight - rail.clientHeight);
  const position = workspace.dataset.parkSheet;
  const visibleHeight = position === 'full' ? fullHeight : position === 'half' ? Math.max(peekHeight, fullHeight * 2 / 3) : peekHeight;
  const sheetTop = workspace.getBoundingClientRect().bottom - visibleHeight;
  const coveredHeight = Math.max(0, Math.min(map.getSize().y, container.getBoundingClientRect().bottom - sheetTop));
  const projectedCenter = map.project(L.latLng(target), zoom).add(L.point(0, coveredHeight / 2));
  return map.unproject(projectedCenter, zoom);
}

function FocusAddress({ target }: { target?: [number, number] | null }) {
  const map = useMap();
  useEffect(() => {
    if (!target) return;
    map.invalidateSize({ pan: false, debounceMoveend: true });
    map.setView(visibleMapCameraCenter(map, target, 16), 16, { animate: false });
  }, [map, target]);
  return null;
}

function CenterSelectedPark({ latitude, longitude, directoryCollapsed }: { latitude?: number; longitude?: number; directoryCollapsed?: boolean }) {
  const map = useMap();
  useEffect(() => {
    if (latitude === undefined || longitude === undefined) return;
    map.invalidateSize({ pan: false, debounceMoveend: true });
    const center = map.getCenter();
    const target = L.latLng(latitude, longitude).wrap();
    const nearestLongitude = target.lng + 360 * Math.round((center.lng - target.lng) / 360);
    const position = L.latLng(target.lat, nearestLongitude);
    // A linked park may be outside the current viewport or opened at country zoom.
    // Preserve closer zoom levels while ensuring its marker is visible.
    const zoom = Math.min(map.getMaxZoom(), Math.max(map.getZoom(), 15));
    map.setView(visibleMapCameraCenter(map, position, zoom), zoom, { animate: false });
  }, [latitude, longitude, map, directoryCollapsed]);
  return null;
}

function ParkLocationPicker({ onPick }: { onPick: SkateparkMapProps['onPickPark'] }) {
  const map = useMap();
  const { text } = useLocale();
  const actionRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const action = actionRef.current;
    if (!action) return;
    L.DomEvent.disableClickPropagation(action);
    L.DomEvent.disableScrollPropagation(action);
    const frame = requestAnimationFrame(() => map.getContainer().focus({ preventScroll: true }));
    return () => cancelAnimationFrame(frame);
  }, [map]);

  return <div className="ds-map-placement-overlay">
    <div className="ds-map-placement-crosshair" aria-hidden="true">
      <svg viewBox="0 0 32 32" fill="none" className="size-9">
        <path d="M16 2v8m0 12v8M2 16h8m12 0h8" stroke="var(--ds-surface-overlay)" strokeWidth="5" />
        <circle cx="16" cy="16" r="9" stroke="var(--ds-surface-overlay)" strokeWidth="5" />
        <path d="M16 2v8m0 12v8M2 16h8m12 0h8" stroke="var(--ds-text-primary)" strokeWidth="2" />
        <circle cx="16" cy="16" r="9" stroke="var(--ds-text-primary)" strokeWidth="2" />
        <circle cx="16" cy="16" r="2" fill="var(--ds-accent)" />
      </svg>
    </div>
    <div ref={actionRef} className="ds-map-placement-action">
      <button type="button" className="ds-btn ds-btn-primary" onClick={() => {
        const { lat, lng } = map.getCenter().wrap();
        onPick({ lat, lng });
      }}>
        <CheckCircleIcon className="size-4 shrink-0" aria-hidden="true" />
        {text.homeConfirmParkPosition}
      </button>
    </div>
  </div>;
}

const MAX_CLUSTER_ICONS = 64;
const clusterIcons = new globalThis.Map<number, ReturnType<typeof makeParkIcon>>();

function getClusterIcon(count: number) {
  const cached = clusterIcons.get(count);
  if (cached) return cached;
  const icon = makeParkIcon(false, count);
  if (clusterIcons.size >= MAX_CLUSTER_ICONS) {
    const oldest = clusterIcons.keys().next();
    if (!oldest.done) clusterIcons.delete(oldest.value);
  }
  clusterIcons.set(count, icon);
  return icon;
}

const ParkMarker = memo(function ParkMarker({ park, displayPosition, selected, hovered, saved, skated, savedLabel, skatedLabel, onSelect, onHover }: {
  park: Skatepark;
  displayPosition?: L.LatLngExpression;
  selected: boolean;
  hovered: boolean;
  saved: boolean;
  skated: boolean;
  savedLabel: string;
  skatedLabel: string;
  onSelect: (park: Skatepark) => void;
  onHover: (id: number | null) => void;
}) {
  const position = useMemo<L.LatLngExpression>(() => displayPosition ?? [park.latitude, park.longitude], [displayPosition, park.latitude, park.longitude]);
  const name = formatParkName(park.name);
  const eventHandlers = useMemo(() => ({
    mouseover: () => onHover(park.id),
    mouseout: () => onHover(null),
    click: () => onSelect(park),
  }), [park, onSelect, onHover]);
  return <Marker
    position={position}
    title={name}
    alt={[name, saved ? savedLabel : '', skated ? skatedLabel : ''].filter(Boolean).join(' · ')}
    icon={getPersonalParkIcon(selected || hovered, saved, skated)}
    zIndexOffset={selected ? 1000 : hovered ? 750 : 0}
    eventHandlers={eventHandlers}
  />;
});

type ParkMarkerGroup = {
  key: string;
  parks: Skatepark[];
  center: L.Point;
};

function ParkMarkerGroups({ parks, selectedId, hoveredId, disabled, renderPark }: {
  parks: Skatepark[];
  selectedId?: number;
  hoveredId: number | null;
  disabled: boolean;
  renderPark: (park: Skatepark, displayPosition?: L.LatLngExpression) => ReactNode;
}) {
  const map = useMap();
  const { text, language } = useLocale();
  const [zoom, setZoom] = useState(() => map.getZoom());
  const [spiderKey, setSpiderKey] = useState<string | null>(null);
  const clusterCutoff = Math.min(15, map.getMaxZoom());
  useMapEvents({
    zoomend: () => { setZoom(map.getZoom()); setSpiderKey(null); },
    click: () => setSpiderKey(null),
  });

  const groups = useMemo(() => {
    const cells = new globalThis.Map<string, ParkMarkerGroup>();
    for (const park of parks) {
      const position = L.latLng(park.latitude, park.longitude).wrap();
      const point = map.project(position, zoom);
      const stackAtZoom = zoom >= clusterCutoff;
      const individual = disabled || (!stackAtZoom && (park.id === selectedId || park.id === hoveredId));
      const key = individual ? `park-${park.id}` : stackAtZoom ? `stack-${position.lat}-${position.lng}` : `cell-${Math.floor(point.x / 64)}-${Math.floor(point.y / 64)}`;
      const group = cells.get(key);
      if (group) {
        group.parks.push(park);
        group.center = group.center.add(point);
      } else {
        cells.set(key, { key, parks: [park], center: point });
      }
    }
    return [...cells.values()].map(group => ({
      ...group,
      position: map.unproject(group.center.divideBy(group.parks.length), zoom),
      icon: group.parks.length > 1 ? getClusterIcon(group.parks.length) : null,
    }));
  }, [map, parks, zoom, selectedId, hoveredId, disabled, clusterCutoff]);

  return <>{groups.map(group => {
    if (!group.icon) return renderPark(group.parks[0]);
    const expanded = zoom >= clusterCutoff && (spiderKey === group.key || group.parks.some(park => park.id === selectedId || park.id === hoveredId));
    if (expanded) {
      const center = map.project(group.position, zoom);
      const remaining = group.parks.filter(park => park.id !== selectedId);
      const selected = group.parks.find(park => park.id === selectedId);
      const markers = remaining.flatMap((park, index) => {
        let ring = 0;
        let slot = index;
        while (slot >= 8 * (ring + 1)) {
          slot -= 8 * (ring + 1);
          ring += 1;
        }
        const capacity = Math.min(8 * (ring + 1), remaining.length - (index - slot));
        const angle = -Math.PI / 2 + slot * 2 * Math.PI / capacity;
        const radius = 44 + ring * 38;
        const point = center.add(L.point(Math.cos(angle) * radius, Math.sin(angle) * radius));
        const position = map.unproject(point, zoom);
        return [
          <Polyline key={`spider-leg-${park.id}`} positions={[group.position, position]} pathOptions={{ color: 'var(--ds-accent)', weight: 1.5, opacity: 0.65, interactive: false }} />,
          renderPark(park, position),
        ];
      });
      return selected ? [...markers, renderPark(selected)] : markers;
    }
    const label = text.homeParkCountMany.replace('{count}', () => group.parks.length.toLocaleString(language));
    return <Marker key={group.key} position={group.position} icon={group.icon} title={label} alt={label}
      eventHandlers={{ click: () => {
        if (zoom >= clusterCutoff) {
          setSpiderKey(group.key);
          return;
        }
        const nextZoom = Math.min(clusterCutoff, map.getZoom() + 2);
        const center = map.getCenter();
        const target = group.position.wrap();
        const longitude = target.lng + 360 * Math.round((center.lng - target.lng) / 360);
        map.setView(visibleMapCameraCenter(map, [target.lat, longitude], nextZoom), nextZoom, { animate: false });
      } }} />;
  })}</>;
}

function LocationAccuracyCircle({ position, meters }: { position: LatLngExpression; meters: number }) {
  const [, setViewportRevision] = useState(0);
  const map = useMapEvents({
    zoomend: () => setViewportRevision(previous => previous + 1),
    resize: () => setViewportRevision(previous => previous + 1),
  });
  // Coarse location estimates must not produce regional accuracy circles.
  const maxAccuracyCircleMeters = 1_000;
  if (!Number.isFinite(meters) || meters <= 0 || meters > maxAccuracyCircleMeters) return null;

  // Hide oversized accuracy circles without changing the measured accuracy.
  const size = map.getSize();
  const maxRadiusPixels = Math.min(size.x, size.y) * 0.35;
  if (maxRadiusPixels <= 0) return null;
  const edge = map.unproject(map.project(position).add(L.point(maxRadiusPixels, 0)));
  const maxRadiusMeters = map.distance(position, edge);
  if (meters > maxRadiusMeters) return null;

  return <Circle center={position} radius={meters} pathOptions={{ color: 'var(--ds-map-location)', weight: 2, opacity: 0.75, fill: false, dashArray: '4 5', interactive: false }} />;
}

const MapControls = ({ onOpenAddressModal, setUserPosition, satelliteActive, satelliteDisabled, onToggleSatellite, children, cameraSuspended, cameraRevision, isPlacementActive, accuracyLabel }: { onOpenAddressModal: () => void; setUserPosition: (pos: LatLngExpression | null, accuracy: number) => void; satelliteActive?: boolean; satelliteDisabled?: boolean; onToggleSatellite?: () => void; children?: ReactNode; cameraSuspended: boolean; cameraRevision: number; isPlacementActive: () => boolean; accuracyLabel?: string; }) => {
  const { text } = useLocale();
  const map = useMap();
  const { user, sessionEpoch, sessionCheckFailed } = useAuth();
  const { isBroadcasting, broadcastStatus, activeViewerCount, startBroadcasting, stopBroadcasting, broadcastAvailable: liveLocationEnabled, canStartBroadcasting } = useLocation();
  const controlRef = useRef<HTMLDivElement>(null);
  const locationOwner = user ? `account:${user.id}` : 'guest';
  const locationScope = `${locationOwner}:${sessionEpoch ?? 'unverified'}:${sessionCheckFailed}`;
  const { status: locationStatus, toggle: handleGeolocate, supported: locationSupported, trusted: trustedLocationContext } = useMapLocation({
    map, owner: locationOwner, scope: locationScope, suspended: cameraSuspended, cameraRevision,
    isPlacementActive, onPosition: setUserPosition, cameraCenter: visibleMapCameraCenter,
  });
  const locationFailureMessage = !trustedLocationContext ? text.mapRouteHttps : !locationSupported ? text.mapDeviceLocationUnavailable : text.locationFailed;
  useEffect(() => {
    const controls = controlRef.current;
    if (!controls) return;
    L.DomEvent.disableClickPropagation(controls);
    L.DomEvent.disableScrollPropagation(controls);
  }, []);



  const locationLabel = locationStatus === 'loading' ? text.mapCancelLocating : locationStatus === 'following' ? text.mapLocationFollowing : locationStatus === 'active' ? text.mapLocationActive : locationStatus === 'denied' || locationStatus === 'error' ? text.retryLocation : text.showLocation;
  const locationControlLabel = accuracyLabel && (locationStatus === 'active' || locationStatus === 'following') ? `${locationLabel} (${accuracyLabel})` : locationLabel;

  const [broadcastUnavailableAttempt, setBroadcastUnavailableAttempt] = useState(0);
  const toggleBroadcast = () => {
    if (isBroadcasting) {
      stopBroadcasting();
    } else if (canStartBroadcasting && activeViewerCount === 1 && startBroadcasting()) {
      setBroadcastUnavailableAttempt(0);
    } else {
      setBroadcastUnavailableAttempt(previous => previous + 1);
    }
  };
  const controlButton = 'ds-btn ds-btn-ghost map-tool-button shrink-0 aria-pressed:bg-secondary';
  const showBroadcastControl = Boolean(liveLocationEnabled && user && !user.is_youth);
  const broadcastUnavailable = !isBroadcasting && (!canStartBroadcasting || activeViewerCount !== 1);
  const broadcastUnavailableMessage = activeViewerCount > 1 ? text.crewBroadcastResumeInCrew : text.liveLocationStartUnavailable;
  const broadcastLabel = isBroadcasting ? broadcastStatus === 'active' ? text.stopSharingLocation : text.crewBroadcastCancelStart : text.shareLiveLocation;

  return (
    <div className="leaflet-top leaflet-right">
      <div ref={controlRef} role="group" aria-label={text.mapControls} className="leaflet-control map-control-cluster ds-map-controls flex flex-col">
        <MapZoomButtons />
        <div className="ds-map-tool-divider ds-map-zoom-control" aria-hidden="true" />
        <button onClick={handleGeolocate} type="button" className={controlButton} aria-pressed={locationStatus === 'following'} aria-busy={locationStatus === 'loading'} aria-label={locationControlLabel} title={locationControlLabel}>
          <ViewfinderCircleIcon aria-hidden="true" className={`size-4 shrink-0 ${locationStatus === 'following' ? 'text-accent-text' : ''}`} />
        </button>
        <span role="status" className="sr-only">{locationStatus === 'following' ? text.mapLocationFollowing : locationStatus === 'active' ? text.mapLocationPaused : ''}</span>
        {locationStatus === 'loading' && <ToastNotice message={text.findingLocation} />}
        {(locationStatus === 'error' || locationStatus === 'denied') && <ToastNotice kind="error" message={locationStatus === 'denied' ? text.mapLocationPermissionDenied : locationFailureMessage} />}
        <button onClick={onOpenAddressModal} type="button" className={controlButton} aria-label={text.findByAddress} title={text.findByAddress}>
          <MagnifyingGlassIcon aria-hidden="true" className="size-4" />
        </button>
        {onToggleSatellite && (
          <button type="button" disabled={satelliteDisabled} className={controlButton} onClick={onToggleSatellite} aria-pressed={Boolean(satelliteActive)} aria-label={satelliteActive ? text.skateStreetLayer : text.skateSatelliteLayer} title={satelliteActive ? text.skateStreetLayer : text.skateSatelliteLayer}>
            <Square3Stack3DIcon aria-hidden="true" className={`size-4 shrink-0 ${satelliteActive ? 'text-accent-text' : ''}`} />
          </button>
        )}
        {showBroadcastControl && (
          <>
            <button type="button" onClick={toggleBroadcast} className={`${controlButton} aria-disabled:opacity-70`} aria-pressed={isBroadcasting} aria-disabled={broadcastUnavailable} aria-label={broadcastLabel} title={broadcastUnavailable ? broadcastUnavailableMessage : broadcastLabel}>
              <SignalIcon aria-hidden="true" className={`size-4 shrink-0 ${broadcastStatus === 'active' ? 'text-success' : isBroadcasting ? 'text-accent-text' : ''}`} />
            </button>
            <span role="status" className="sr-only">{text[broadcastStatusMessage[broadcastStatus]]}</span>
            {broadcastStatus === 'starting' && <ToastNotice message={text.crewBroadcastStarting} />}
            {isBroadcastFailure(broadcastStatus) && <ToastNotice kind="error" message={text[broadcastStatusMessage[broadcastStatus]]} />}
            {broadcastUnavailableAttempt > 0 && <ToastNotice key={broadcastUnavailableAttempt} kind="error" message={broadcastUnavailableMessage} />}
          </>
        )}
        {children}
      </div>
    </div>
  );
};

const LiveLocationMarkers = () => {
  const { language, text } = useLocale();
  const { user, friendsData, hasMoreFriends, sessionCheckFailed } = useAuth();
  const { liveLocations } = useLocation();
  const friendsMap = useMemo(() => new Map(friendsData?.accepted.map(f => [f.friend.id, f.friend])), [friendsData]);
  const friendLocations = !user || sessionCheckFailed || friendsData === null
    ? []
    : liveLocations.filter(loc =>
        loc.user_id !== user.id && (hasMoreFriends || friendsMap.has(loc.user_id)),
      );

  return (
    <>
      {friendLocations.map(loc => {
        const friendProfile = friendsMap.get(loc.user_id)?.profile;
        const position: L.LatLngExpression = [loc.latitude, loc.longitude];
        const label = text.mapLiveFriend.replace('{name}', () => friendProfile?.username || text.mapUnnamedFriend);
        const initial = firstGrapheme(friendProfile?.username?.trim() ?? '').toLocaleUpperCase(language) || '?';
        return <Marker key={`live-${loc.user_id}:${language}`} position={position} icon={createFriendIcon(friendProfile?.marker_emoji || initial)} title={label} alt={label} zIndexOffset={500}>
          <Popup className="ds-map-friend-popup" autoPan={false} closeButton={false} offset={[0, -12]}><span className="wrap-break-word text-sm font-medium">{label}</span></Popup>
        </Marker>;
      })}
    </>
  );
};

function externalParkDirections(park: Skatepark) {
  const apple = /Mac|iPhone|iPad|iPod/i.test(navigator.platform) || /iPhone|iPad|iPod/i.test(navigator.userAgent);
  const destination = `${park.latitude},${park.longitude}`;
  return apple
    ? { provider: 'Apple Maps', href: `https://maps.apple.com/?${new URLSearchParams({ daddr: destination, dirflg: 'w' })}` }
    : { provider: 'Google Maps', href: `https://www.google.com/maps/dir/?${new URLSearchParams({ api: '1', destination, travelmode: 'walking' })}` };
}

function RouteLine({ route, restored }: { route: ParkRoute; restored: boolean }) {
  const map = useMap();
  useEffect(() => {
    if (restored) return;
    map.invalidateSize({ pan: true, debounceMoveend: true });
    map.fitBounds(L.latLngBounds(route.path), { paddingTopLeft: [44, 44], paddingBottomRight: [44, 120], maxZoom: 16, animate: false });
  }, [map, route, restored]);
  return <>
    <Polyline positions={route.path} pathOptions={{ color: 'var(--ds-surface-overlay)', weight: 8, opacity: 0.9, interactive: false }} />
    <Polyline positions={route.path} pathOptions={{ className: 'workspace-route-line', weight: 4.5, opacity: 1, interactive: false }} />
  </>;
}

type NavigationFix = { position: [number, number]; accuracy: number };

function FollowPosition({ fix }: { fix: NavigationFix | null }) {
  const map = useMap();
  useEffect(() => {
    if (fix) map.panTo(visibleMapCameraCenter(map, fix.position, map.getZoom()), { animate: false });
  }, [map, fix]);
  return null;
}

function routeProgress(path: ParkRoute['path'], fix: NavigationFix) {
  const [latitude, longitude] = fix.position;
  const lonScale = Math.cos(latitude * Math.PI / 180);
  const local = ([lat, lon]: [number, number]) => [((lon - longitude + 540) % 360 - 180) * 111195 * lonScale, (lat - latitude) * 111195];
  let total = 0;
  let closest = Infinity;
  let along = 0;
  for (let i = 1; i < path.length; i++) {
    const [ax, ay] = local(path[i - 1]);
    const [bx, by] = local(path[i]);
    const dx = bx - ax, dy = by - ay;
    const length = Math.hypot(dx, dy);
    if (!length) continue;
    const fraction = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / (length * length)));
    const distance = Math.hypot(ax + fraction * dx, ay + fraction * dy);
    if (distance < closest) {
      closest = distance;
      along = total + length * fraction;
    }
    total += length;
  }
  const end = L.latLng(path[path.length - 1]);
  return {
    remaining: total ? 1 - along / total : 0,
    offRoute: closest > Math.max(45, fix.accuracy * 1.5),
    arrived: fix.accuracy <= 25 && end.distanceTo(L.latLng(fix.position)) <= 25 && (!total || total - along < 40),
  };
}

function getRouteOrigin(forPark: boolean): Promise<[number, number]> {
  return new Promise((resolve, reject) => {
    if (!isLocationContextTrusted()) {
      reject(new Error(messages[getAppLanguage()].mapRouteHttps));
      return;
    }
    if (!foregroundLocation.isAvailable()) {
      reject(new Error(messages[getAppLanguage()].mapDeviceLocationUnavailable));
      return;
    }
    foregroundLocation.getCurrentPosition(
      ({ coords }) => resolve([coords.latitude, coords.longitude]),
      error => reject(new Error(error.code === 1
        ? forPark
          ? messages[getAppLanguage()].mapRouteParkPermission
          : messages[getAppLanguage()].mapRouteMeetupPermission
        : messages[getAppLanguage()].mapRouteGpsUnavailable)),
      { enableHighAccuracy: true, timeout: 12000, maximumAge: 0 },
    );
  });
}

const MAX_CACHED_ADDRESSES = 100;

function FocusFavoritePark({ target }: { target?: Skatepark | null }) {
  const map = useMap();
  useEffect(() => {
    if (target) {
      const zoom = Math.max(map.getZoom(), 15);
      map.invalidateSize({ pan: false, debounceMoveend: true });
      map.setView(visibleMapCameraCenter(map, [target.latitude, target.longitude], zoom), zoom, { animate: false });
    }
  }, [map, target]);
  return null;
}

export default function SkateparkMap({ skateparks, regionalClusters, logbookCounts, onCheckIn, onOpenAddressModal, onOpenDepartureAddress, onBoundsChange, onMovementStart, onRouteActiveChange, pickingPark, onPickPark, selectedPark, hoveredParkId, onHoverPark, onSelectPark, onMapBackgroundTap, countryCode, favoriteMapTarget, addressMapTarget, favoriteError, localParkActions, localMarks, accountFavoriteIds, sessionStops, selectedDNA, onChangeDNA, mobileInspectorHost, onIndoorPriorityChange, desktopDirectoryCollapsed, requestedParkId }: SkateparkMapProps) {
  const { language, text } = useLocale();
  const connectivity = useConnectivityHint();
  const memory = useMapMemory();
  const { user: navigationUser, sessionCheckFailed, sessionEpoch } = useAuth();
  const weatherOwner = !sessionCheckFailed && sessionEpoch !== null ? navigationUser?.id : undefined;
  const weatherEnabled = useWeatherPreference(weatherOwner);
  const owner = navigationOwner(navigationUser?.id);
  const [resumeIntent, setResumeIntent] = useState<NavigationIntent | null>(() => isNativePlatformRuntime() ? null : readNavigationIntent(owner));
  const [resumeFailed, setResumeFailed] = useState(false);
  const [weatherCreditHost, setWeatherCreditHost] = useState<HTMLDivElement | null>(null);
  const [satellite, setSatellite] = useState(false);
  const satelliteAvailable = config.satellite !== null && !isNativePlatformRuntime();
  const satelliteActive = satelliteAvailable && satellite && connectivity !== 'offline';
  const [initialView] = useState(() => {
    if (memory.viewport) return memory.viewport;
    const park = readMapPreferences(owner).publicPark;
    if (park) return { center: [park.latitude, park.longitude] as [number, number], zoom: 15 };
    return countryMapStart(countryCode);
  });
  const [restoredRoute] = useState(() => memory.publicRoute?.result);
  const [userPosition, setUserPosition] = useState<LatLngExpression | null>(null);
  const [locationAccuracy, setLocationAccuracy] = useState<{ position: LatLngExpression; meters: number } | null>(null);
  const selectedParkId = selectedPark?.id;
  const detailedParks = regionalClusters !== undefined ? [] : skateparks;
  const mapParks = selectedPark && !pickingPark && !detailedParks.some(park => park.id === selectedPark.id)
    ? [...detailedParks, selectedPark] : detailedParks;
  const leafletMap = useRef<L.Map>(null);
  const privateMeetupViewport = useRef(false);
  const markPrivateMeetupViewport = useCallback(() => {
    privateMeetupViewport.current = true;
  }, []);
  useLayoutEffect(() => {
    if (selectedParkId !== undefined || favoriteMapTarget || addressMapTarget) {
      privateMeetupViewport.current = false;
    }
  }, [selectedParkId, favoriteMapTarget, addressMapTarget]);
  const locationAvailable = foregroundLocation.isAvailable() && isLocationContextTrusted();
  const [manualOrigin, setManualOrigin] = useState<{ parkId: number; position: [number, number] } | null>(null);
  const selectedOrigin = manualOrigin && manualOrigin.parkId === selectedParkId ? manualOrigin.position : null;
  useEffect(() => { setManualOrigin(null); }, [selectedParkId, pickingPark]);

  function selectManualOrigin(parkId: number, position: [number, number]) {
    const [latitude, longitude] = position;
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude) || Math.abs(latitude) > 90 || Math.abs(longitude) > 180) return;
    setManualOrigin({ parkId, position });
    setRouteError(null);
  }

  function chooseManualOrigin() {
    if (selectedParkId === undefined || !leafletMap.current) return;
    const center = leafletMap.current.getCenter().wrap();
    selectManualOrigin(selectedParkId, [center.lat, center.lng]);
  }

  function chooseDepartureAddress() {
    if (selectedParkId === undefined || pickingPark) return;
    const parkId = selectedParkId;
    onOpenDepartureAddress(parkId, position => {
      selectManualOrigin(parkId, position);
      leafletMap.current?.setView(position, 15, { animate: false });
    });
  }
  const [addressCache, setAddressCache] = useState<Record<string, ParkAddress>>({});
  const [failedAddressKey, setFailedAddressKey] = useState<string | null>(null);
  const [addressAttempt, setAddressAttempt] = useState(0);
  const [mode, setModeState] = useState<ParkRouteMode>(memory.mode);
  function setMode(next: ParkRouteMode) {
    memory.mode = next;
    rememberMapPreferences(owner, { mode: next });
    setModeState(next);
  }
  const [route, setRouteState] = useState<MapRoute | null>(memory.publicRoute);
  const setRoute = useCallback((next: MapRoute | null) => {
    memory.publicRoute = next?.destination && next.meetupFriendId === undefined
      ? { ...next, destination: next.destination, meetupFriendId: undefined }
      : null;
    setRouteState(next);
  }, [memory]);
  const rememberViewport = useCallback((center: [number, number], zoom: number) => {
    if (pickingPark || privateMeetupViewport.current || (route && !route.destination)) return;
    if (!center.every(Number.isFinite) || !Number.isFinite(zoom)) return;
    memory.viewport = { center, zoom };
    if (onIndoorPriorityChange) {
      const point = L.latLng(center).wrap();
      onIndoorPriorityChange(weatherEnabled && shouldPrioritizeIndoor(point.lat, point.lng, weatherOwner));
    }
  }, [memory, pickingPark, route, onIndoorPriorityChange, weatherEnabled, weatherOwner]);

  useEffect(() => {
    if (!onIndoorPriorityChange) return;
    if (!weatherEnabled) { onIndoorPriorityChange(false); return; }
    if (pickingPark) return;
    const refresh = () => {
      if (document.visibilityState === 'hidden') return;
      const center = leafletMap.current?.getCenter().wrap();
      if (center) onIndoorPriorityChange(shouldPrioritizeIndoor(center.lat, center.lng, weatherOwner));
    };
    refresh();
    const timer = window.setInterval(refresh, 60000);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [onIndoorPriorityChange, pickingPark, selectedParkId, weatherEnabled, weatherOwner]);
  const [routeError, setRouteError] = useState<{ detail: string } | 'mapRouteFailed' | null>(null);
  const [routing, setRouting] = useState(false);
  const visibleManualOrigin = selectedPark ? selectedOrigin : route?.manualOrigin;
  const [navigating, setNavigating] = useState(false);
  const capabilities = useCapabilities();
  const liveLocationEnabled = capabilities?.live_location === true;
  const meetupsEnabled = capabilities?.meetups === true;

  const [navigationFix, setNavigationFix] = useState<NavigationFix | null>(null);
  const [navigationMessage, setNavigationMessage] = useState<'' | 'gpsAccuracy' | 'gpsPermission' | 'gpsUnavailable' | 'gpsNearPark' | 'gpsNearMeetup' | 'gpsTrustedHttps' | 'gpsGettingPosition' | 'gpsBackgroundStopped' | 'mapDeviceLocationUnavailable'>('');
  const stopNavigation = useCallback(() => {
    forgetNavigation(owner);
    setResumeIntent(null);
    setResumeFailed(false);
    setNavigating(false);
    setNavigationFix(null);
    setNavigationMessage('');
  }, [owner]);
  const progress = useMemo(() => route && navigationFix ? routeProgress(route.result.path, navigationFix) : null, [route, navigationFix]);

  useEffect(() => {
    if (!navigating || !route || route.manualOrigin || pickingPark) return;
    const native = isNativePlatformRuntime();
    if (native && platformLifecycle.isHidden()) {
      stopNavigation();
      setNavigationMessage('gpsBackgroundStopped');
      return;
    }
    let active = true;
    const stopWatching = foregroundLocation.watchPosition(({ coords }) => {
      if (!active || (native && platformLifecycle.isHidden())) return;
      if (!Number.isFinite(coords.latitude) || Math.abs(coords.latitude) > 90 ||
          !Number.isFinite(coords.longitude) || Math.abs(coords.longitude) > 180 ||
          !Number.isFinite(coords.accuracy) || coords.accuracy < 0 || coords.accuracy > 50) {
        setNavigationFix(null);
        setNavigationMessage('gpsAccuracy');
        return;
      }
      const position: [number, number] = [coords.latitude, coords.longitude];
      setUserPosition(position);
      setLocationAccuracy({ position, meters: coords.accuracy });
      setNavigationFix({ position, accuracy: coords.accuracy });
      setNavigationMessage('');
    }, error => {
      if (!active || (native && platformLifecycle.isHidden())) return;
      setNavigationFix(null);
      if (error.code === 1) {
        forgetNavigation(owner);
        setNavigating(false);
      }
      setNavigationMessage(error.code === 1 ? 'gpsPermission' : 'gpsUnavailable');
    }, { enableHighAccuracy: true, timeout: 15000, maximumAge: 3000 });
    const releaseWatch = () => {
      if (!active) return;
      active = false;
      stopWatching();
    };
    const suspendNavigation = () => {
      if (!active) return;
      releaseWatch();
      stopNavigation();
      setNavigationMessage('gpsBackgroundStopped');
    };
    const unsubscribePageHide = native ? platformLifecycle.onPageHide(suspendNavigation) : () => undefined;
    const unsubscribeVisibility = native ? platformLifecycle.onVisibilityChange(() => {
      if (platformLifecycle.isHidden()) suspendNavigation();
    }) : () => undefined;
    if (native && platformLifecycle.isHidden()) suspendNavigation();
    return () => {
      unsubscribePageHide();
      unsubscribeVisibility();
      releaseWatch();
    };
  }, [navigating, route, pickingPark, stopNavigation, owner]);

  useEffect(() => {
    if (pickingPark) stopNavigation();
  }, [pickingPark, stopNavigation]);

  useEffect(() => {
    if (progress?.arrived) {
      stopNavigation();
      setNavigationMessage(route?.meetupFriendId !== undefined ? 'gpsNearMeetup' : 'gpsNearPark');
    }
  }, [progress, route?.meetupFriendId, stopNavigation]);

  function startNavigation() {
    if (!route || route.manualOrigin) return;
    if (isNativePlatformRuntime() && platformLifecycle.isHidden()) {
      setNavigationMessage('gpsBackgroundStopped');
      return;
    }
    if (!isLocationContextTrusted()) {
      setNavigationMessage('gpsTrustedHttps');
      return;
    }
    if (!foregroundLocation.isAvailable()) {
      setNavigationMessage('mapDeviceLocationUnavailable');
      return;
    }
    setNavigationFix(null);
    setNavigationMessage('gpsGettingPosition');
    if (!isNativePlatformRuntime() && route.destination && route.meetupFriendId === undefined) {
      rememberNavigation(owner, route.destination, route.mode);
    }
    setResumeIntent(null);
    setNavigating(true);
  }
  const routeRequest = useRef<AbortController | null>(null);
  const meetupRouteSignal = useRef<AbortSignal | null>(null);
  const meetupPick: MeetupPickHandler = useRef(null);
  const [cameraRevision, setCameraRevision] = useState(0);
  const isMeetupPlacementActive = useCallback(() => meetupPick.current !== null, []);
  const [meetupParkRequest, setMeetupParkRequest] = useState<MeetupParkRequest | null>(null);
  const cancelRouteRequest = useCallback(() => {
    const pending = routeRequest.current;
    routeRequest.current = null;
    pending?.abort();
  }, []);
  const clearRoute = useCallback(() => {
    meetupRouteSignal.current = null;
    cancelRouteRequest();
    stopNavigation();
    setRoute(null);
    setRouteError(null);
    setRouting(false);
  }, [cancelRouteRequest, stopNavigation, setRoute]);
  // An explicit park selection takes precedence over restored navigation,
  // including while the requested park is still being fetched.
  useLayoutEffect(() => {
    if (requestedParkId != null) clearRoute();
  }, [requestedParkId, clearRoute]);
  const invalidateMeetupDirections = useCallback((signal: AbortSignal) => {
    if (meetupRouteSignal.current === signal) clearRoute();
  }, [clearRoute]);
  useLayoutEffect(() => {
    setRouteError(null);
    setRouting(false);
    return cancelRouteRequest;
  }, [selectedParkId, pickingPark, cancelRouteRequest]);

  async function requestDirections(destination: Skatepark | null, travelMode: ParkRouteMode, load: (start: [number, number], signal: AbortSignal) => Promise<ParkRoute>, meetupSignal?: AbortSignal, meetupFriendId?: number, isMeetupPinCurrent?: () => boolean, explicitOrigin?: [number, number], meetupDestination?: readonly [number, number], meetupParkName?: string | null) {
    if (meetupSignal?.aborted) return false;
    if (getConnectivityHint() === 'offline') throw new Error(text.mapRouteOffline);
    if (destination && (!route || route.destination)) {
      cancelRouteRequest();
      meetupRouteSignal.current = null;
      setRouteError(null);
    } else {
      clearRoute();
    }
    const request = new AbortController();
    routeRequest.current = request;
    meetupRouteSignal.current = meetupSignal ?? null;
    setRouting(true);
    const abort = () => request.abort();
    meetupSignal?.addEventListener('abort', abort, { once: true });
    let routeTimer: number | undefined;
    let timedOut = false;
    try {
      const start = explicitOrigin ?? await getRouteOrigin(destination !== null);
      if (request.signal.aborted || (isMeetupPinCurrent && !isMeetupPinCurrent())) return false;
      if (!Number.isFinite(start[0]) || Math.abs(start[0]) > 90 || !Number.isFinite(start[1]) || Math.abs(start[1]) > 180) {
        throw new Error(text.mapRouteFailed);
      }
      const target = destination ? [destination.latitude, destination.longitude] as const : meetupDestination;
      if (target && !isWithinRouteRadius(start, target)) {
        throw new Error(messages[getAppLanguage()].mapRouteTooFar);
      }
      if (getConnectivityHint() === 'offline') throw new Error(text.mapRouteOffline);
      routeTimer = window.setTimeout(() => {
        timedOut = true;
        request.abort();
      }, 15_000);
      const result = await load(start, request.signal).catch(error => {
        if (!request.signal.aborted && getConnectivityHint() === 'offline') {
          throw new Error(messages[getAppLanguage()].mapRouteOffline);
        }
        throw error;
      });
      if (request.signal.aborted || (isMeetupPinCurrent && !isMeetupPinCurrent())) return false;
      const map = leafletMap.current;
      const returnView = destination && map ? { center: map.getCenter(), zoom: map.getZoom() } : undefined;
      // A manually selected departure is not a measured device location.
      if (!explicitOrigin) setUserPosition(start);
      stopNavigation();
      setRoute({ result, destination, mode: travelMode, meetupFriendId, meetupParkName, manualOrigin: explicitOrigin, returnView });
      onSelectPark(null);
      return true;
    } catch (error) {
      if (routeRequest.current !== request) return false;
      if (timedOut) throw new Error(getConnectivityHint() === 'offline' ? text.mapRouteOffline : destination ? text.mapRouteTimeoutPark : text.mapRouteTimeoutMeetup);
      if (request.signal.aborted) return false;
      throw error;
    } finally {
      window.clearTimeout(routeTimer);
      meetupSignal?.removeEventListener('abort', abort);
      if (routeRequest.current === request) {
        routeRequest.current = null;
        setRouting(false);
      }
    }
  }

  async function calculateRoute() {
    const destination = selectedPark;
    if (!destination || (destination.listing_state ?? 'active') !== 'active' || routing || (!locationAvailable && !selectedOrigin)) return;
    try {
      await requestDirections(destination, mode, (start, signal) => getParkRoute(destination.id, mode, start, signal), undefined, undefined, undefined, selectedOrigin ?? undefined);
    } catch (error) {
      setRouteError(error instanceof Error && error.message ? { detail: error.message } : 'mapRouteFailed');
    }
  }


  async function resumeNavigation(intent: NavigationIntent) {
    if (requestedParkId != null || pickingPark || selectedPark || routing || routeRequest.current || !locationAvailable || connectivity === 'offline') return;
    if (route?.destination?.id === intent.destination.id && route.mode === intent.mode && !route.manualOrigin && route.meetupFriendId === undefined) {
      startNavigation();
      return;
    }
    setResumeFailed(false);
    try {
      const restored = await requestDirections(intent.destination, intent.mode, (start, signal) => getParkRoute(intent.destination.id, intent.mode, start, signal));
      if (!restored) return;
      setMode(intent.mode);
      rememberNavigation(owner, intent.destination, intent.mode);
      setNavigationMessage('gpsGettingPosition');
      setNavigating(true);
    } catch {
      setResumeFailed(true);
    }
  }

  const resumeCallback = useRef(resumeNavigation);
  useLayoutEffect(() => { resumeCallback.current = resumeNavigation; });
  useEffect(() => {
    if (!resumeIntent || requestedParkId != null || pickingPark || selectedParkId !== undefined || !locationAvailable || connectivity === 'offline') return;
    let cancelled = false;
    if (!navigator.permissions) {
      setResumeFailed(true);
      return;
    }
    void navigator.permissions.query({ name: 'geolocation' }).then(permission => {
      if (cancelled) return;
      if (permission.state === 'granted') void resumeCallback.current(resumeIntent);
      else setResumeFailed(true);
    }).catch(() => { if (!cancelled) setResumeFailed(true); });
    return () => { cancelled = true; };
  }, [resumeIntent, requestedParkId, pickingPark, selectedParkId, locationAvailable, connectivity]);

  const selectedLatitude = selectedPark?.latitude;
  const selectedLongitude = selectedPark?.longitude;
  const addressKey = selectedParkId === undefined ? undefined : `${selectedParkId}:${selectedLatitude}:${selectedLongitude}`;
  const address = addressKey === undefined ? undefined : addressCache[addressKey];
  const addressFailed = addressKey !== undefined && failedAddressKey === addressKey;
  useEffect(() => {
    if (addressKey === undefined || selectedLatitude === undefined || selectedLongitude === undefined || address !== undefined) return;
    if (connectivity === 'offline') return;
    const request = new AbortController();
    setFailedAddressKey(null);
    void reverseParkAddress(selectedLatitude, selectedLongitude, request.signal)
      .catch(() => null)
      .then(value => {
        if (request.signal.aborted) return;
        if (!value) {
          setFailedAddressKey(addressKey);
          return;
        }
        setAddressCache(previous => Object.fromEntries([...Object.entries(previous), [addressKey, value]].slice(-MAX_CACHED_ADDRESSES)));
      });
    return () => request.abort();
  }, [address, addressKey, selectedLatitude, selectedLongitude, addressAttempt, connectivity]);

  function dismissRoute() {
    const view = route?.returnView;
    clearRoute();
    if (view) leafletMap.current?.setView(view.center, view.zoom, { animate: false });
  }

  const pushEstimate = useMemo(() => {
    if (!selectedPark || !userPosition) return null;
    const origin = L.latLng(userPosition);
    return estimatePush({ latitude: origin.lat, longitude: origin.lng }, selectedPark);
  }, [selectedPark, userPosition]);
  const externalDirections = selectedPark ? externalParkDirections(selectedPark) : null;
  const routeExternalDirections = route?.destination ? externalParkDirections(route.destination) : null;

  const remainingFraction = progress && !progress.offRoute ? progress.remaining : 1;
  const remainingDistance = route ? route.result.distance_m * remainingFraction : 0;
  const remainingSeconds = route ? route.result.duration_s * remainingFraction : 0;
  const distanceLabel = remainingDistance < 1000
    ? new Intl.NumberFormat(language, { style: 'unit', unit: 'meter', maximumFractionDigits: 0 }).format(remainingDistance)
    : new Intl.NumberFormat(language, { style: 'unit', unit: 'kilometer', minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(remainingDistance / 1000);
  const minutes = Math.max(1, Math.round(remainingSeconds / 60));
  const hours = Math.floor(minutes / 60);
  const minuteRemainder = minutes % 60;
  const durationLabel = hours === 0
    ? new Intl.NumberFormat(language, { style: 'unit', unit: 'minute' }).format(minutes)
    : (minuteRemainder === 0 ? text.mapDurationHours : text.mapDurationHoursMinutes)
      .replace('{hours}', () => hours.toLocaleString(language))
      .replace('{minutes}', () => minuteRemainder.toLocaleString(language, { minimumIntegerDigits: language === 'fr' ? 2 : 1 }));
  const estimatedDurationLabel = text.mapEstimatedTime.replace('{time}', () => durationLabel);
  const routeModeLabel = route?.mode === 'walking' ? text.mapSkate : text.mapCycling;
  const summaryLabel = `${estimatedDurationLabel} · ${distanceLabel}`;
  const routeName = route?.destination ? formatParkName(route.destination.name) : route?.meetupParkName ? text.meetupListedPark.replace('{park}', () => route.meetupParkName ?? '') : text.meetupCustomPoint;
  const resumeName = resumeIntent ? formatParkName(resumeIntent.destination.name) : '';
  const liveLabel = navigationMessage ? text[navigationMessage] : (progress?.offRoute ? text.mapOffRoute : '');
  const liveWarning = progress?.offRoute || navigationMessage === 'gpsPermission' || navigationMessage === 'gpsUnavailable' || navigationMessage === 'gpsTrustedHttps' || navigationMessage === 'gpsBackgroundStopped' || navigationMessage === 'mapDeviceLocationUnavailable';
  const showNavigationAction = (locationAvailable && !route?.manualOrigin) || navigating;
  const renderInspector = (content: ReactNode) => mobileInspectorHost === undefined ? content : mobileInspectorHost ? createPortal(content, mobileInspectorHost) : null;
  const markerActions = useRef({ onSelectPark, onHoverPark, meetupsEnabled, pickingPark });
  useLayoutEffect(() => {
    markerActions.current = { onSelectPark, onHoverPark, meetupsEnabled, pickingPark };
  }, [onSelectPark, onHoverPark, meetupsEnabled, pickingPark]);
  const selectMarkerPark = useCallback((park: Skatepark) => {
    const actions = markerActions.current;
    if (actions.pickingPark) return;
    if (actions.meetupsEnabled && meetupPick.current) meetupPick.current(park.latitude, park.longitude);
    else actions.onSelectPark(park);
  }, [meetupPick]);
  const hoverMarkerPark = useCallback((id: number | null) => {
    const actions = markerActions.current;
    if ((id === null || !actions.pickingPark) && supportsMapHover()) actions.onHoverPark?.(id);
  }, []);
  const accuracyLabel = userPosition && locationAccuracy?.position === userPosition
    ? `${text.mapEstimatedAccuracy}: ${new Intl.NumberFormat(language, { style: 'unit', unit: locationAccuracy.meters >= 1000 ? 'kilometer' : 'meter', maximumFractionDigits: 1 }).format(locationAccuracy.meters >= 1000 ? locationAccuracy.meters / 1000 : locationAccuracy.meters)}`
    : undefined;
  const routeActive = route !== null && route !== undefined;
  useLayoutEffect(() => {
    onRouteActiveChange?.(routeActive);
  }, [routeActive, onRouteActiveChange]);

  return (
    <div className="ds-split relative flex h-full w-full">
      <MapContainer ref={leafletMap} attributionControl={false} zoomControl={false} center={initialView.center} zoom={initialView.zoom} scrollWheelZoom={true} className="dreamer-black-map z-0">
        <OpenStreetMapTiles satellite={satelliteActive} mobileAttribution />
        {onMapBackgroundTap && !pickingPark && !routeActive && <MapBackgroundTap onTap={() => { if (!meetupPick.current) onMapBackgroundTap(); }} />}

        <ViewportObserver onChange={onBoundsChange} onStart={onMovementStart} onView={rememberViewport} />
        <FocusFavoritePark target={favoriteMapTarget} />
        <FocusAddress target={addressMapTarget} />
        <CenterSelectedPark directoryCollapsed={desktopDirectoryCollapsed} latitude={pickingPark ? undefined : selectedPark?.latitude} longitude={pickingPark ? undefined : selectedPark?.longitude} />
      {pickingPark && <ParkLocationPicker onPick={onPickPark} />}
        <MapControls onOpenAddressModal={onOpenAddressModal} satelliteActive={satelliteActive} satelliteDisabled={connectivity === 'offline'} onToggleSatellite={satelliteAvailable ? () => setSatellite(value => !value) : undefined} cameraSuspended={pickingPark || routeActive || routing || requestedParkId != null || selectedParkId !== undefined || Boolean(resumeIntent)} cameraRevision={cameraRevision} isPlacementActive={isMeetupPlacementActive} accuracyLabel={accuracyLabel} setUserPosition={(position, accuracy) => {
          setUserPosition(position);
          setLocationAccuracy(position && Number.isFinite(accuracy) && accuracy >= 0 ? { position, meters: accuracy } : null);
        }}>
          {meetupsEnabled && !pickingPark && <MeetupSpots pickHandler={meetupPick} onBeginPick={() => { setCameraRevision(previous => previous + 1); onSelectPark(null); }}
            parkRequest={meetupParkRequest} onParkRequestHandled={() => setMeetupParkRequest(null)} routeActive={routeActive}
            onPrivateViewport={markPrivateMeetupViewport}
            onInvalidateDirections={invalidateMeetupDirections}
            onDirections={(friendId, pin, pinExpiresAt, travelMode, signal, isPinCurrent, target, explicitOrigin, parkName) => requestDirections(null, travelMode, (start, requestSignal) => getMeetupRoute(friendId, pin, pinExpiresAt, travelMode, start, requestSignal), signal, friendId, isPinCurrent, explicitOrigin, target, parkName)} />}
        </MapControls>

        {userPosition && locationAccuracy?.position === userPosition && <LocationAccuracyCircle position={userPosition} meters={locationAccuracy.meters} />}
        {userPosition && <Marker position={userPosition} icon={userLocationIcon} title={accuracyLabel ? `${text.mapLocationLastFix}: ${accuracyLabel}` : text.mapLocationLastFix} alt={accuracyLabel ? `${text.mapLocationLastFix}: ${accuracyLabel}` : text.mapLocationLastFix}>
          <Tooltip direction="top">{text.mapLocationLastFix}{accuracyLabel && <span className="block tabular-nums">{accuracyLabel}</span>}</Tooltip>
        </Marker>}
        {!pickingPark && !routeActive && connectivity !== 'offline' && regionalClusters && <RegionalParkMarkers clusters={regionalClusters} />}
        <ParkMarkerGroups parks={mapParks} selectedId={selectedParkId} hoveredId={hoveredParkId} disabled={pickingPark} renderPark={(park, displayPosition) => (
          <ParkMarker
            key={park.id}
            park={park}
            displayPosition={displayPosition}
            selected={selectedParkId === park.id}
            hovered={hoveredParkId === park.id}
            saved={localMarks?.[park.id]?.saved === true || accountFavoriteIds?.has(park.id) === true}
            skated={Boolean(localMarks?.[park.id]?.skatedOn)}
            savedLabel={text.skateSaved}
            skatedLabel={text.skateSkated}
            onSelect={selectMarkerPark}
            onHover={hoverMarkerPark}
          />
        )} />
        {visibleManualOrigin && !pickingPark && <CircleMarker center={visibleManualOrigin} radius={8} pathOptions={{ color: 'var(--ds-status-warning)', fillColor: 'var(--ds-status-warning-bg)', weight: 3, fillOpacity: 0.9 }}>
          <Tooltip permanent direction="top">{text.mapSelectedOrigin}</Tooltip>
        </CircleMarker>}
        {sessionStops && sessionStops.length > 0 && !pickingPark && <SessionMapLayer stops={sessionStops} />}
        {route && !pickingPark && <RouteLine route={route.result} restored={route.result === restoredRoute} />}
      {navigating && !pickingPark && <FollowPosition fix={navigationFix} />}
      {liveLocationEnabled && <LiveLocationMarkers />}
      </MapContainer>

      {resumeIntent && requestedParkId == null && !route && !selectedPark && !pickingPark && (
        <section aria-label={text.mapResumeNavigationTitle} className="ds-map-route-summary absolute inset-x-3 z-10 space-y-2.5 rounded-xl border border-border bg-surface-overlay p-3 shadow-lg sm:left-auto sm:right-3 sm:w-[min(22rem,calc(100%-1.5rem))]">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-semibold text-ink" title={resumeName}>{resumeName}</p>
              <p role="status" className="mt-0.5 text-xs text-ink-muted">{connectivity === 'offline' ? text.mapRouteOffline : routing ? text.mapResumingNavigation : resumeFailed ? text.mapResumeNavigationHelp : !locationAvailable ? text.mapDeviceLocationUnavailable : text.mapPreviousNavigation}</p>
            </div>
            <button type="button" className="ds-btn ds-btn-icon ds-btn-ghost shrink-0" aria-label={text.homeCancel} title={text.homeCancel} onClick={clearRoute}><XMarkIcon className="size-4" aria-hidden="true" /></button>
          </div>
          <button type="button" className="ds-btn ds-btn-primary w-full" disabled={routing || !locationAvailable || connectivity === 'offline'} onClick={() => { void resumeNavigation(resumeIntent); }}><ArrowRightIcon className="size-4 shrink-0" aria-hidden="true" />{text.mapResumeAction}</button>
        </section>
      )}
      {route && !pickingPark && (
      <div aria-label={text.routeSummary} role="region" className="ds-map-route-summary absolute inset-x-3 z-10 space-y-2.5 rounded-xl border border-border bg-surface-overlay p-3 shadow-lg sm:left-auto sm:right-3 sm:w-[min(22rem,calc(100%-1.5rem))]">
        <div className="min-w-0">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-semibold text-ink" title={routeName}>{routeName}</p>
              <p className="mt-0.5 flex flex-wrap items-baseline gap-x-1.5 text-xs tabular-nums text-ink-muted">
                <span className="sr-only">{navigating ? text.mapRemaining.replace('{summary}', () => summaryLabel) : summaryLabel} · {route.mode === 'walking' ? text.mapSkateEstimate : routeModeLabel}{route.mode === 'walking' ? `. ${text.mapSkateRouteWarning}` : ''}</span>
                <span aria-hidden="true" className="text-sm font-semibold text-ink" title={estimatedDurationLabel}>{durationLabel}</span>
                <span aria-hidden="true" className="whitespace-nowrap">· {distanceLabel}</span>
                <span aria-hidden="true" className="whitespace-nowrap" title={route.mode === 'walking' ? text.mapSkateRouteWarning : undefined}>· {routeModeLabel}</span>
              </p>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              {route.meetupFriendId !== undefined && <span className="grid size-[var(--ds-button-size)] shrink-0 place-items-center"><InfoHint warning={!route.meetupParkName} message={`${route.meetupParkName ? text.meetupParkSafetyNote : text.meetupCustomWarning}\n\n${text.meetupFixedDestination}`} /></span>}
              <button type="button" className="ds-btn ds-btn-icon ds-btn-ghost shrink-0" aria-label={text.mapClearRoute} title={text.mapClearRoute} onClick={dismissRoute}><XMarkIcon className="size-4" aria-hidden="true" /></button>
            </div>
          </div>
          <p role="status" className={liveLabel ? `mt-1 text-xs ${liveWarning ? 'text-danger' : 'text-ink-muted'}` : 'sr-only'}>{liveLabel}</p>
          {route.meetupFriendId !== undefined && !route.meetupParkName && <p className="mt-1 text-xs font-medium text-danger">{text.infoUnverifiedPoint}</p>}
          {route.manualOrigin ? <p className="mt-1 text-xs text-ink-muted">{text.mapManualRoutePreview}</p> : !locationAvailable && <p className="mt-1 text-xs text-ink-muted">{text.mapRoutePreviewOnly}</p>}
          {connectivity === 'offline' && route.destination && <p className="mt-1 text-xs text-ink-muted">{text.mapExistingRouteOffline}</p>}
        </div>
        {(showNavigationAction || routeExternalDirections) && <div className="flex items-center gap-2">
          {showNavigationAction && <button type="button" className={`ds-btn min-w-0 flex-1 gap-1.5 whitespace-normal px-2 text-xs ${navigating ? 'ds-btn-danger' : 'ds-btn-primary'}`} onClick={navigating ? stopNavigation : startNavigation}>{navigating ? <StopIcon className="size-4 shrink-0" aria-hidden="true" /> : <ArrowRightIcon className="size-4 shrink-0" aria-hidden="true" />}{navigating ? text.mapStopNavigation : text.mapStartNavigation}</button>}
          {routeExternalDirections && <a className={`ds-btn ds-btn-secondary gap-1.5 whitespace-nowrap px-2 text-xs ${showNavigationAction ? 'shrink-0' : 'flex-1'}`} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer" aria-label={text.skateExternalDirections.replace('{provider}', routeExternalDirections.provider)} href={routeExternalDirections.href}>{routeExternalDirections.provider}<ArrowUpRightIcon className="size-4 shrink-0" aria-hidden="true" /></a>}
        </div>}
      </div>
    )}

    {selectedPark && !pickingPark && !routeActive && renderInspector(
      <aside aria-labelledby="selected-park-title" className="ds-map-inspector ds-park-card">
        <div className="ds-park-summary">
        <div className="ds-park-card-heading">
          <div className="min-w-0 flex-1">
            <h2 id="selected-park-title" tabIndex={-1} className="ds-h2 ds-park-card-title">{formatParkName(selectedPark.name)}</h2>
            <p className="ds-park-card-meta ds-meta mt-1">{[address?.locality || selectedPark.country_code, selectedPark.status === 'verified' ? text.mapVerifiedPark : text.mapAwaitingReview].filter(Boolean).join(' · ')}</p>
          </div>
          {mobileInspectorHost === undefined && <button type="button" onClick={() => onSelectPark(null)} aria-label={text.closeParkDetails} className="ds-btn ds-btn-icon ds-btn-ghost shrink-0"><XMarkIcon aria-hidden="true" className="size-4" /></button>}
        </div>
        {favoriteError && <p role="alert" className="ds-meta text-danger">{favoriteError}</p>}
      {selectedPark.listing_state === 'closed' && <p role="status" className="ds-alert">{text.parkListingClosed}</p>}
      {selectedPark.listing_state === 'duplicate' && <p role="status" className="ds-alert">{text.parkListingDuplicate}</p>}

        <FeatureErrorBoundary resetKey={selectedPark.id} label={text.parkSkateConditions}>
          <ParkSkateConditions park={selectedPark} indoor={selectedDNA?.indoor ?? (selectedPark.official_attributes?.environment === 'indoor' ? true : undefined)} hasLights={selectedDNA?.hasLights ?? selectedPark.official_attributes?.lighting ?? undefined} creditHost={weatherCreditHost} />
        </FeatureErrorBoundary>
        {pushEstimate && <div className="flex items-center justify-between gap-2"><p className="text-sm tabular-nums">{text.skatePushEstimate.replace('{minutes}', pushEstimate.minutes.toLocaleString(language)).replace('{distance}', new Intl.NumberFormat(language, { style: 'unit', unit: 'kilometer', maximumFractionDigits: 1 }).format(pushEstimate.distanceKm))}</p><InfoHint message={text.skatePushExplanation} /></div>}
        <div className="ds-park-routing">
          <button type="button" className="ds-btn ds-btn-primary ds-park-card-directions min-w-0" aria-describedby="park-directions-note" disabled={(selectedPark.listing_state ?? 'active') !== 'active' || routing || (!locationAvailable && !selectedOrigin)} onClick={() => void calculateRoute()}>
            <ArrowRightIcon className="size-4 shrink-0" aria-hidden="true" />{routing ? text.calculatingRoute : text.parkDirections}
          </button>
          <div className="ds-park-mode-row">
            <div className="flex min-w-0 items-center gap-1"><span id="park-route-mode" className="ds-label">{text.mapTravelMode}</span><InfoHint warning={mode === 'walking'} descriptionId="park-route-mode-note" message={text.mapSkateRouteWarning} /></div>
            <SegmentedControl<ParkRouteMode> labelId="park-route-mode" descriptionId="park-route-mode-note" value={mode} disabled={routing} onChange={setMode} options={[{ value: 'walking', label: text.mapSkate }, { value: 'cycling', label: text.mapCycling }]} />
          </div>
          <div className="ds-park-routing-links">
            <div className="flex min-w-0 items-start gap-1">
            <ParkDetailSection key={`departure-${selectedPark.id}`} panelId="departure" title={text.mapManualOrigin} initiallyOpen={!locationAvailable}>
              {close => <div className="mt-2 space-y-2">
                <p className="ds-meta">{text.mapManualOriginHelp}</p>
                <div className="flex flex-wrap gap-2">
                  <button type="button" className="ds-btn ds-btn-secondary" disabled={routing} onClick={() => { close(); chooseManualOrigin(); }}>{text.mapUseCenterOrigin}</button>
                  <button type="button" className="ds-btn ds-btn-secondary" disabled={routing} onClick={() => { close(); chooseDepartureAddress(); }}>{text.findByAddress}</button>
                  {locationAvailable && selectedOrigin && <button type="button" className="ds-btn ds-btn-secondary" disabled={routing} onClick={() => { setManualOrigin(null); setRouteError(null); }}>{text.mapUseGpsOrigin}</button>}
                </div>
              </div>}
            </ParkDetailSection>
            <InfoHint descriptionId="park-directions-note" message={selectedOrigin ? text.mapManualDirectionsPrivacy : text.mapDirectionsPrivacy} />
            </div>
            {(selectedPark.listing_state ?? 'active') === 'active' && externalDirections && <a className="ds-park-text-action justify-self-end" href={externalDirections.href} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer" aria-label={externalDirections.provider} title={externalDirections.provider}>
              {externalDirections.provider}<ArrowUpRightIcon aria-hidden="true" className="size-3.5 shrink-0" />
            </a>}
            {selectedOrigin && <p role="status" className="ds-meta col-span-full tabular-nums">{text.mapSelectedOrigin}: {selectedOrigin.map(value => value.toLocaleString(language, { minimumFractionDigits: 5, maximumFractionDigits: 5, useGrouping: false })).join(' · ')}</p>}
          </div>
          {routeError && <p role="alert" className="ds-alert mt-2">{typeof routeError === 'string' ? text[routeError] : routeError.detail}</p>}
        </div>
        <FeatureErrorBoundary resetKey={selectedPark.id} label={text.parkPersonalActions}>
          {localParkActions?.(meetupsEnabled && (selectedPark.listing_state ?? 'active') === 'active' && <button type="button" className="ds-park-action-tile" disabled={connectivity === 'offline'} onClick={() => setMeetupParkRequest({ point: [selectedPark.latitude, selectedPark.longitude] })}><UserGroupIcon className="size-4 shrink-0" aria-hidden="true" /><span>{text.meetupPins}</span></button>)}
        </FeatureErrorBoundary>
        <div className="grid gap-1 py-1">
          <button type="button" disabled={(selectedPark.listing_state ?? 'active') !== 'active' || !locationAvailable || connectivity === 'offline'} aria-describedby={!locationAvailable || connectivity === 'offline' ? 'park-checkin-note' : undefined} onClick={() => onCheckIn(selectedPark)} className="ds-btn ds-btn-secondary w-full"><CheckBadgeIcon className="size-4 shrink-0" aria-hidden="true" />{text.mapCheckIn}</button>
          {(!locationAvailable || connectivity === 'offline') && <p id="park-checkin-note" className="ds-meta">{!isLocationContextTrusted() ? text.checkInHttps : !locationAvailable ? text.checkInBrowserUnavailable : text.checkInServerUnavailable}</p>}
        </div>
        {connectivity === 'offline' && <p className="ds-meta">{text.mapRouteOffline}</p>}
        </div>
        <div className="ds-park-secondary-details">
        {selectedPark.status === 'verified' && <FeatureErrorBoundary resetKey={selectedPark.id} label={text.communityConditions}>
          <ParkCommunityConditions parkId={selectedPark.id} />
        </FeatureErrorBoundary>}
        {onChangeDNA && <FeatureErrorBoundary resetKey={selectedPark.id} label={text.skateDNA}>
          <SpotDNADetails value={selectedDNA ?? {}} onChange={onChangeDNA} officialAttributes={selectedPark.official_attributes} />
        </FeatureErrorBoundary>}

        <ParkDetailSection key={`options-${selectedPark.id}`} panelId="more-options" title={text.mapMoreOptions} className="ds-park-card-options">
          {() => <>
        <div className="mt-2 space-y-1">
          <p role="status" className="ds-body-text wrap-break-word text-ink-muted">{address?.displayName ?? (connectivity === 'offline' ? text.mapAddressOffline : addressFailed ? text.mapAddressUnavailable : text.lookingUpAddress)}</p>
          {address === undefined && addressFailed && connectivity !== 'offline' && <button type="button" className="ds-btn ds-btn-secondary" onClick={() => setAddressAttempt(value => value + 1)}>{text.retry}</button>}
        </div>
        {(logbookCounts[selectedPark.id] ?? 0) > 0 && <p className="ds-meta mt-1 tabular-nums">{(logbookCounts[selectedPark.id] === 1 ? text.mapVisitCountOne : text.mapVisitCountMany).replace('{count}', () => logbookCounts[selectedPark.id].toLocaleString(language))}</p>}
          {selectedPark.status === 'verified' && <ParkCorrectionAction key={selectedPark.id} parkId={selectedPark.id} />}
          <h3 className="ds-label mt-3">{text.mapCoordinates}</h3>
          <dl className="mt-2 grid grid-cols-2 gap-ds-4">
            <div><dt className="ds-label">{text.mapLatitude}</dt><dd className="ds-mono ds-meta wrap-anywhere tabular-nums">{selectedPark.latitude}</dd></div>
            <div><dt className="ds-label">{text.mapLongitude}</dt><dd className="ds-mono ds-meta wrap-anywhere tabular-nums">{selectedPark.longitude}</dd></div>
          </dl>
          </>}
        </ParkDetailSection>
        </div>
        <div ref={setWeatherCreditHost} className="ds-park-credit-footer" />
      </aside>
    )}
  </div>
  );
}
