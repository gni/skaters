const KEY = 'skaters:first-run-setup:v1';
let dismissedOwner: number | null = null;

/** A tab-local dismissal marker, never a credential or profile draft. */
export function isFirstRunSetupDismissed(owner: number): boolean {
    if (dismissedOwner === owner) return true;
    try { return sessionStorage.getItem(KEY) === String(owner); }
    catch { return false; }
}

export function dismissFirstRunSetup(owner: number): void {
    dismissedOwner = owner;
    try { sessionStorage.setItem(KEY, String(owner)); }
    catch { /* The in-memory marker still covers route changes. */ }
}

/** Reset when authentication ends or a new credential operation starts. */
export function clearFirstRunSetup(): void {
    dismissedOwner = null;
    try { sessionStorage.removeItem(KEY); }
    catch { /* Storage may be unavailable. */ }
}

export function isFirstRunProfile(profile: { username?: string | null; country_code?: string | null }): boolean {
    return profile.username === null && profile.country_code === null;
}
