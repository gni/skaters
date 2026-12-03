import type { LocationShare, UserPublic } from '@/shared/api/contracts';

// All grants belong to fictional accounts and exist only in this page's memory.
const grants = new Map<number, LocationShare>();
const revisions = new Map<number, number>();
let nextGrantId = 1;

export function demoLocationViewers(): LocationShare[] {
  return [...grants.values()].filter(grant => Date.parse(grant.expires_at) > Date.now());
}

export function demoLocationRevision(friendId: number): string {
  return (revisions.get(friendId) ?? 0).toString(16).padStart(32, '0');
}

function advanceRevision(friendId: number): void {
  revisions.set(friendId, (revisions.get(friendId) ?? 0) + 1);
}

export function grantDemoLocation(viewer: UserPublic): LocationShare {
  const grant: LocationShare = {
    id: grants.get(viewer.id)?.id ?? nextGrantId++,
    viewer,
    expires_at: new Date(Date.now() + 3600000).toISOString(),
  };
  grants.set(viewer.id, grant);
  advanceRevision(viewer.id);
  return grant;
}

export function revokeDemoLocation(friendId: number): void {
  grants.delete(friendId);
  advanceRevision(friendId);
}
