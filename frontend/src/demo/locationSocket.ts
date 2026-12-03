import { locationPosition, validateLocationBinding, type LocationSocketTransport } from '@/shared/platform/locationSocket';
import { demoLocationViewers } from './liveLocation';
import { SKATERS } from './data';
import { sampleParks } from './catalog';

// Fictional crew members sharing their sample positions with the demo account.
// This adapter never constructs a WebSocket or sends coordinates over the network.
const simulatedSharers = [
  { accountId: 10, sampleIndex: 2 },
  { accountId: 12, sampleIndex: 0 },
  { accountId: 15, sampleIndex: 1 },
];

export const browserLocationSocket: LocationSocketTransport = Object.freeze<LocationSocketTransport>({
  open(binding, callbacks) {
    validateLocationBinding(binding);
    let closed = false;
    let connected = false;
    let timer: number | undefined;

    const publish = () => {
      if (closed || !connected) return;
      for (const sharer of simulatedSharers) {
        if (closed) break;
        const park = sampleParks[sharer.sampleIndex];
        const friend = SKATERS[sharer.accountId - 10];
        if (!park || friend?.relationship !== 'friend') continue;
        callbacks.onMessage(JSON.stringify({
          user_id: sharer.accountId,
          ...locationPosition(park.latitude, park.longitude),
          timestamp: new Date().toISOString(),
        }));
      }
    };

    queueMicrotask(() => {
      if (closed) return;
      connected = true;
      callbacks.onOpen();
      if (closed) return;
      publish();
      if (!closed) timer = window.setInterval(publish, 10000);
    });

    return {
      isOpen: () => connected && !closed,
      sendPosition(latitude, longitude) {
        if (!connected || closed || demoLocationViewers().length === 0) return false;
        try {
          locationPosition(latitude, longitude);
          // Accept the simulated dispatch, but never transmit or retain the position.
          return true;
        } catch { return false; }
      },
      close() {
        if (closed) return;
        closed = true;
        connected = false;
        window.clearInterval(timer);
      },
    };
  },
});
