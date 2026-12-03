const KEY = 'skaters:live-location-resume:v2';
const LEGACY_KEY = 'skaters:live-location-resume:v1';
let resumeSuppressed = false;

type ViewerGrant = { id: number; expires_at: string };

function grantSignature(viewers: readonly ViewerGrant[]): string {
  return JSON.stringify(viewers.filter(viewer => Date.parse(viewer.expires_at) > Date.now()).map(viewer => [viewer.id, Date.parse(viewer.expires_at)] as const).sort((a, b) => a[0] - b[0]));
}

export function rememberBroadcast(userId: number, viewers: readonly ViewerGrant[]): void {
  const grants = grantSignature(viewers);
  if (viewers.filter(viewer => Date.parse(viewer.expires_at) > Date.now()).length !== 1) {
    forgetBroadcast();
    return;
  }
  try {
    sessionStorage.setItem(KEY, JSON.stringify({ userId, grants }));
    resumeSuppressed = false;
  } catch {
    resumeSuppressed = true;
  }
}

export function canResumeBroadcast(userId: number, viewers: readonly ViewerGrant[]): boolean {
  if (resumeSuppressed || viewers.filter(viewer => Date.parse(viewer.expires_at) > Date.now()).length !== 1) return false;
  try {
    const raw = sessionStorage.getItem(KEY);
    if (!raw || raw.length > 65536) return false;
    const saved = JSON.parse(raw);
    const grants = grantSignature(viewers);
    return saved?.userId === userId && grants !== '[]' && saved.grants === grants;
  } catch { return false; }
}

export function discardBroadcastForOtherAccount(userId?: number): void {
  try {
    sessionStorage.removeItem(LEGACY_KEY);
    const raw = sessionStorage.getItem(KEY);
    if (raw && (userId === undefined || JSON.parse(raw)?.userId !== userId)) sessionStorage.removeItem(KEY);
  } catch { forgetBroadcast(); }
}

export function forgetBroadcast(): void {
  resumeSuppressed = true;
  try { sessionStorage.removeItem(KEY); } catch { /* Optional recovery. */ }
}
