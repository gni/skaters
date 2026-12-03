import type { BroadcastStatus } from './LocationContext';

export const broadcastStatusMessage = {
  idle: 'crewNotSharing',
  starting: 'crewBroadcastStarting',
  active: 'crewSharing',
  paused: 'crewSharingPaused',
  'permission-denied': 'crewBroadcastPermissionDenied',
  'position-unavailable': 'crewBroadcastPositionUnavailable',
  'connection-failed': 'crewBroadcastConnectionFailed',
  'access-granted': 'crewBroadcastGranted',
} as const satisfies Record<BroadcastStatus, string>;

export function isBroadcastFailure(status: BroadcastStatus): boolean {
  return status === 'permission-denied' || status === 'position-unavailable' || status === 'connection-failed';
}
