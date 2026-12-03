import { useCallback, useRef, useState } from 'react';
import { accountDeletionRevision } from '@/shared/privacy/accountDeletion';
import { validParkId } from './localSkateState';
import { hasSpotDNA, validateSpotDNA, type SpotDNA } from './spotDNA';

const MAX_RECORDS = 3000;
type SpotDNARecords = Partial<Record<number, SpotDNA>>;
const storageKey = (userId?: number) => `skaters:spot-dna:v1:${userId ?? 'guest'}`;

function readRecords(userId?: number): SpotDNARecords {
  try {
    const raw = localStorage.getItem(storageKey(userId));
    if (!raw || raw.length > 2000000) return {};
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
    const records: SpotDNARecords = {};
    for (const [key, entry] of Object.entries(value).slice(0, MAX_RECORDS)) {
      const id = Number(key);
      if (!validParkId(id) || String(id) !== key) continue;
      const dna = validateSpotDNA(entry);
      if (hasSpotDNA(dna)) records[id] = dna;
    }
    return records;
  } catch { return {}; }
}

/** Personal metadata only. Mount inside the account/session-keyed workspace. */
export function useSpotDNA(userId?: number) {
  const [records, setRecords] = useState(() => readRecords(userId));
  const current = useRef(records);
  const deletionRevision = useRef(userId === undefined ? 0 : accountDeletionRevision(userId));
  const [storageFailed, setStorageFailed] = useState(false);
  const [limitReached, setLimitReached] = useState(false);

  const setParkDNA = useCallback((id: number, value: SpotDNA): boolean => {
    if (!validParkId(id) || (userId !== undefined && accountDeletionRevision(userId) !== deletionRevision.current)) return false;
    const dna = validateSpotDNA(value);
    const next = { ...current.current };
    if (hasSpotDNA(dna)) next[id] = dna;
    else delete next[id];
    if (Object.keys(next).length > MAX_RECORDS) {
      setLimitReached(true);
      return false;
    }
    setLimitReached(false);
    current.current = next;
    setRecords(next);
    try {
      if (Object.keys(next).length) localStorage.setItem(storageKey(userId), JSON.stringify(next));
      else localStorage.removeItem(storageKey(userId));
      setStorageFailed(false);
      return true;
    } catch {
      setStorageFailed(true);
      return false;
    }
  }, [userId]);

  return { records, setParkDNA, storageFailed, limitReached };
}
