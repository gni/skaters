import { useLocale } from '@/shared/i18n/locale';
import { NavLink } from 'react-router-dom';
import { MapIcon, BookOpenIcon, UserGroupIcon, UserCircleIcon, ArrowTrendingUpIcon } from '@heroicons/react/24/outline';
import { getNativeOfflineMaps } from '@/shared/platform';

export const workspaceRoutes = [
  { to: '/', label: 'navMap', group: 'navExplore', Icon: MapIcon },
  { to: '/freeride', label: 'navRide', group: 'navActivity', Icon: ArrowTrendingUpIcon },
  { to: '/logbook', label: 'navLogbook', group: 'navActivity', Icon: BookOpenIcon },
  { to: '/crew', label: 'navCrew', group: 'navActivity', Icon: UserGroupIcon },
  { to: '/profile', label: 'navProfile', group: 'navAccount', Icon: UserCircleIcon },
] as const;

const primaryRoutes = workspaceRoutes;

type Placement = 'sidebar' | 'bottom';

export default function Navbar({ placement }: { placement: Placement }) {
  const { text } = useLocale();
  const bottom = placement === 'bottom';

  function renderLink({ to, label, Icon }: (typeof workspaceRoutes)[number]) {
    return <li key={to}>
      <NavLink to={to} end className={bottom ? 'ds-bottom-nav-link' : 'ds-nav-item'}>
        <Icon className="size-5 shrink-0" aria-hidden="true" />
        <span className={bottom ? 'ds-bottom-nav-label' : 'min-w-0'}>{text[label]}</span>
      </NavLink>
    </li>;
  }

  if (bottom) {
    return <nav aria-label={text.workspaceNavigation} className="ds-bottom-nav">
      <ul className="ds-bottom-nav-list">{primaryRoutes.map(renderLink)}</ul>
    </nav>;
  }

  return <nav aria-label={text.workspaceNavigation} className="ds-app-nav-sidebar min-h-0 flex-1 overflow-y-auto">
    <ul>
      {primaryRoutes.map(renderLink)}
      {getNativeOfflineMaps() && <li>
        <NavLink to="/offline-maps" end className="ds-nav-item">
          <MapIcon className="size-5 shrink-0" aria-hidden="true" />
          <span className="min-w-0">{text.offlineMaps}</span>
        </NavLink>
      </li>}
    </ul>
  </nav>;
}
