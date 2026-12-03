import { config } from '@/shared/config';

export async function browserApiRequest(path: string, options?: RequestInit): Promise<Response> {
  const prefix = `${config.apiBase}/`;
  if (!path.startsWith(prefix) || /[\\\r\n\t]/.test(path)) {
    throw new Error('Invalid API destination');
  }

  const destination = new URL(path, window.location.href);
  if (destination.origin !== window.location.origin || !destination.pathname.startsWith(prefix) || destination.hash) {
    throw new Error('Invalid API destination');
  }

  return fetch(path, options);
}
