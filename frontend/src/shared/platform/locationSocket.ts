export const LOCATION_SOCKET_PROTOCOL = 'skaters.location.v1';
export const MAX_LOCATION_MESSAGE_BYTES = 1024;

export interface LocationSocketCallbacks {
  onOpen(): void;
  onMessage(message: string): void;
  onClose(): void;
}

export interface LocationSocketConnection {
  isOpen(): boolean;
  /** Native transports require explicit per-connection authorization before sending coordinates. */
  authorizeBroadcasting?(): Promise<boolean>;
  /** Returns whether the transport accepted the update, not whether a viewer received it. */
  sendPosition(latitude: number, longitude: number): boolean;
  /** Idempotent. Local closure suppresses subsequent callbacks. */
  close(): void;
}

export interface LocationSocketTransport {
  /** Returns a closable connection immediately, including while connecting. */
  open(binding: string, callbacks: LocationSocketCallbacks): LocationSocketConnection;
}

export function validateLocationBinding(binding: string): void {
  if (!/^[0-9a-f]{64}$/.test(binding)) throw new Error('Invalid location session binding');
}

export function locationPosition(latitude: number, longitude: number): Readonly<{ latitude: number; longitude: number }> {
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude) ||
      Math.abs(latitude) > 90 || Math.abs(longitude) > 180) {
    throw new Error('Invalid location coordinates');
  }
  return Object.freeze({ latitude: Number(latitude.toFixed(3)), longitude: Number(longitude.toFixed(3)) });
}
