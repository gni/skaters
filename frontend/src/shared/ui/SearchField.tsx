import { MagnifyingGlassIcon } from '@heroicons/react/24/outline';
import type { ReactNode } from 'react';

export function SearchField({ children, shortcut }: { children: ReactNode; shortcut?: string }) {
  return <span className="ds-search-field">
    <MagnifyingGlassIcon className="ds-search-icon size-4" aria-hidden="true" />
    {children}
    {shortcut && <kbd className="ds-kbd" aria-hidden="true">{shortcut}</kbd>}
  </span>;
}
