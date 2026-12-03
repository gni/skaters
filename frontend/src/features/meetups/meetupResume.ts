const LEGACY_KEY = 'skaters:meetup-selection:v1';
const NOTICE_KEY = 'skaters:meetup-dismissals:v1';
const MAX_ENTRIES = 256;
const MAX_LIFETIME = 60 * 60 * 1000;

export type MeetupDismissals = Record<string, number>;
type NoticePin = { friend_id: number; owner_id: number; expires_at: string };

/** Notification identity only. Never persist destinations, coordinates or friend names. */
export function meetupNoticeKey(spot: NoticePin, peer?: NoticePin): string {
  const key = `${spot.friend_id}:${spot.owner_id}:${Date.parse(spot.expires_at)}`;
  return peer ? `${key}:agreed:${Date.parse(peer.expires_at)}` : `${key}:pending`;
}

export function pruneMeetupDismissals(value: unknown, now = Date.now()): MeetupDismissals {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value)
    .filter(([key, expiry]) => {
      const match = /^(\d+):(\d+):(\d+):(?:pending|agreed:(\d+))$/.exec(key);
      if (!match || typeof expiry !== 'number' || !Number.isSafeInteger(expiry)) return false;
      const expected = Math.min(Number(match[3]), match[4] === undefined ? Infinity : Number(match[4]));
      return expiry === expected && expiry > now && expiry <= now + MAX_LIFETIME;
    })
    .sort((a, b) => b[1] - a[1])
    .slice(0, MAX_ENTRIES));
}

export function readMeetupDismissals(userId: number, now = Date.now()): MeetupDismissals {
  try {
    const raw = sessionStorage.getItem(NOTICE_KEY);
    if (!raw) return {};
    const stored = JSON.parse(raw);
    return stored?.userId === userId ? pruneMeetupDismissals(stored.dismissed, now) : {};
  } catch { return {}; }
}

export function writeMeetupDismissals(userId: number, dismissed: MeetupDismissals, now = Date.now()): void {
  try {
    const valid = pruneMeetupDismissals(dismissed, now);
    if (Object.keys(valid).length) sessionStorage.setItem(NOTICE_KEY, JSON.stringify({ userId, dismissed: valid }));
    else sessionStorage.removeItem(NOTICE_KEY);
  } catch { /* Notification dismissal remains available in memory. */ }
}

/** Keep only the current account's unexpired notification preferences. */
export function clearOtherMeetupSessions(userId?: number): void {
  try { sessionStorage.removeItem(LEGACY_KEY); } catch { /* Storage is optional. */ }
  if (userId === undefined) {
    try { sessionStorage.removeItem(NOTICE_KEY); } catch { /* Storage is optional. */ }
    return;
  }
  writeMeetupDismissals(userId, readMeetupDismissals(userId));
}
