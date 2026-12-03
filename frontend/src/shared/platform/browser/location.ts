import type { ForegroundLocation } from '../contracts';

export const browserLocation: ForegroundLocation = {
  isAvailable() {
    return typeof navigator !== 'undefined' && Boolean(navigator.geolocation);
  },

  getCurrentPosition(onPosition, onError, options) {
    navigator.geolocation.getCurrentPosition(onPosition, onError, options);
  },

  watchPosition(onPosition, onError, options) {
    const geolocation = navigator.geolocation;
    const watchId = geolocation.watchPosition(onPosition, onError, options);
    let active = true;
    return () => {
      if (!active) return;
      active = false;
      geolocation.clearWatch(watchId);
    };
  },
};
