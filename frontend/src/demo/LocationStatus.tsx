import { useSyncExternalStore } from 'react';
import { ArrowTopRightOnSquareIcon, ChevronRightIcon } from '@heroicons/react/24/outline';
import { useLocale } from '@/shared/i18n/locale';
import { InfoHint } from '@/shared/ui/InfoHint';
import { getDemoLocationSource, subscribeDemoLocationSource } from './location';

export function DemoSourceLink({ placement }: { placement: 'sidebar' | 'profile' }) {
  const { language } = useLocale();
  return <a href="https://github.com/gni/skaters" target="_blank" rel="noopener noreferrer" className={placement === 'sidebar' ? 'ds-sidebar-privacy gap-2' : 'ds-settings-link'}>
    <span className="flex min-w-0 items-center gap-2">
      <svg viewBox="0 0 16 16" fill="currentColor" className="size-4 shrink-0" aria-hidden="true"><path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82a7.65 7.65 0 0 1 4 0c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8Z" /></svg>
      {language === 'fr' ? 'Code source sur GitHub' : 'Source code on GitHub'}
    </span>
    {placement === 'profile' && <ChevronRightIcon className="size-4 shrink-0 text-ink-muted" aria-hidden="true" />}
  </a>;
}

export function DemoLocationStatus() {
  const { language } = useLocale();
  const source = useSyncExternalStore(subscribeDemoLocationSource, getDemoLocationSource);
  const label = language === 'fr'
    ? source === 'simulated' ? 'GPS simulé' : source === 'real' ? 'GPS réel' : 'GPS'
    : source === 'simulated' ? 'Simulated GPS' : source === 'real' ? 'Real GPS' : 'GPS';
  const details = language === 'fr'
    ? 'Spots réels. Comptes, partage et activité simulés. Le GPS réel est utilisé sur demande, avec une position fictive à Paris en cas d’indisponibilité.'
    : 'Real skate spots. Simulated accounts, sharing and activity. Real GPS is requested on demand, with a fictional Paris location as fallback.';
  return <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border bg-surface px-3 py-0.5 text-xs text-ink-muted">
    <div className="flex min-w-0 items-center gap-1">
      <span className="min-w-0 truncate">{language === 'fr' ? 'Démo' : 'Demo'} · <span role="status">{label}</span></span>
      <InfoHint message={details} />
    </div>
    <a href="https://skaters.fr/" target="_blank" rel="noopener noreferrer" className="inline-flex min-h-6 shrink-0 items-center gap-1 whitespace-nowrap font-medium text-accent-text underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-accent-ring">
      skaters.fr
      <ArrowTopRightOnSquareIcon aria-hidden="true" className="size-4" />
    </a>
  </div>;
}
