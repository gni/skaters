import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { config } from '@/shared/config';
import { getConnectivityHint, isNativePlatformRuntime } from '@/shared/platform';
import { searchAddresses, type NominatimResult } from './geocoding';
import { searchSkateparks } from './api';
import type { Skatepark } from '@/shared/api/contracts';
import { ApiError } from '@/shared/api/client';
import { normalizeSearch } from '@/shared/utils/unicode';

type ParkSearchState = { query: string; status: 'loading' | 'ready' | 'failed' | 'rate-limited'; parks: Skatepark[] };

export function useParkAddressSearch(connectivity: ReturnType<typeof getConnectivityHint>, parkSearchEnabled: boolean) {
  const [addressQuery, setAddressQuery] = useState('');
  const [searchResults, setSearchResults] = useState<NominatimResult[]>([]);
  const [isSearching, setIsSearching] = useState(false);
  const [addressStatus, setAddressStatus] = useState<'' | 'homeNoAddresses' | 'homeAddressSearchFailed'>('');
  const addressRequest = useRef<AbortController | null>(null);
  const addressDebounce = useRef<number | null>(null);
  const addressAutocompleteEnabled = config.geocoderAutocomplete && !isNativePlatformRuntime();
  const [parkSearch, setParkSearch] = useState<ParkSearchState | null>(null);
  const [parkSearchAttempt, setParkSearchAttempt] = useState(0);
  const parkQuery = addressQuery.trim();
  const parkSearchAvailable = parkSearchEnabled && connectivity !== 'offline' && parkQuery.length <= 200 && normalizeSearch(parkQuery).length >= 2;

  // Search our own instance independently of the address provider. Public
  // Nominatim still receives only explicit searches, never this debounce.
  useEffect(() => {
    if (!parkSearchAvailable) {
      setParkSearch(null);
      return;
    }
    const controller = new AbortController();
    setParkSearch({ query: parkQuery, status: 'loading', parks: [] });
    const timer = window.setTimeout(() => {
      if (controller.signal.aborted || getConnectivityHint() === 'offline') return;
      void searchSkateparks(parkQuery, controller.signal).then(parks => {
        if (!controller.signal.aborted) setParkSearch({ query: parkQuery, status: 'ready', parks });
      }).catch(error => {
        if (!controller.signal.aborted) setParkSearch({ query: parkQuery, status: error instanceof ApiError && error.status === 429 ? 'rate-limited' : 'failed', parks: [] });
      });
    }, 350);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [parkQuery, parkSearchAvailable, parkSearchAttempt]);

  const currentParkSearch = parkSearchAvailable && parkSearch?.query === parkQuery ? parkSearch : null;
  const remoteParkResults = currentParkSearch?.parks ?? [];
  const parkSearchStatus = parkSearchAvailable ? currentParkSearch?.status ?? 'loading' : 'idle';

  useEffect(() => () => {
    if (addressDebounce.current !== null) window.clearTimeout(addressDebounce.current);
    addressDebounce.current = null;
    addressRequest.current?.abort();
    addressRequest.current = null;
  }, []);

  const cancelAddressSearch = useCallback(() => {
    if (addressDebounce.current !== null) window.clearTimeout(addressDebounce.current);
    addressDebounce.current = null;
    addressRequest.current?.abort();
    addressRequest.current = null;
    setIsSearching(false);
  }, []);

  useEffect(() => {
    if (connectivity === 'offline') cancelAddressSearch();
  }, [connectivity, cancelAddressSearch]);

  function changeAddressQuery(value: string) {
    cancelAddressSearch();
    setAddressQuery(value);
    setSearchResults([]);
    setAddressStatus('');
    const query = value.trim();
    if (!addressAutocompleteEnabled || query.length < 3 || getConnectivityHint() === 'offline') return;
    addressDebounce.current = window.setTimeout(() => {
      addressDebounce.current = null;
      void runAddressSearch(query, true);
    }, 350);
  }

  function handleAddressSearch(e: FormEvent) {
    e.preventDefault();
    const query = addressQuery.trim();
    if (!query || addressRequest.current) return;
    if (addressDebounce.current !== null) window.clearTimeout(addressDebounce.current);
    addressDebounce.current = null;
    void runAddressSearch(query);
  }

  async function runAddressSearch(query: string, automatic = false) {
    if (!query || addressRequest.current || getConnectivityHint() === 'offline') return;
    if (automatic && (!addressAutocompleteEnabled || query.length < 3)) return;

    const request = new AbortController();
    addressRequest.current = request;
    setIsSearching(true);
    setAddressStatus('');
    setSearchResults([]);

    try {
      const results = await searchAddresses(query, request.signal);
      if (request.signal.aborted || addressRequest.current !== request) return;
      setSearchResults(automatic ? results.slice(0, 6) : results);
      if (!results.length && !automatic) setAddressStatus('homeNoAddresses');
    } catch {
      if (!automatic && !request.signal.aborted && addressRequest.current === request) {
        setAddressStatus('homeAddressSearchFailed');
      }
    } finally {
      if (addressRequest.current === request) {
        addressRequest.current = null;
        setIsSearching(false);
      }
    }
  }

  return {
    addressQuery, setAddressQuery, searchResults, setSearchResults,
    isSearching, addressStatus, setAddressStatus,
    cancelAddressSearch, changeAddressQuery, handleAddressSearch,
    remoteParkResults, parkSearchStatus,
    retryParkSearch: () => setParkSearchAttempt(attempt => attempt + 1),
  };
}
