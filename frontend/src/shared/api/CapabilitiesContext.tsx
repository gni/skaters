import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { getCapabilities } from './client';
import { getConnectivityHint, subscribeToConnectivity } from '@/shared/platform';
import { parseClientVersionPolicy, type ClientVersionPolicy } from '@/shared/platform/clientVersion';

const featureKeys = ['public_registration', 'youth_registration', 'live_location', 'meetups', 'guardian_pairing'] as const;
type Capabilities = Record<(typeof featureKeys)[number], boolean> & { clientVersionPolicy: ClientVersionPolicy | null };
const CapabilitiesContext = createContext<Capabilities | null>(null);

function parseCapabilities(value: unknown): Capabilities | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const fields = value as Record<string, unknown>;
  if (!featureKeys.every((key) => Object.hasOwn(fields, key) && typeof fields[key] === 'boolean')) return null;
  return {
    public_registration: fields.public_registration === true,
    youth_registration: fields.public_registration === true && fields.youth_registration === true,
    live_location: fields.live_location === true,
    meetups: fields.meetups === true,
    guardian_pairing: fields.guardian_pairing === true,
    clientVersionPolicy: parseClientVersionPolicy(fields),
  };
}

export function CapabilitiesProvider({ children }: { children: ReactNode }) {
  const [capabilities, setCapabilities] = useState<Capabilities | null>(null);

  useEffect(() => {
    let controller: AbortController | undefined;
    let previous = getConnectivityHint();
    function load() {
      controller?.abort();
      const request = new AbortController();
      controller = request;
      void getCapabilities(request.signal).then(value => {
        if (!request.signal.aborted) setCapabilities(parseCapabilities(value));
      }).catch(() => {
        if (!request.signal.aborted) setCapabilities(null);
      });
    }
    const release = subscribeToConnectivity(() => {
      const current = getConnectivityHint();
      const reconnected = previous === 'offline' && current === 'possibly-online';
      previous = current;
      if (reconnected) load();
    });
    load();
    return () => {
      release();
      controller?.abort();
    };
  }, []);

  return <CapabilitiesContext.Provider value={capabilities}>{children}</CapabilitiesContext.Provider>;
}

export function useCapabilities() {
  return useContext(CapabilitiesContext);
}
