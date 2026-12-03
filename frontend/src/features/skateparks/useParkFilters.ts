import { useMemo } from 'react';
import { normalizeSearch } from '@/shared/utils/unicode';
import type { Skatepark } from '@/shared/api/contracts';
import type { LocalSkateState } from './localSkateState';
import { INTENT_FILTERS, matchesIntent, matchesIntentSelection, intentOptionSelection, type SpotDNA, type IntentFilter } from './spotDNA';

type ParkFilterOptions = {
  skateparks: readonly Skatepark[];
  records: Readonly<Partial<Record<number, SpotDNA>>>;
  personalParks: LocalSkateState['parks'];
  accountFavoriteIds: ReadonlySet<number>;
  parkQuery: string;
  intentFilters: readonly IntentFilter[];
  addressQuery: string;
  isAddressModalOpen: boolean;
  departureSearch: { parkId: number; select: (position: [number, number]) => void } | null;
  pickingPark: boolean;
};

function normalizeParkSearch(value: string): string {
  return normalizeSearch(value);
}

export function useParkFilters({ skateparks, records, personalParks, accountFavoriteIds, parkQuery, intentFilters, addressQuery, isAddressModalOpen, departureSearch, pickingPark }: ParkFilterOptions) {
  const parkSearchIndex = useMemo(() => skateparks.map(park => ({
    park,
    normalizedName: normalizeParkSearch(park.name),
  })), [skateparks]);

  const parkFilterIndex = useMemo(() => parkSearchIndex.map(entry => ({
    ...entry,
    matched: new Set(INTENT_FILTERS.filter(filter =>
      (filter === 'saved' && accountFavoriteIds.has(entry.park.id)) ||
      matchesIntent(filter, records[entry.park.id] ?? {}, personalParks[entry.park.id], entry.park.official_attributes)
    )),
  })), [parkSearchIndex, records, personalParks, accountFavoriteIds]);

  const { filteredParks, filterCounts } = useMemo(() => {
    const query = normalizeParkSearch(parkQuery);
    const available = new Set<IntentFilter>(['saved', 'skated', ...intentFilters]);
    for (const entry of parkFilterIndex) {
      for (const filter of entry.matched) available.add(filter);
    }
    const options = INTENT_FILTERS.filter(filter => available.has(filter)).map(filter => ({
      filter,
      selection: intentOptionSelection(filter, intentFilters),
    }));
    const filterCounts: Partial<Record<IntentFilter, number>> = {};
    for (const { filter } of options) filterCounts[filter] = 0;
    const candidates = query ? parkFilterIndex.filter(({ normalizedName }) => normalizedName.includes(query)) : parkFilterIndex;
    for (const { matched } of candidates) {
      for (const { filter, selection } of options) {
        if (matchesIntentSelection(matched, selection)) filterCounts[filter] = (filterCounts[filter] ?? 0) + 1;
      }
    }
    const filteredParks = candidates.filter(({ matched }) => matchesIntentSelection(matched, intentFilters)).map(({ park }) => park);
    return { filteredParks, filterCounts };
  }, [parkFilterIndex, parkQuery, intentFilters]);

  const localParkSuggestions = useMemo(() => {
    const query = normalizeParkSearch(addressQuery);
    if (!isAddressModalOpen || departureSearch || pickingPark || query.length < 2) return [];
    const prefixMatches: Skatepark[] = [];
    const otherMatches: Skatepark[] = [];
    for (const { park, normalizedName } of parkSearchIndex) {
      if (normalizedName.startsWith(query)) {
        prefixMatches.push(park);
        if (prefixMatches.length === 3) break;
      } else if (otherMatches.length < 3 && normalizedName.includes(query)) {
        otherMatches.push(park);
      }
    }
    return [...prefixMatches, ...otherMatches].slice(0, 3);
  }, [addressQuery, parkSearchIndex, isAddressModalOpen, departureSearch, pickingPark]);

  return { filteredParks, filterCounts, localParkSuggestions };
}
