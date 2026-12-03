import type { ForegroundLocation } from '@/shared/platform/contracts';

export type DemoLocationSource = 'idle' | 'real' | 'simulated';
let source: DemoLocationSource = 'idle';
const listeners = new Set<() => void>();
const simulatedPositions = new WeakSet<GeolocationPosition>();

export function getDemoLocationSource(): DemoLocationSource { return source; }
export function subscribeDemoLocationSource(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
export function isSimulatedPosition(position: GeolocationPosition): boolean {
  return simulatedPositions.has(position);
}

function deliver(position: GeolocationPosition, callback: PositionCallback) {
  const next = isSimulatedPosition(position) ? 'simulated' : 'real';
  if (source !== next) {
    source = next;
    for (const listener of listeners) listener();
  }
  callback(position);
}

// Fictional departure point near the Paris sample activity.
function samplePosition(): GeolocationPosition {
  const values = {
    latitude: 48.8667, longitude: 2.3533, accuracy: 10,
    altitude: null, altitudeAccuracy: null, heading: null, speed: 0,
  };
  const timestamp = Date.now();
  const coords = { ...values, toJSON: () => ({ ...values }) };
  const position = { coords, timestamp, toJSON: () => ({ coords: values, timestamp }) };
  simulatedPositions.add(position);
  return position;
}

function realProvider(): Geolocation | undefined {
  try { return window.isSecureContext ? navigator.geolocation : undefined; }
  catch { return undefined; }
}

function requestOptions(options?: PositionOptions): PositionOptions {
  return { ...options, timeout: Math.min(options?.timeout ?? 8000, 8000) };
}

function validPosition(position: GeolocationPosition): boolean {
  const { latitude, longitude, accuracy } = position.coords;
  return Number.isFinite(latitude) && Math.abs(latitude) <= 90 &&
    Number.isFinite(longitude) && Math.abs(longitude) <= 180 &&
    Number.isFinite(accuracy) && accuracy >= 0;
}

export const browserLocation: ForegroundLocation = {
  isAvailable() { return true; },

  getCurrentPosition(onPosition, _onError, options) {
    const provider = realProvider();
    if (!provider) { queueMicrotask(() => deliver(samplePosition(), onPosition)); return; }
    let settled = false;
    let timer: number | undefined;
    const finish = (position: GeolocationPosition) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      deliver(position, onPosition);
    };
    const fallback = () => finish(samplePosition());
    const settings = requestOptions(options);
    timer = window.setTimeout(fallback, 12000);
    try {
      provider.getCurrentPosition(position => {
        if (!settled) finish(validPosition(position) ? position : samplePosition());
      }, fallback, settings);
    } catch { queueMicrotask(fallback); }
  },

  watchPosition(onPosition, onError, options) {
    const provider = realProvider();
    let mode: 'pending' | 'real' | 'simulated' | 'stopped' = 'pending';
    let watchId: number | undefined;
    let deadline: number | undefined;
    let sampleTimer: number | undefined;
    const releaseReal = () => {
      window.clearTimeout(deadline);
      if (watchId !== undefined) provider?.clearWatch(watchId);
      watchId = undefined;
    };
    const stop = () => {
      mode = 'stopped';
      releaseReal();
      window.clearInterval(sampleTimer);
    };
    const fallback = () => {
      if (mode !== 'pending') return;
      mode = 'simulated';
      releaseReal();
      const emit = () => { if (mode === 'simulated') deliver(samplePosition(), onPosition); };
      emit();
      if (mode === 'simulated') sampleTimer = window.setInterval(emit, 5000);
    };
    if (!provider) { queueMicrotask(fallback); return stop; }
    deadline = window.setTimeout(fallback, 12000);
    try {
      const id = provider.watchPosition(position => {
        if (mode !== 'pending' && mode !== 'real') return;
        if (!validPosition(position)) { if (mode === 'pending') fallback(); return; }
        mode = 'real';
        window.clearTimeout(deadline);
        deliver(position, onPosition);
      }, error => {
        if (mode === 'pending') fallback();
        else if (mode === 'real') { stop(); onError(error); }
      }, requestOptions(options));
      // A synchronous provider callback may already have selected fallback.
      if (mode === 'pending' || mode === 'real') watchId = id;
      else provider.clearWatch(id);
    } catch { queueMicrotask(fallback); }
    return stop;
  },
};
