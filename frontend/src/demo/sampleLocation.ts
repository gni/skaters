/** The static demo uses simulated positions instead of device GPS. */
export function isDemoSampleLocation(): boolean {
  return import.meta.env.VITE_STATIC_DEMO === '1';
}
