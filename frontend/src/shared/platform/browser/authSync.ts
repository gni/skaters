export type AuthTransition = 'signed-out' | 'session-changed' | 'account-deleted';

const KEY = 'skaters:auth-sync:v1';
type AuthSignal = { type: AuthTransition; sender: string; at: number; deletedAccountId?: number };
let sender: string | undefined;
let lastSent = 0;

function senderId(): string {
  return sender ??= Array.from(crypto.getRandomValues(new Uint8Array(16)), value => value.toString(16).padStart(2, '0')).join('');
}

function parseSignal(value: unknown): AuthSignal | null {
  if (!value || typeof value !== 'object') return null;
  const { type, sender, at, deletedAccountId } = value as Record<string, unknown>;
  if ((type !== 'signed-out' && type !== 'session-changed' && type !== 'account-deleted') ||
      typeof sender !== 'string' || !/^[a-f0-9]{32}$/.test(sender) ||
      typeof at !== 'number' || !Number.isSafeInteger(at) || at <= 0) return null;
  if (type === 'account-deleted') {
    if (typeof deletedAccountId !== 'number' || !Number.isSafeInteger(deletedAccountId) || deletedAccountId <= 0) return null;
    return { type, sender, at, deletedAccountId };
  }
  return { type, sender, at };
}

export function publishBrowserAuthTransition(type: AuthTransition, deletedAccountId?: number): void {
  lastSent = Math.max(Date.now(), lastSent + 1);
  const signal: AuthSignal = { type, sender: senderId(), at: lastSent, ...(type === 'account-deleted' ? { deletedAccountId } : {}) };
  try {
    const channel = new BroadcastChannel(KEY);
    try { channel.postMessage(signal); }
    finally { channel.close(); }
  } catch { /* The storage transport may still be available. */ }
  // Use both transports because individual tabs may have different storage or channel restrictions.
  try {
    localStorage.setItem(KEY, JSON.stringify(signal));
    // Deliver the deletion event without retaining the deleted account ID in storage.
    if (type === 'account-deleted') localStorage.removeItem(KEY);
  } catch { /* Cross-tab delivery is optional when browser storage is blocked. */ }
}

export function subscribeBrowserAuthTransitions(listener: (type: AuthTransition, deletedAccountId?: number) => void): () => void {
  const ownSender = senderId();
  const received = new Map<string, number>();
  const receive = (value: unknown) => {
    const signal = parseSignal(value);
    if (!signal || signal.sender === ownSender || signal.at <= (received.get(signal.sender) ?? 0)) return;
    received.delete(signal.sender);
    received.set(signal.sender, signal.at);
    if (received.size > 64) {
      const oldest = received.keys().next().value;
      if (oldest !== undefined) received.delete(oldest);
    }
    listener(signal.type, signal.deletedAccountId);
  };
  let channel: BroadcastChannel | null = null;
  try {
    channel = new BroadcastChannel(KEY);
    channel.onmessage = event => receive(event.data);
  } catch { /* Storage events remain available independently. */ }
  const onStorage = (event: StorageEvent) => {
    if (event.key !== KEY || !event.newValue || event.newValue.length > 256) return;
    let value: unknown;
    try { value = JSON.parse(event.newValue); }
    catch { return; }
    receive(value);
  };
  window.addEventListener('storage', onStorage);
  return () => {
    channel?.close();
    window.removeEventListener('storage', onStorage);
    received.clear();
  };
}
