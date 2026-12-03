import {
  locationPosition,
  validateLocationBinding,
  type LocationSocketConnection,
  type LocationSocketTransport,
} from '../locationSocket';
import {
  createLocationConnectionId,
  parseLocationAcknowledgment,
  parseLocationSnapshot,
  type NativeLocationSocketTransport,
  type NativeLocationSocketRequest,
} from './locationSocketProtocol';

const POLL_INTERVAL_MS = 1000;
const OPEN_TIMEOUT_MS = 45_000;
const POLL_TIMEOUT_MS = 5000;
const CONTROL_TIMEOUT_MS = 5000;

export interface NativeLocationSocketAdapter extends LocationSocketTransport {
  dispose(): void;
}

/** No generic native events, arbitrary socket URLs or automatic broadcasting. */
export function createNativeLocationSocketAdapter(transport: NativeLocationSocketTransport): NativeLocationSocketAdapter {
  let disposed = false;
  let active: LocationSocketConnection | null = null;

  const adapter: NativeLocationSocketAdapter = {
    open(binding, callbacks) {
      validateLocationBinding(binding);
      if (disposed || active !== null) throw new Error('Native location connection unavailable');
      const id = createLocationConnectionId();
      let closed = false;
      let opened = false;
      let broadcasting = false;
      let authorizing = false;
      let sending = false;
      let pollDeadline: ReturnType<typeof setTimeout> | undefined;
      let pollTimer: ReturnType<typeof setTimeout> | undefined;
      let openTimer: ReturnType<typeof setTimeout> | undefined;

      async function closeNative(): Promise<void> {
        try { await transport.request({ operation: 'close', id }); }
        catch { /* A closed or unavailable host cannot acknowledge local cancellation. */ }
      }

      function finish(notify: boolean): void {
        if (closed) return;
        closed = true;
        opened = false;
        broadcasting = false;
        if (pollTimer !== undefined) clearTimeout(pollTimer);
        if (pollDeadline !== undefined) clearTimeout(pollDeadline);
        if (openTimer !== undefined) clearTimeout(openTimer);
        if (active === connection) active = null;
        void closeNative();
        if (notify) callbacks.onClose();
      }

      function isOpen(): boolean { return opened && !closed && !disposed; }

      async function requestControl(request: NativeLocationSocketRequest): Promise<unknown> {
        let deadline: ReturnType<typeof setTimeout> | undefined;
        try {
          return await Promise.race([
            transport.request(request),
            new Promise<never>((_, reject) => {
              deadline = setTimeout(() => reject(new Error('Native location control timed out')), CONTROL_TIMEOUT_MS);
            }),
          ]);
        } finally {
          if (deadline !== undefined) clearTimeout(deadline);
        }
      }

      async function poll(): Promise<void> {
        if (closed) return;
        pollDeadline = setTimeout(() => finish(true), POLL_TIMEOUT_MS);
        try {
          const snapshot = parseLocationSnapshot(await transport.request({ operation: 'poll', id }));
          if (closed) return;
          if (snapshot.state === 'closed' || (opened && snapshot.state !== 'open')) {
            finish(true);
            return;
          }
          if (snapshot.state === 'open' && !opened) {
            opened = true;
            if (openTimer !== undefined) clearTimeout(openTimer);
            callbacks.onOpen();
          }
          for (const message of snapshot.messages) {
            if (closed) return;
            callbacks.onMessage(message);
          }
          if (!closed) pollTimer = setTimeout(() => { void poll(); }, POLL_INTERVAL_MS);
        } catch {
          finish(true);
        } finally {
          if (pollDeadline !== undefined) clearTimeout(pollDeadline);
          pollDeadline = undefined;
        }
      }

      async function start(): Promise<void> {
        if (closed) return;
        try {
          const accepted = parseLocationAcknowledgment(await transport.request({ operation: 'open', id, binding }));
          if (!accepted) throw new Error('Native location connection rejected');
          if (!closed) void poll();
        } catch {
          finish(true);
        } finally {
          // Cover a close that arrived before the native open reservation.
          if (closed) void closeNative();
        }
      }

      const connection: LocationSocketConnection = Object.freeze({
        isOpen,
        async authorizeBroadcasting(): Promise<boolean> {
          if (!isOpen() || authorizing) return false;
          if (broadcasting) return true;
          authorizing = true;
          try {
            const accepted = parseLocationAcknowledgment(await requestControl({ operation: 'setBroadcasting', id, enabled: true }));
            if (!isOpen()) return false;
            broadcasting = accepted;
            return accepted;
          } catch {
            finish(true);
            return false;
          } finally {
            authorizing = false;
          }
        },
        sendPosition(latitude: number, longitude: number): boolean {
          if (!isOpen() || !broadcasting || sending) return false;
          let position: Readonly<{ latitude: number; longitude: number }>;
          try { position = locationPosition(latitude, longitude); }
          catch { return false; }
          sending = true;
          void (async () => {
            try {
              parseLocationAcknowledgment(await requestControl({ operation: 'sendPosition', id, ...position }));
            } catch {
              finish(true);
            } finally {
              sending = false;
            }
          })();
          // Accepted by this adapter for immediate dispatch, not delivery confirmation.
          return true;
        },
        close() { finish(false); },
      });

      active = connection;
      openTimer = setTimeout(() => {
        if (!opened && !closed) finish(true);
      }, OPEN_TIMEOUT_MS);
      // Callbacks must not fire before the connection handle is returned.
      void Promise.resolve().then(start);
      return connection;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      active?.close();
    },
  };
  return Object.freeze(adapter);
}
