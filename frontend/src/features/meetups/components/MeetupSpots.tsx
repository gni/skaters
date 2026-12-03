import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { Marker, Tooltip, useMap } from 'react-leaflet';
import { Link } from 'react-router-dom';
import L from 'leaflet';
import { UserGroupIcon } from '@heroicons/react/24/solid';
import { ArrowRightIcon, ChevronRightIcon, MapPinIcon, PencilSquareIcon, TrashIcon, XMarkIcon } from '@heroicons/react/24/outline';
import { mapMarkerIcon } from '@/shared/ui/mapMarkerIcon';
import { InfoHint } from '@/shared/ui/InfoHint';
import { SegmentedControl } from '@/shared/ui/SegmentedControl';
import { SearchField } from '@/shared/ui/SearchField';
import { ConfirmationDialog } from '@/shared/ui/ConfirmationDialog';
import { ToastNotice } from '@/shared/ui/ToastRegion';
import { useLocale } from '@/shared/i18n/locale';
import { firstGrapheme } from '@/shared/utils/unicode';
import { isComposingKey } from '@/shared/utils/keyboard';
import { ApiError, captureSessionGeneration, getSessionGeneration, rateLimitedErrorMessage } from '@/shared/api/client';
import { foregroundLocation, isLocationContextTrusted, useConnectivityHint } from '@/shared/platform';
import { NativeBackPriority, useNativeBackHandler } from '@/shared/platform/native/back';
import { FriendPagesButton } from '@/features/friends';
import { useAuth } from '@/features/auth';
import type { ParkRouteMode } from '@/features/skateparks';
import { listedMeetupParkName, type ActiveMeetupSpot, type MeetupRouteTarget } from '../api';
import { matchingMeetupPin, meetupPinKey, sameMeetupPin, useActiveMeetups, type MeetupPoint } from '../useActiveMeetups';
import { meetupNoticeKey, pruneMeetupDismissals, readMeetupDismissals, writeMeetupDismissals } from '../meetupResume';

function markerIcon(kind: 'own' | 'friend') {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', '18');
  svg.setAttribute('height', '18');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', kind === 'own' ? 'M5 12l4 4L19 6' : 'M19 10c0 5-7 11-7 11S5 15 5 10a7 7 0 1 1 14 0Z M12 7a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z');
  svg.append(path);
  const marker = document.createElement('span');
  marker.setAttribute('aria-hidden', 'true');
  marker.append(svg);
  return mapMarkerIcon(marker, { className: `workspace-meetup-pin workspace-meetup-pin--${kind}`, iconSize: [32, 32], iconAnchor: [16, 16] });
}
const ownIcon = markerIcon('own');
const friendIcon = markerIcon('friend');


type MeetupDirections = (friendId: number, pin: MeetupRouteTarget, pinExpiresAt: string, mode: ParkRouteMode, signal: AbortSignal, isPinCurrent: () => boolean, target: MeetupPoint, explicitOrigin: MeetupPoint | undefined, parkName: string | null) => Promise<boolean>;
export type MeetupPickHandler = RefObject<((latitude: number, longitude: number) => void) | null>;
export type MeetupParkRequest = { point: MeetupPoint };
type FriendTarget = { id: number; name: string };
type Draft = { friend: FriendTarget; point: MeetupPoint | null; acceptPinExpiresAt?: string };
type FailedDraft = Draft & { expiresAt: number };
const DRAFT_TTL_MS = 15 * 60 * 1000;
type PanelMode = 'all' | 'park' | 'detail' | null;
type MeetupSpotsProps = {
  pickHandler: MeetupPickHandler;
  onBeginPick: () => void;
  onDirections: MeetupDirections;
  onInvalidateDirections: (signal: AbortSignal) => void;
  parkRequest: MeetupParkRequest | null;
  onParkRequestHandled: () => void;
  routeActive: boolean;
  onPrivateViewport: () => void;
};

export default function MeetupSpots(props: MeetupSpotsProps) {
  const { user, sessionEpoch, sessionCheckFailed } = useAuth();
  if (!user || user.is_youth || sessionCheckFailed || sessionEpoch === null || sessionEpoch !== getSessionGeneration()) return null;
  return <AuthorizedMeetupSpots key={`${user.id}:${sessionEpoch}`} userId={user.id} {...props} />;
}

function AuthorizedMeetupSpots({ userId, pickHandler, onBeginPick, onDirections, onInvalidateDirections, parkRequest, onParkRequestHandled, routeActive, onPrivateViewport }: MeetupSpotsProps & { userId: number }) {
  const map = useMap();
  const { friendsData, friendsLoading, hasMoreFriends } = useAuth();
  const { language, text } = useLocale();
  const { spots, now, busy, isPending, isError, isFetching, error, available, save, discardFriend, isCurrent, isAgreed, refresh } = useActiveMeetups(userId);
  const connectivity = useConnectivityHint();
  const offline = connectivity === 'offline';
  const locationAvailable = foregroundLocation.isAvailable() && isLocationContextTrusted();
  const [panelMode, setPanelMode] = useState<PanelMode>(null);
  const [parkPoint, setParkPoint] = useState<MeetupPoint | null>(null);
  const [placement, setPlacement] = useState<FriendTarget | null>(null);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [focusRevision, setFocusRevision] = useState(0);
  const focusRequested = useRef(false);
  const [search, setSearch] = useState('');
  const [dismissed, setDismissed] = useState(() => readMeetupDismissals(userId));
  const [mode, setMode] = useState<ParkRouteMode>('walking');
  const [manualOrigin, setManualOrigin] = useState<MeetupPoint | null>(null);
  const [directionsBusy, setDirectionsBusy] = useState<string | null>(null);
  const [confirmSpot, setConfirmSpot] = useState<ActiveMeetupSpot | null>(null);
  const [failedDraft, setFailedDraft] = useState<FailedDraft | null>(null);
  const [notice, setNotice] = useState<{ id: number; kind: 'success' | 'error'; message: string } | null>(null);
  const noticeId = useRef(0);
  const mounted = useRef(true);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  const routedPin = useRef<{ spot: ActiveMeetupSpot; request: AbortController } | null>(null);
  const directionsRequest = useRef<AbortController | null>(null);
  const consumedParkRequest = useRef<MeetupParkRequest | null>(null);
  const previousFriends = useRef(friendsData);
  const host = map.getContainer().closest<HTMLElement>('.ds-map-workspace') ?? map.getContainer().parentElement;
  const friends = friendsData?.accepted ?? [];
  const activeFriendIds = new Set(spots.map(spot => spot.friend_id));
  const proposalFriends = panelMode === 'all' ? friends.filter(({ friend }) => !activeFriendIds.has(friend.id)) : friends;
  const showFriendPicker = panelMode === 'park' || (panelMode === 'all' && (friendsLoading || !friendsData || hasMoreFriends || proposalFriends.length > 0 || friends.length === 0));
  const searchTerm = search.trim().replace(/^@/, '').toLocaleLowerCase(language);
  const matchingFriends = proposalFriends.filter(({ friend }) => !searchTerm || (friend.profile.username ?? '').toLocaleLowerCase(language).includes(searchTerm));
  const selected = spots.find(spot => meetupPinKey(spot) === selectedKey);
  const ownProposal = (spot: ActiveMeetupSpot) => spots.find(peer => peer.friend_id === spot.friend_id && peer.owner_id === userId);
  const notificationKey = (spot: ActiveMeetupSpot) => meetupNoticeKey(spot, matchingMeetupPin(spot, spots));
  const incoming = spots.filter(spot => {
    if (spot.owner_id === userId || (dismissed[notificationKey(spot)] ?? 0) > Date.now()) return false;
    const own = ownProposal(spot);
    return Boolean(matchingMeetupPin(spot, spots)) || !own || Date.parse(spot.expires_at) >= Date.parse(own.expires_at);
  }).sort((a, b) => Date.parse(b.expires_at) - Date.parse(a.expires_at))[0];
  const displaySpots = spots.filter(spot => spot.owner_id === userId || !matchingMeetupPin(spot, spots));
  const meetupCount = activeFriendIds.size;
  const blocked = busy || directionsBusy !== null || offline;

  function friendName(username: string | null | undefined) {
    return username ? `@${username.replace(/^@/, '')}` : text.meetupUnknownFriend;
  }
  function targetFor(spot: ActiveMeetupSpot): FriendTarget {
    return { id: spot.friend_id, name: friendName(spot.friend_username) };
  }
  function labelFor(spot: ActiveMeetupSpot) {
    const label = matchingMeetupPin(spot, spots) ? text.meetupAgreedWith : spot.owner_id === userId ? text.meetupOwnForFriend : text.meetupFriendPin;
    return label.replace('{friend}', () => friendName(spot.friend_username));
  }
  function incomingLabel(spot: ActiveMeetupSpot) {
    const label = matchingMeetupPin(spot, spots) ? text.meetupAgreedWith : ownProposal(spot) ? text.meetupChangeIncoming : text.meetupIncoming;
    return label.replace('{friend}', () => friendName(spot.friend_username));
  }
  function destinationLabel(spot: ActiveMeetupSpot) {
    const name = listedMeetupParkName(spot);
    return name ? text.meetupListedPark.replace('{park}', () => name) : text.meetupCustomPoint;
  }
  function destinationNotice(spot: ActiveMeetupSpot) {
    const listed = listedMeetupParkName(spot) !== null;
    return <div className="min-w-0">
      <div className="flex items-center justify-between gap-1">
        <p className={`min-w-0 text-sm font-medium wrap-break-word ${listed ? 'text-ink' : 'text-danger'}`}>{destinationLabel(spot)}</p>
        <InfoHint warning={!listed} message={listed ? text.meetupParkSafetyNote : text.meetupCustomWarning} />
      </div>
      {!matchingMeetupPin(spot, spots) && <p className="text-xs font-medium text-ink">{spot.owner_id === userId ? text.meetupWaitingForAcceptance : text.meetupReviewProposal}</p>}
    </div>;
  }
  function expiryFor(spot: ActiveMeetupSpot, compact = false) {
    const peer = matchingMeetupPin(spot, spots);
    const expiry = Math.min(Date.parse(spot.expires_at), peer ? Date.parse(peer.expires_at) : Infinity);
    const minutes = Math.max(0, Math.ceil((expiry - Math.max(now, Date.now())) / 60000));
    return (compact ? text.meetupMinutesLeft : text.meetupExpiresIn).replace('{minutes}', minutes.toLocaleString(language));
  }
  function notify(kind: 'success' | 'error', message: string) {
    if (mounted.current) setNotice({ id: ++noticeId.current, kind, message });
  }

  const invalidateDirections = useCallback(() => {
    const active = routedPin.current;
    if (!active) return;
    routedPin.current = null;
    active.request.abort();
    onInvalidateDirections(active.request.signal);
  }, [onInvalidateDirections]);

  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; invalidateDirections(); };
  }, [invalidateDirections]);
  useLayoutEffect(() => {
    const active = routedPin.current;
    if (active && (offline || !isAgreed(active.spot) || !spots.some(spot => sameMeetupPin(spot, active.spot)))) {
      invalidateDirections();
      if (routeActive) setNotice({ id: ++noticeId.current, kind: 'error', message: text.meetupRouteAgreementLost });
    }
    if (confirmSpot && (offline || !isAgreed(confirmSpot))) setConfirmSpot(null);
  }, [spots, offline, isAgreed, invalidateDirections, confirmSpot, routeActive, text.meetupRouteAgreementLost]);

  useEffect(() => {
    if (previousFriends.current === friendsData) return;
    previousFriends.current = friendsData;
    refresh();
  }, [friendsData, refresh]);

  useEffect(() => {
    setDismissed(previous => {
      const next = pruneMeetupDismissals(previous);
      return Object.keys(next).length === Object.keys(previous).length ? previous : next;
    });
  }, [now]);

  useEffect(() => {
    const checkSession = captureSessionGeneration();
    try { checkSession(); } catch { return; }
    writeMeetupDismissals(userId, dismissed);
  }, [userId, dismissed]);

  useEffect(() => {
    if (!failedDraft) return;
    const timer = window.setTimeout(() => {
      setFailedDraft(current => current === failedDraft ? null : current);
    }, Math.max(0, failedDraft.expiresAt - Date.now()));
    return () => window.clearTimeout(timer);
  }, [failedDraft]);

  useEffect(() => {
    if (!friendsData || hasMoreFriends) return;
    const acceptedIds = new Set(friendsData.accepted.map(({ friend }) => friend.id));
    setFailedDraft(current => current && !acceptedIds.has(current.friend.id) ? null : current);
  }, [friendsData, hasMoreFriends]);

  const restoreFocus = useCallback(() => {
    const target = returnFocus.current;
    returnFocus.current = null;
    const visible = target?.isConnected && target.getClientRects().length > 0 && !target.closest('[hidden], [inert], [aria-hidden="true"]') && !target.matches(':disabled') && getComputedStyle(target).visibility === 'visible';
    if (visible) target.focus({ preventScroll: true });
    else trigger.current?.focus({ preventScroll: true });
  }, []);

  const pendingFocusRestore = useRef(false);
  const closePanel = useCallback((cancelPendingRoute = true) => {
    if (cancelPendingRoute && directionsRequest.current) invalidateDirections();
    pickHandler.current = null;
    setPanelMode(null);
    setPlacement(null);
    setParkPoint(null);
    setSelectedKey(null);
    setConfirmSpot(null);
    setManualOrigin(null);
    setSearch('');
    pendingFocusRestore.current = true;
  }, [pickHandler, invalidateDirections]);

  useNativeBackHandler(Boolean(panelMode || placement), () => {
    closePanel();
    return true;
  }, NativeBackPriority.overlay + 1);

  useLayoutEffect(() => {
    if (!parkRequest || consumedParkRequest.current === parkRequest) return;
    consumedParkRequest.current = parkRequest;
    returnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    pickHandler.current = null;
    setPlacement(null);
    setSelectedKey(null);
    setParkPoint(parkRequest.point);
    setSearch('');
    setPanelMode('park');
    onParkRequestHandled();
  }, [parkRequest, onParkRequestHandled, pickHandler]);

  useLayoutEffect(() => {
    if (panelMode) closeButton.current?.focus({ preventScroll: true });
    else if (placement) map.getContainer().focus({ preventScroll: true });
    else if (pendingFocusRestore.current) {
      pendingFocusRestore.current = false;
      restoreFocus();
    }
  }, [panelMode, placement, map, restoreFocus]);

  useEffect(() => {
    if (panelMode === 'detail' && !selected) closePanel();
  }, [panelMode, selected, closePanel]);

  useEffect(() => {
    if (!panelMode && !placement) return;
    const handleEscape = (event: KeyboardEvent) => {
      if (event.defaultPrevented || isComposingKey(event) || event.key !== 'Escape') return;
      if (!placement && event.target instanceof Node && !panel.current?.contains(event.target) && event.target !== trigger.current) return;
      event.preventDefault();
      event.stopPropagation();
      closePanel();
    };
    document.addEventListener('keydown', handleEscape);
    return () => document.removeEventListener('keydown', handleEscape);
  }, [panelMode, placement, closePanel]);

  async function submit(draft: Draft & { expiresAt?: number }) {
    const retained: FailedDraft = { ...draft, expiresAt: draft.expiresAt ?? Date.now() + DRAFT_TTL_MS };
    if (retained.expiresAt <= Date.now()) {
      setFailedDraft(null);
      notify('error', text.meetupDraftExpired);
      return;
    }
    if (offline) {
      setFailedDraft(retained);
      notify('error', text.meetupUpdateFailed);
      return;
    }
    const checkSession = captureSessionGeneration();
    try {
      const saved = await save(draft.friend.id, draft.point, draft.acceptPinExpiresAt);
      checkSession();
      if (!mounted.current || !saved) return;
      setFailedDraft(null);
      if (draft.point !== null) notify('success', draft.acceptPinExpiresAt ? text.meetupAccepted : text.meetupProposalSent.replace('{friend}', () => draft.friend.name));
    } catch (error) {
      try { checkSession(); } catch { return; }
      if (!mounted.current) return;
      const accessDenied = error instanceof ApiError && [401, 403, 404, 409].includes(error.status);
      setFailedDraft(accessDenied || retained.expiresAt <= Date.now() ? null : retained);
      notify('error', error instanceof Error && error.message ? error.message : text.meetupUpdateFailed);
    }
  }

  function beginPlacement(friend: FriendTarget) {
    if (blocked) return;
    invalidateDirections();
    setPanelMode(null);
    setSelectedKey(null);
    setParkPoint(null);
    setManualOrigin(null);
    setFailedDraft(null);
    setPlacement(friend);
    onBeginPick();
  }

  function chooseFriend(friend: FriendTarget) {
    if (blocked) return;
    setFailedDraft(null);
    if (panelMode === 'park' && parkPoint) {
      const point = parkPoint;
      closePanel();
      void submit({ friend, point });
    } else beginPlacement(friend);
  }

  const confirmPick = useRef<((latitude: number, longitude: number) => void) | null>(null);
  const submitRef = useRef(submit);
  useLayoutEffect(() => { submitRef.current = submit; });
  useLayoutEffect(() => {
    if (!placement) return;
    const pick = (latitude: number, longitude: number) => {
      if (blocked || confirmPick.current !== pick || !pickHandler.current) return;
      if (!Number.isFinite(latitude) || !Number.isFinite(longitude) || Math.abs(latitude) > 90) return;
      confirmPick.current = null;
      pickHandler.current = null;
      const friend = placement;
      closePanel();
      void submitRef.current({ friend, point: [latitude, L.Util.wrapNum(longitude, [-180, 180], true)] });
    };
    // Suppress normal marker selection during placement. Only explicit confirmation shares the point.
    const mapPick = () => {};
    confirmPick.current = blocked ? null : pick;
    pickHandler.current = mapPick;
    return () => {
      if (pickHandler.current === mapPick) pickHandler.current = null;
      if (confirmPick.current === pick) confirmPick.current = null;
    };
  }, [placement, blocked, pickHandler, closePanel]);

  function showPin(spot: ActiveMeetupSpot, center = true) {
    if (!isCurrent(spot)) return;
    if (!panelMode) returnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (center) {
      focusRequested.current = true;
      setFocusRevision(previous => previous + 1);
    }
    setSelectedKey(meetupPinKey(spot));
    setParkPoint(null);
    setPanelMode('detail');
  }

  useLayoutEffect(() => {
    if (panelMode !== 'detail' || !selected || !focusRequested.current) return;
    focusRequested.current = false;
    const frame = window.requestAnimationFrame(() => {
      if (!isCurrent(selected)) return;
      const container = map.getContainer().getBoundingClientRect();
      const overlay = panel.current?.getBoundingClientRect();
      const zoom = Math.max(map.getZoom(), 15);
      let x = container.width / 2;
      let y = container.height / 2;
      if (overlay && overlay.left < container.right && overlay.right > container.left && overlay.top < container.bottom && overlay.bottom > container.top) {
        if (overlay.width >= container.width * 0.7) {
          y = Math.max(0, overlay.top - container.top) / 2;
        } else {
          x = Math.max(0, overlay.left - container.left) / 2;
        }
      }
      const target = L.latLng(selected.latitude, selected.longitude);
      const offset = L.point(container.width / 2 - x, container.height / 2 - y);
      onPrivateViewport();
      map.setView(map.unproject(map.project(target, zoom).add(offset), zoom), zoom, { animate: false });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [panelMode, selectedKey, focusRevision, selected, map, isCurrent, onPrivateViewport]);

  function chooseDeparture() {
    const center = map.getCenter().wrap();
    if (!Number.isFinite(center.lat) || !Number.isFinite(center.lng) || Math.abs(center.lat) > 90 || Math.abs(center.lng) > 180) return;
    setManualOrigin([center.lat, center.lng]);
  }

  async function directions(spot: ActiveMeetupSpot) {
    if (directionsRequest.current || blocked) return;
    if (!isAgreed(spot)) { notify('error', text.meetupRouteAgreementLost); return; }
    if (!locationAvailable && !manualOrigin) { showPin(spot, false); return; }
    invalidateDirections();
    const request = new AbortController();
    const checkSession = captureSessionGeneration();
    routedPin.current = { spot, request };
    directionsRequest.current = request;
    const isPinCurrent = () => {
      try { checkSession(); } catch { return false; }
      return mounted.current && routedPin.current?.request === request && !request.signal.aborted && isAgreed(spot);
    };
    let ready = false;
    onPrivateViewport();
    setDirectionsBusy(meetupPinKey(spot));
    try {
      ready = await onDirections(spot.friend_id, spot.owner_id === userId ? 'own' : 'friend', spot.expires_at, mode, request.signal, isPinCurrent, [spot.latitude, spot.longitude], manualOrigin ?? undefined, listedMeetupParkName(spot));
      ready = ready && isPinCurrent();
      if (ready) closePanel(false);
    } catch (error) {
      try { checkSession(); } catch { return; }
      if (request.signal.aborted || !mounted.current) return;
      if (error instanceof ApiError && [401, 403, 404, 409].includes(error.status)) {
        try { await discardFriend(spot.friend_id); checkSession(); } catch { return; }
        refresh();
      }
      notify('error', error instanceof Error && error.message ? error.message : text.meetupRouteFailed);
    } finally {
      if (!ready && routedPin.current?.request === request) invalidateDirections();
      if (directionsRequest.current === request) {
        directionsRequest.current = null;
        if (mounted.current) setDirectionsBusy(null);
      }
    }
  }

  const routeNote = manualOrigin ? text.meetupManualDirectionsPrivacy : text.meetupDirectionsPrivacy;
  function dismissIncoming(spot: ActiveMeetupSpot) {
    const peer = matchingMeetupPin(spot, spots);
    const incomingPin = spot.owner_id === userId ? peer : spot;
    if (!incomingPin) return;
    const matching = matchingMeetupPin(incomingPin, spots);
    const expiry = Math.min(Date.parse(incomingPin.expires_at), matching ? Date.parse(matching.expires_at) : Infinity);
    const next = pruneMeetupDismissals({ ...dismissed, [meetupNoticeKey(incomingPin, matching)]: expiry });
    writeMeetupDismissals(userId, next);
    setDismissed(next);
  }
  function acceptProposal(spot: ActiveMeetupSpot) {
    if (blocked || spot.owner_id === userId || !isCurrent(spot)) return;
    closePanel();
    void submit({ friend: targetFor(spot), point: [spot.latitude, spot.longitude], acceptPinExpiresAt: spot.expires_at });
  }
  function routeButton(spot: ActiveMeetupSpot, primary = false, compact = false) {
    if (!matchingMeetupPin(spot, spots)) {
      if (spot.owner_id === userId) return null;
      return <button type="button" className={`ds-btn ${primary ? 'ds-btn-primary' : 'ds-btn-secondary'}`} disabled={blocked || confirmSpot !== null} aria-label={compact ? `${text.meetupAcceptPoint}: ${labelFor(spot)}` : undefined} aria-describedby={compact ? 'meetup-panel-note' : undefined} onClick={() => acceptProposal(spot)}>{compact ? text.meetupAcceptShort : text.meetupAcceptPoint}</button>;
    }
    return <button type="button" className={`ds-btn ${primary ? 'ds-btn-primary' : 'ds-btn-secondary'}`} disabled={blocked || confirmSpot !== null} aria-label={`${text.parkDirections}: ${destinationLabel(spot)}`} aria-describedby={compact ? 'meetup-panel-note' : panelMode ? 'meetup-directions-note' : 'meetup-incoming-privacy'} onClick={() => {
      if (!isAgreed(spot)) { notify('error', text.meetupRouteAgreementLost); return; }
      dismissIncoming(spot);
      if (listedMeetupParkName(spot) === null) setConfirmSpot(spot);
      else void directions(spot);
    }}><ArrowRightIcon className="size-4 shrink-0" aria-hidden="true" />{directionsBusy === meetupPinKey(spot) ? compact ? text.meetupCalculatingShort : text.meetupCalculating : text.parkDirections}</button>;
  }
  function pinActions(spot: ActiveMeetupSpot, detail = false) {
    const mine = spot.owner_id === userId;
    const agreed = Boolean(matchingMeetupPin(spot, spots));
    return <div className={`workspace-meetup-pin-actions${detail ? ' workspace-meetup-pin-actions--detail' : ''}`}>
      {routeButton(spot, true, !detail)}
      {!detail && (agreed ? <button type="button" className="ds-btn ds-btn-icon ds-btn-ghost" aria-label={`${text.meetupCenterPin}: ${labelFor(spot)}`} title={text.meetupCenterPin} onClick={() => showPin(spot)}><MapPinIcon className="size-4" aria-hidden="true" /></button> : <button type="button" className="ds-btn ds-btn-secondary" aria-label={`${text.meetupViewPin}: ${labelFor(spot)}`} onClick={() => showPin(spot)}>{mine && <MapPinIcon className="size-4 shrink-0" aria-hidden="true" />}{text.meetupViewPin}</button>)}
      <button type="button" className={`ds-btn ds-btn-ghost ${detail ? '' : 'ds-btn-icon'}`} disabled={blocked} aria-label={`${text.meetupChangeAction}: ${friendName(spot.friend_username)}`} title={text.meetupChangeAction} onClick={() => beginPlacement(targetFor(spot))}><PencilSquareIcon className="size-4 shrink-0" aria-hidden="true" />{detail && text.meetupChangeAction}</button>
      {mine && <button type="button" className="ds-btn ds-btn-icon ds-btn-ghost workspace-meetup-delete" disabled={blocked} aria-label={`${text.meetupRemove}: ${labelFor(spot)}`} title={text.meetupRemove} onClick={() => { if (detail) closePanel(); void submit({ friend: targetFor(spot), point: null }); }}><TrashIcon className="size-4" aria-hidden="true" /></button>}
    </div>;
  }

  return <>
    {displaySpots.map(spot => <Marker key={`${meetupPinKey(spot)}:${language}`} position={[spot.latitude, spot.longitude]} icon={matchingMeetupPin(spot, spots) ? ownIcon : friendIcon} title={labelFor(spot)} alt={labelFor(spot)} zIndexOffset={300} bubblingMouseEvents={false} eventHandlers={{ click: () => { if (pickHandler.current) pickHandler.current(spot.latitude, spot.longitude); else showPin(spot); } }}>
      <Tooltip permanent={spot.owner_id !== userId} direction="top" offset={[0, -17]} className="workspace-meetup-tooltip">{spot.owner_id !== userId ? <span>{friendName(spot.friend_username)}</span> : <><span>{labelFor(spot)}</span><span className="block">{destinationLabel(spot)}</span><span className="block tabular-nums">{expiryFor(spot)}</span></>}</Tooltip>
    </Marker>)}
    {placement && createPortal(
      <div className="ds-map-placement-overlay workspace-meetup-target" aria-hidden="true">
        <div className="ds-map-placement-crosshair">
          <svg viewBox="0 0 48 72" width="48" height="72" fill="none" className="block">
            <path d="M24 28v16M16 36h16" stroke="var(--ds-surface-overlay)" strokeWidth="5" strokeLinecap="round" />
            <path d="M24 28v16M16 36h16" stroke="var(--ds-text-primary)" strokeWidth="2" strokeLinecap="round" />
            <path d="M24 36C20 30 12 23 12 16a12 12 0 1 1 24 0c0 7-8 14-12 20Z" fill="var(--ds-accent)" stroke="var(--ds-surface-overlay)" strokeWidth="2.5" strokeLinejoin="round" />
            <circle cx="24" cy="16" r="4" fill="var(--ds-text-on-accent)" />
          </svg>
        </div>
      </div>, map.getContainer()
    )}
    <div className="workspace-meetup-control">
      <button ref={trigger} type="button" aria-expanded={panelMode !== null} aria-controls="map-meetup-panel" data-active={Boolean(panelMode || placement || spots.length)} className="ds-btn ds-btn-ghost map-tool-button" aria-label={meetupCount ? text.meetupActiveCount.replace('{count}', meetupCount.toLocaleString(language)) : text.meetupPins} title={text.meetupPins} onClick={() => { if (panelMode || placement) closePanel(); else { returnFocus.current = trigger.current; setPanelMode('all'); } }}>
        <UserGroupIcon className="size-4" aria-hidden="true" />
        {meetupCount > 0 && <span className="workspace-meetup-count" aria-hidden="true">{meetupCount > 99 ? '99+' : meetupCount}</span>}
      </button>
    </div>
    {notice && <ToastNotice key={notice.id} kind={notice.kind} message={notice.message} />}
    {incoming && (panelMode || placement) && !busy && <ToastNotice key={notificationKey(incoming)} message={incomingLabel(incoming)} />}
    {host && createPortal(<>
      <section ref={panel} id="map-meetup-panel" data-meetup-detail={panelMode === 'detail'} hidden={!panelMode} aria-labelledby="map-meetup-heading" className="workspace-meetup-panel border border-border bg-surface-overlay rounded-xl shadow-lg" onClick={event => event.stopPropagation()} onPointerDown={event => event.stopPropagation()} onWheel={event => event.stopPropagation()}>
        <header className="workspace-meetup-header flex items-center justify-between gap-2 bg-surface-overlay">
          <h2 id="map-meetup-heading" className="ds-h3 min-w-0 wrap-break-word">{panelMode === 'park' ? text.meetupChooseFriend : panelMode === 'detail' && selected ? labelFor(selected) : text.meetupPins}</h2>
          <div className="workspace-meetup-header-actions">
            {panelMode === 'all' && <span className="workspace-meetup-hint"><InfoHint descriptionId="meetup-panel-note" message={`${text.meetupChooseFriendPrivacy}\n\n${text.meetupProposalBrief}\n\n${routeNote}\n\n${text.meetupFixedDestination}`} /></span>}
            <button ref={closeButton} type="button" className="ds-btn ds-btn-icon ds-btn-ghost" aria-label={text.homeClose} title={text.homeClose} onClick={() => closePanel()}><XMarkIcon className="size-4" aria-hidden="true" /></button>
          </div>
        </header>
        <div className="workspace-meetup-body">
          {busy && <p role="status" className="ds-meta">{text.logLoading}</p>}
          {offline && <p role="status" className="ds-meta">{text.mapRouteOffline}</p>}
          {panelMode === 'detail' && selected && <>
            <p className="ds-meta tabular-nums">{expiryFor(selected)}</p>
            {destinationNotice(selected)}
            {pinActions(selected, true)}
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
              <div className="flex items-center gap-1"><span id="meetup-mode-label" className="ds-label">{text.meetupTravelMode}</span><InfoHint descriptionId="meetup-directions-note" message={`${routeNote}\n\n${text.meetupFixedDestination}`} /></div>
              <SegmentedControl<ParkRouteMode> labelId="meetup-mode-label" descriptionId="meetup-directions-note" value={mode} disabled={directionsBusy !== null} onChange={setMode} options={[{ value: 'walking', label: text.meetupSkate }, { value: 'cycling', label: text.meetupCycling }]} />
            </div>
            <details open={!locationAvailable || undefined} className="workspace-meetup-departure ds-park-disclosure">
              <summary className="ds-park-text-action">{text.mapManualOrigin}</summary>
              <div className="grid gap-2 pt-2">
                <button type="button" className="ds-btn ds-btn-secondary" disabled={blocked} onClick={chooseDeparture}>{text.mapUseCenterOrigin}</button>
                {manualOrigin && <p role="status" className="ds-meta tabular-nums">{text.mapSelectedOrigin}: {manualOrigin.map(value => value.toLocaleString(language, { minimumFractionDigits: 5, maximumFractionDigits: 5, useGrouping: false })).join(' · ')}</p>}
                {locationAvailable && manualOrigin && <button type="button" className="ds-btn ds-btn-ghost" disabled={blocked} onClick={() => setManualOrigin(null)}>{text.mapUseGpsOrigin}</button>}
              </div>
            </details>
          </>}
          {panelMode === 'all' && <>
            <h3 className="ds-label">{text.meetupActive}</h3>
            {available && isFetching && spots.length > 0 && <p role="status" className="ds-meta">{text.refreshingContent}</p>}
            {!available ? <p role="status" className="ds-meta">{offline ? text.connectivityOffline : text.meetupUnavailable}</p> : isFetching && !spots.length ? <p role="status" className="ds-meta">{text.logLoading}</p> : isError ? <div className="grid gap-2"><p role="alert" className="ds-meta">{rateLimitedErrorMessage(error, text.meetupUnavailable)}</p><button type="button" className="ds-btn ds-btn-secondary" disabled={blocked || isFetching} onClick={refresh}>{text.meetupRetry}</button></div> : isPending ? <p role="status" className="ds-meta">{text.logLoading}</p> : !spots.length ? <p className="ds-meta">{text.meetupNoActive}</p> : <>
              {displaySpots.map(spot => {
                const username = spot.friend_username?.trim().replace(/^@/, '');
                const handle = friendName(username);
                const parkName = listedMeetupParkName(spot);
                const mine = spot.owner_id === userId;
                const agreed = Boolean(matchingMeetupPin(spot, spots));
                const incomingCustom = !mine && parkName === null;
                const status = `${parkName ?? text.meetupCustomShort} · ${agreed ? text.meetupConfirmedShort : mine ? text.meetupPendingShort : text.meetupIncomingShort}`;
                return <div key={meetupPinKey(spot)} className="workspace-meetup-pin-row border-t border-border">
                  <div className="flex min-w-0 items-center gap-2.5">
                    <span className="ds-avatar workspace-meetup-avatar" aria-hidden="true">{firstGrapheme(username ?? '').toLocaleUpperCase(language) || '?'}</span>
                    <div className="min-w-0 flex-1">
                      <div className="flex min-w-0 items-baseline justify-between gap-2">
                        <p className="min-w-0 truncate text-sm font-semibold text-ink" title={handle}>{handle}</p>
                        <span className="shrink-0 whitespace-nowrap text-xs tabular-nums text-ink-muted" title={expiryFor(spot)} aria-label={expiryFor(spot)}>{expiryFor(spot, true)}</span>
                      </div>
                      <p className="truncate text-xs text-ink-muted" title={status}>{status}</p>
                    </div>
                    {incomingCustom && <span className="workspace-meetup-hint"><InfoHint warning message={text.meetupCustomWarning} /></span>}
                  </div>
                  {pinActions(spot)}
                </div>;
              })}
            </>}
            {failedDraft && <div className="flex flex-wrap items-center gap-2 border-t border-border pt-3"><p className="ds-meta flex-1">{text.meetupUpdateFailed} · {failedDraft.friend.name}</p><button type="button" className="ds-btn ds-btn-secondary" disabled={blocked} onClick={() => void submit(failedDraft)}>{text.meetupRetry}</button><button type="button" className="ds-btn ds-btn-icon ds-btn-ghost" aria-label={text.homeClose} onClick={() => setFailedDraft(null)}><XMarkIcon className="size-4" aria-hidden="true" /></button></div>}
          </>}
          {showFriendPicker && <>
            {panelMode === 'all' ? <h3 className="ds-label border-t border-border pt-3">{text.meetupPropose}</h3> : <div className="flex items-center justify-between gap-2">
              <p className="ds-meta">{text.meetupParkProposalBrief}</p>
              <InfoHint descriptionId="meetup-placement-note" message={text.meetupParkSharePrivacy} />
            </div>}
            {friendsLoading ? <p role="status" className="ds-meta">{text.crewLoading}</p> : friendsData === null ? <p role="status" className="ds-meta">{text.meetupUnavailable}</p> : proposalFriends.length || hasMoreFriends ? <>
              {(proposalFriends.length > 6 || hasMoreFriends || searchTerm) && <SearchField><input id="meetup-friend-search" type="search" className="ds-input w-full min-w-0" aria-label={text.meetupSearchFriends} placeholder={text.meetupSearchFriends} value={search} onChange={event => setSearch(event.target.value)} /></SearchField>}
              <ul aria-label={text.meetupChooseFriend} className="m-0 min-w-0 list-none divide-y divide-border p-0">
                {matchingFriends.map(({ friend }) => <li key={friend.id} className="min-w-0"><button type="button" className="ds-btn ds-btn-ghost workspace-meetup-friend-option w-full" disabled={blocked} aria-describedby={panelMode === 'park' ? 'meetup-placement-note' : 'meetup-panel-note'} onClick={() => chooseFriend({ id: friend.id, name: friendName(friend.profile.username) })}><span className="ds-avatar workspace-meetup-avatar" aria-hidden="true">{firstGrapheme(friend.profile.username?.trim().replace(/^@/, '') ?? '').toLocaleUpperCase(language) || '?'}</span><span className="min-w-0 flex-1 truncate text-start" title={friendName(friend.profile.username)}>{friendName(friend.profile.username)}</span>{panelMode === 'park' && activeFriendIds.has(friend.id) && <span className="shrink-0 whitespace-nowrap text-xs text-ink-muted">{text.meetupInProgressShort}</span>}<ChevronRightIcon className="size-4 shrink-0 text-ink-muted" aria-hidden="true" /></button></li>)}
              </ul>
              {!matchingFriends.length && <div className="grid gap-2"><p role="status" className="ds-meta">{text.meetupNoMatchingFriends}</p>{searchTerm && <button type="button" className="ds-btn ds-btn-secondary" onClick={() => { setSearch(''); if (proposalFriends.length > 6 || hasMoreFriends) document.getElementById('meetup-friend-search')?.focus(); else closeButton.current?.focus(); }}>{text.crewClearSearch}</button>}</div>}
              <FriendPagesButton disabled={busy} />
            </> : <div className="ds-empty-state"><p>{text.meetupAddFriendFirst}</p><Link to="/crew" className="ds-btn ds-btn-secondary">{text.navCrew}</Link></div>}
          </>}
        </div>
      </section>
      {placement && <div className="workspace-meetup-placement rounded-xl border border-border bg-surface-overlay shadow-lg" onClick={event => event.stopPropagation()} onPointerDown={event => event.stopPropagation()} onWheel={event => event.stopPropagation()}>
        <div className="grid min-w-0 gap-1"><p role="status" className="text-sm font-medium wrap-break-word">{text.meetupPlaceForFriend.replace('{friend}', () => placement.name)}</p><p className="ds-meta">{text.meetupMoveMap}</p><div className="flex items-center justify-between gap-2"><p className="ds-meta">{text.meetupProposalBrief}</p><InfoHint descriptionId="meetup-placement-privacy" message={text.meetupPlacementPrivacy.replace('{friend}', () => placement.name)} /></div></div>
        <div className="workspace-meetup-placement-actions"><button type="button" className="ds-btn ds-btn-primary" disabled={blocked} aria-describedby="meetup-placement-privacy" onClick={() => { const center = map.getCenter().wrap(); confirmPick.current?.(center.lat, center.lng); }}><MapPinIcon className="size-4 shrink-0" aria-hidden="true" />{text.meetupConfirmPoint}</button><button type="button" className="ds-btn ds-btn-ghost" onClick={() => closePanel()}>{text.meetupCancelPlacement}</button></div>
      </div>}
      {incoming && !panelMode && !placement && !busy && <div className="workspace-meetup-incoming rounded-xl border border-border bg-surface-overlay shadow-lg" onClick={event => event.stopPropagation()} onPointerDown={event => event.stopPropagation()} onWheel={event => event.stopPropagation()}>
        <div className="flex min-w-0 items-start justify-between gap-2">
          <div className="min-w-0 flex-1"><p role="status" className="text-sm font-semibold wrap-break-word">{incomingLabel(incoming)}</p><p className="ds-meta tabular-nums">{expiryFor(incoming)}</p></div>
          <div className="flex shrink-0 items-center gap-3"><InfoHint descriptionId="meetup-incoming-privacy" message={`${routeNote}\n\n${text.meetupFixedDestination}`} /><button type="button" className="ds-btn ds-btn-icon ds-btn-ghost" aria-label={text.homeClose} onClick={() => dismissIncoming(incoming)}><XMarkIcon className="size-4" aria-hidden="true" /></button></div>
        </div>
        {destinationNotice(incoming)}
        <div className="flex flex-wrap gap-2"><button type="button" className="ds-btn ds-btn-secondary" onClick={() => showPin(incoming)}><MapPinIcon className="size-4 shrink-0" aria-hidden="true" />{text.meetupViewPin}</button>{routeButton(incoming, true)}</div>
      </div>}
    </>, host)}
    {confirmSpot && <ConfirmationDialog open title={text.meetupCustomPoint} message={`${text.meetupCustomWarning}\n\n${text.meetupFixedDestination}`} confirmLabel={text.meetupCustomConfirm} confirmDisabled={blocked || !isAgreed(confirmSpot)} onCancel={() => setConfirmSpot(null)} onConfirm={() => {
      const spot = confirmSpot;
      setConfirmSpot(null);
      if (isAgreed(spot)) void directions(spot);
      else notify('error', text.meetupRouteAgreementLost);
    }} />}
  </>;
}
