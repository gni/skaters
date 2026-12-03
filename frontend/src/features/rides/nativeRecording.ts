import { withNativeRecordingSession } from '@/shared/api/client';
import type { NativeRecordingBridge, NativeRideDraft } from '@/shared/platform/native/recording';

/** The UI never supplies an account identity or accesses a session binding. */
export function createNativeRideClient(bridge: NativeRecordingBridge) {
    return {
        inventory(signal?: AbortSignal, verify = false) {
            return withNativeRecordingSession(binding => bridge.inventory(binding), verify ? 'verified' : 'local', signal);
        },
        detail(clientRideId: string, signal?: AbortSignal) {
            return withNativeRecordingSession(binding => bridge.detail(binding, clientRideId), 'local', signal);
        },
        status(signal?: AbortSignal, verify = false, previous?: NativeRideDraft) {
            return withNativeRecordingSession(
                binding => bridge.status(binding, verify ? undefined : previous), verify ? 'verified' : 'local', signal,
            );
        },
        start(localOnly = false) {
            return withNativeRecordingSession(binding => bridge.start(binding, localOnly), localOnly ? 'local' : 'verified');
        },
        stop(clientRideId: string) {
            return withNativeRecordingSession(binding => bridge.stop(binding, clientRideId), 'local');
        },
        stopActive() {
            return withNativeRecordingSession(binding => bridge.stopActive(binding), 'local');
        },
        upload(clientRideId: string, revision: number, title: string) {
            return withNativeRecordingSession(
                binding => bridge.upload(binding, clientRideId, revision, title), 'verified',
            );
        },
        discard(clientRideId: string, revision: number) {
            return withNativeRecordingSession(
                binding => bridge.discard(binding, clientRideId, revision), 'local',
            );
        },
    };
}

export type NativeRideClient = ReturnType<typeof createNativeRideClient>;
