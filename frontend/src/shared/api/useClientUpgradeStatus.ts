import { useCapabilities } from './CapabilitiesContext';
import { getInstalledClientVersion } from '@/shared/platform';
import { getClientUpgradeStatus } from '@/shared/platform/clientVersion';

export function useClientUpgradeStatus() {
  const capabilities = useCapabilities();
  return getClientUpgradeStatus(getInstalledClientVersion(), capabilities?.clientVersionPolicy ?? null);
}
