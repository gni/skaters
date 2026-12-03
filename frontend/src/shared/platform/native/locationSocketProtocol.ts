import { MAX_LOCATION_MESSAGE_BYTES } from '../locationSocket';

export const MAX_LOCATION_PENDING_MESSAGES = 32;

export type NativeLocationSocketRequest =
  | { operation: 'open'; id: string; binding: string }
  | { operation: 'poll'; id: string }
  | { operation: 'setBroadcasting'; id: string; enabled: boolean }
  | { operation: 'sendPosition'; id: string; latitude: number; longitude: number }
  | { operation: 'close'; id: string };

export interface NativeLocationSocketTransport {
  request(request: NativeLocationSocketRequest): Promise<unknown>;
}

export interface NativeLocationSocketSnapshot {
  readonly state: 'connecting' | 'open' | 'closed';
  readonly messages: readonly string[];
}

const encoder = new TextEncoder();
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function invalid(): never {
  throw new Error('Invalid native location response');
}

function record(value: unknown, fields: readonly string[]): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return invalid();
  const result = value as Record<string, unknown>;
  if (Object.keys(result).length !== fields.length || !fields.every(key => Object.hasOwn(result, key))) return invalid();
  return result;
}

export function validateLocationConnectionId(id: string): void {
  if (!uuidPattern.test(id)) throw new Error('Invalid location connection identifier');
}

export function createLocationConnectionId(): string {
  // Use native WebView cryptographic randomness, including custom-scheme hosts.
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
  const id = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  validateLocationConnectionId(id);
  return id;
}

export function parseLocationAcknowledgment(value: unknown): boolean {
  const result = record(value, ['accepted']);
  if (typeof result.accepted !== 'boolean') return invalid();
  return result.accepted;
}

export function parseLocationSnapshot(value: unknown): NativeLocationSocketSnapshot {
  const result = record(value, ['state', 'messages']);
  const { state, messages } = result;
  if (state !== 'connecting' && state !== 'open' && state !== 'closed') return invalid();
  if (!Array.isArray(messages) || messages.length > MAX_LOCATION_PENDING_MESSAGES ||
      (state !== 'open' && messages.length !== 0)) return invalid();
  const validated: string[] = [];
  for (const message of messages as unknown[]) {
    if (typeof message !== 'string' || message.length === 0 || message.length > MAX_LOCATION_MESSAGE_BYTES ||
        encoder.encode(message).byteLength > MAX_LOCATION_MESSAGE_BYTES) return invalid();
    validated.push(message);
  }
  return Object.freeze({ state, messages: Object.freeze(validated) });
}
