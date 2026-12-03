import { useState, type ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { CapabilitiesProvider } from '@/shared/api/CapabilitiesContext';
import { AuthProvider } from '@/features/auth';
import { LocationProvider } from '@/features/location';
import { MapMemoryProvider } from '@/features/skateparks';

export function AppProviders({ children }: { children: ReactNode }) {
  const [queryClient] = useState(() => new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: 0, gcTime: 0 },
      mutations: { retry: false },
    },
  }));

  return (
    <QueryClientProvider client={queryClient}>
      <CapabilitiesProvider>
        <AuthProvider>
          <LocationProvider>
            <MapMemoryProvider>{children}</MapMemoryProvider>
          </LocationProvider>
        </AuthProvider>
      </CapabilitiesProvider>
    </QueryClientProvider>
  );
}
