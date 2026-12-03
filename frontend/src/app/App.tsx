import { AppProviders } from './providers';
import { AppRouter } from './router';
import ClientUpgradeGate from './layouts/ClientUpgradeGate';

export default function App() {
  return (
    <AppProviders>
      <ClientUpgradeGate><AppRouter /></ClientUpgradeGate>
    </AppProviders>
  );
}
