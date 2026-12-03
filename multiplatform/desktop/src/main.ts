import { startDesktopApplication } from './runtime';
import './startup.css';

const container = document.getElementById('root');
if (!container) throw new Error('Application root unavailable');

const french = navigator.language.toLowerCase().startsWith('fr');
document.documentElement.lang = french ? 'fr' : 'en';
const status = container.querySelector('[role="status"]');
if (status) status.textContent = french ? 'Démarrage de Skaters…' : 'Starting Skaters…';

void startDesktopApplication(container).catch(() => {
  const main = document.createElement('main');
  main.className = 'native-startup-error';
  const title = document.createElement('h1');
  title.textContent = french ? 'Impossible de démarrer Skaters' : 'Unable to start Skaters';
  const description = document.createElement('p');
  description.textContent = french
    ? 'Fermez puis relancez l’application. Si le problème persiste, contactez votre administrateur.'
    : 'Close and reopen the application. If the problem persists, contact your administrator.';
  main.setAttribute('role', 'alert');
  main.append(title, description);
  container.replaceChildren(main);
});
