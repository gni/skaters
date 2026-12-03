import { useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import type { Skatepark } from '@/shared/api/contracts';
import { parseNativePublicLink } from '@/shared/platform/native/deepLinks';
import type { useLocalSkateState } from './localSkateState';

const SESSION_ORIGIN = 'https://public-link.invalid';

function readIncomingSession(search: string): number[] | null {
  const params = new URLSearchParams(search);
  const values = params.getAll('session');
  if (values.length !== 1) return null;
  const link = parseNativePublicLink(`${SESSION_ORIGIN}/?session=${values[0]}`, SESSION_ORIGIN);
  return link?.kind === 'session' ? link.ids : null;
}

export function useParkSession(skateparks: readonly Skatepark[], localSkate: ReturnType<typeof useLocalSkateState>) {
  const location = useLocation();
  const navigate = useNavigate();
  const [sessionOpen, setSessionOpen] = useState(false);
  const [pendingSession, setPendingSession] = useState<{ search: string; key: string; ids: number[] } | null>(null);
  const processedLocation = useRef<string | null>(null);
  const ownSearch = useRef<string | null>(null);
  const incoming = useMemo(() => readIncomingSession(location.search), [location.search]);
  const session = localSkate.state.session;
  const incomingKey = `${location.key}:${location.search}`;

  useEffect(() => {
    if (processedLocation.current === incomingKey) return;
    processedLocation.current = incomingKey;
    setPendingSession(null);
    if (ownSearch.current === location.search) {
      ownSearch.current = null;
      return;
    }
    ownSearch.current = null;
    if (!incoming || incoming.join(',') === session.join(',')) return;
    if (session.length > 0) {
      setSessionOpen(false);
      setPendingSession({ search: location.search, key: incomingKey, ids: incoming });
    } else if (localSkate.setSession(incoming)) {
      setSessionOpen(true);
    }
  }, [incomingKey, incoming, location.search, session, localSkate.setSession]);

  useEffect(() => {
    localSkate.rememberSessionParks(skateparks);
  }, [skateparks, session, localSkate.rememberSessionParks]);

  const sessionStops = useMemo(() => session.map(id => ({
    id,
    park: skateparks.find(park => park.id === id && park.status === 'verified') ?? localSkate.state.parks[id]?.park ?? null,
  })), [skateparks, session, localSkate.state.parks]);

  function writeSessionUrl(ids: readonly number[]) {
    const params = new URLSearchParams(location.search);
    if (ids.length) params.set('session', ids.join(','));
    else params.delete('session');
    const query = params.toString();
    const search = query ? `?${query}` : '';
    if (search === location.search) return;
    ownSearch.current = search;
    void navigate({ pathname: location.pathname, search, hash: location.hash }, { replace: true, state: location.state, preventScrollReset: true });
  }

  function updateSession(ids: number[]) {
    if (localSkate.setSession(ids)) {
      setPendingSession(null);
      writeSessionUrl(ids);
    }
  }

  function acceptIncomingSession() {
    if (!pendingSession || pendingSession.key !== incomingKey) return;
    if (localSkate.setSession(pendingSession.ids)) {
      setPendingSession(null);
      setSessionOpen(true);
    }
  }

  function declineIncomingSession() {
    setPendingSession(null);
    writeSessionUrl(session);
  }

  function toggleLocalSession(park: Skatepark): boolean {
    const ids = localSkate.state.session;
    const next = ids.includes(park.id) ? ids.filter(id => id !== park.id) : [...ids, park.id];
    if (!localSkate.toggleSession(park)) return false;
    setPendingSession(null);
    writeSessionUrl(next);
    return true;
  }

  function reorderSession(id: number, direction: -1 | 1) {
    const ids = [...session];
    const index = ids.indexOf(id);
    const target = index + direction;
    if (index < 0 || target < 0 || target >= ids.length) return;
    [ids[index], ids[target]] = [ids[target], ids[index]];
    updateSession(ids);
  }

  const sessionLocal = { ...localSkate, toggleSession: toggleLocalSession };
  return { sessionOpen, setSessionOpen, sessionStops, updateSession, reorderSession, sessionLocal,
    pendingSession: pendingSession?.key === incomingKey ? pendingSession.ids : null,
    acceptIncomingSession, declineIncomingSession };
}
