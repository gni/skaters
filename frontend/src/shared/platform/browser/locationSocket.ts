import {
  LOCATION_SOCKET_PROTOCOL,
  MAX_LOCATION_MESSAGE_BYTES,
  locationPosition,
  validateLocationBinding,
  type LocationSocketTransport,
} from '../locationSocket';

export const browserLocationSocket: LocationSocketTransport = Object.freeze<LocationSocketTransport>({
  open(binding, callbacks) {
    validateLocationBinding(binding);
    if (window.location.protocol !== 'https:' || typeof WebSocket === 'undefined') {
      throw new Error('Secure live location transport unavailable');
    }
    const endpoint = new URL('/location/ws', window.location.origin);
    endpoint.protocol = 'wss:';
    const socket = new WebSocket(endpoint, [LOCATION_SOCKET_PROTOCOL, `skaters.session.${binding}`]);
    const encoder = new TextEncoder();
    let closed = false;

    function detach() {
      socket.onopen = null;
      socket.onmessage = null;
      socket.onclose = null;
    }

    function isOpen(): boolean {
      return !closed && socket.readyState === WebSocket.OPEN && socket.protocol === LOCATION_SOCKET_PROTOCOL;
    }

    socket.onopen = () => {
      if (closed) return;
      if (socket.protocol !== LOCATION_SOCKET_PROTOCOL) {
        socket.close(4002, 'Invalid location protocol');
        return;
      }
      callbacks.onOpen();
    };

    socket.onmessage = event => {
      if (!isOpen()) return;
      if (typeof event.data !== 'string' || event.data.length > MAX_LOCATION_MESSAGE_BYTES ||
          encoder.encode(event.data).byteLength > MAX_LOCATION_MESSAGE_BYTES) {
        socket.close(4002, 'Invalid location message');
        return;
      }
      callbacks.onMessage(event.data);
    };

    socket.onclose = () => {
      if (closed) return;
      closed = true;
      detach();
      callbacks.onClose();
    };

    return Object.freeze({
      isOpen,
      sendPosition(latitude: number, longitude: number): boolean {
        if (!isOpen() || socket.bufferedAmount !== 0) return false;
        try {
          socket.send(JSON.stringify(locationPosition(latitude, longitude)));
          return true;
        } catch {
          return false;
        }
      },
      close() {
        if (closed) return;
        closed = true;
        detach();
        if (socket.readyState === WebSocket.CONNECTING || socket.readyState === WebSocket.OPEN) socket.close();
      },
    });
  },
});
