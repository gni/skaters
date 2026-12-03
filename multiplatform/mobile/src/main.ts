import { createMobileNativeServices } from './native-services';
import { startMobileApplication } from './runtime';
import './startup.css';

const container = document.getElementById('root');
if (!container) throw new Error('Application root unavailable');

const french = navigator.language.toLowerCase().startsWith('fr');
document.documentElement.lang = french ? 'fr' : 'en';
const status = container.querySelector('[role="status"]');
if (status) status.textContent = french ? 'Démarrage de Skaters…' : 'Starting Skaters…';

void startMobileApplication(container, createMobileNativeServices()).catch(() => {
  const main = document.createElement('main');
  main.className = 'native-startup-error';
  main.setAttribute('role', 'alert');
  const title = document.createElement('h1');
  title.textContent = french ? 'Impossible de démarrer Skaters' : 'Unable to start Skaters';
  const description = document.createElement('p');
  description.textContent = french
    ? 'Fermez puis relancez complètement l’application. Si le problème persiste, contactez votre administrateur.'
    : 'Completely close and reopen the application. If the problem persists, contact your administrator.';
  main.append(title, description);
  container.replaceChildren(main);
});
