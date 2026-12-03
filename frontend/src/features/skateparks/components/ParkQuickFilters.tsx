import { useState } from 'react';
import { DialogPanel, DialogTitle } from '@headlessui/react';
import { AdjustmentsHorizontalIcon, ArrowPathIcon, CheckIcon, XMarkIcon } from '@heroicons/react/24/outline';
import { useLocale } from '@/shared/i18n/locale';
import { PlatformDialog } from '@/shared/ui/PlatformDialog';
import { INTENT_FILTER_GROUPS, type IntentFilter } from '../spotDNA';

type Props = {
  active: readonly IntentFilter[];
  onToggle: (filter: IntentFilter) => void;
  onReset: () => void;
  counts: Partial<Record<IntentFilter, number>>;
  resultCount: number | null;
  savedCountIncomplete?: boolean;
  prioritizeIndoor?: boolean;
  iconOnly?: boolean;
};

function useFilterLabels(): Record<IntentFilter, string> {
  const { text } = useLocale();
  return {
    lit: text.skateFilterLit,
    indoor: text.skateDNAIndoor,
    outdoor: text.skateFilterOutdoor,
    covered: text.skateFilterCovered,
    concrete: text.skateFilterConcrete,
    asphalt: text.skateFilterAsphalt,
    large: text.skateFilterLarge,
    'open-access': text.skateFilterOpenAccess,
    toilets: text.skateFilterToilets,
    showers: text.skateFilterShowers,
    accessible: text.skateFilterAccessible,
    transport: text.skateFilterTransport,
    smooth: text.skateFilterSmooth,
    transition: text.skateFilterTransition,
    street: text.skateFilterStreet,
    diy: text.skateDNADIY,
    saved: text.skateSaved,
    skated: text.skateSkated,
  };
}

export function ParkActiveFilters({ active, onToggle }: Pick<Props, 'active' | 'onToggle'>) {
  const { text } = useLocale();
  const labels = useFilterLabels();
  if (!active.length) return null;
  return <div className="ds-active-park-filters" role="group" aria-label={text.skateFilters}>
    {active.map(filter => <button key={filter} type="button" className="ds-active-park-filter" aria-label={text.skateFilterRemove.replace('{filter}', () => labels[filter])} onClick={() => onToggle(filter)}>
      <span>{labels[filter]}</span><XMarkIcon className="size-3 shrink-0" aria-hidden="true" />
    </button>)}
  </div>;
}

export default function ParkQuickFilters({ active, onToggle, onReset, counts, resultCount, savedCountIncomplete = false, prioritizeIndoor = false, iconOnly = false }: Props) {
  const { language, text } = useLocale();
  const [open, setOpen] = useState(false);
  const [resetCount, setResetCount] = useState(0);
  const labels = useFilterLabels();
  const groupLabels = {
    environment: text.skateFilterEnvironment,
    surface: text.skateFilterSurface,
    style: text.skateFilterStyle,
    facilities: text.skateFilterFacilities,
    personal: text.skateFilterPersonal,
  };

  return <>
    <button type="button" aria-haspopup="dialog" aria-expanded={open} aria-label={`${text.skateFilters}${active.length ? ` (${active.length})` : ''}`} title={text.skateFilters} data-active={active.length > 0} className={iconOnly ? `ds-btn ds-btn-icon ds-btn-ghost ds-map-toolbar-icon relative shrink-0${active.length ? ' text-accent-text' : ''}` : 'ds-btn ds-btn-secondary ds-park-filter-trigger'} onClick={() => { setResetCount(0); setOpen(true); }}>
      <AdjustmentsHorizontalIcon aria-hidden="true" className="size-4 shrink-0" />
      {!iconOnly && <span>{text.skateFilters}</span>}
      {active.length > 0 && <span aria-hidden="true" className={iconOnly ? 'absolute end-1 top-0.5 text-[10px] font-semibold tabular-nums text-accent-text' : 'ds-park-filter-count'}>{active.length}</span>}
    </button>
    <PlatformDialog open={open} onClose={setOpen} className="relative z-50">
      <div className="workspace-scrim" aria-hidden="true" />
      <div className="ds-dialog-viewport ds-park-filter-viewport">
        <DialogPanel className="ds-modal ds-park-filter-dialog">
          <div className="flex shrink-0 items-center justify-between gap-3">
            <DialogTitle className="ds-h2">{text.skateFilters}</DialogTitle>
            <button type="button" data-autofocus aria-label={text.homeClose} className="ds-btn ds-btn-icon ds-btn-ghost" onClick={() => setOpen(false)}><XMarkIcon aria-hidden="true" className="size-4" /></button>
          </div>
          <div className="ds-park-filter-body">
            <div className="space-y-4">
              {INTENT_FILTER_GROUPS.map(group => {
                const ordered: readonly IntentFilter[] = prioritizeIndoor && group.id === 'environment' ? ['indoor', ...group.filters.filter(filter => filter !== 'indoor')] : group.filters;
                const available = ordered.filter(filter => counts[filter] !== undefined || active.includes(filter));
                if (!available.length) return null;
                return <section key={group.id} aria-label={groupLabels[group.id]}>
                  <h3 className="mb-2 text-xs font-medium text-ink-muted">{groupLabels[group.id]}</h3>
                  <div className="ds-park-filter-grid">
                    {available.map(filter => <button key={filter} type="button" aria-pressed={active.includes(filter)} disabled={!active.includes(filter) && !counts[filter] && !(filter === 'saved' && savedCountIncomplete)} className="ds-btn ds-btn-secondary ds-park-filter-option" onClick={() => onToggle(filter)}>
                      <span className="min-w-0 flex-1">{labels[filter]}</span>
                      <span className="flex shrink-0 items-center gap-1.5">
                        <span className="ds-park-filter-option-count tabular-nums">{(filter === 'saved' && savedCountIncomplete) || (active.includes('saved') && savedCountIncomplete) ? '…' : (counts[filter] ?? 0).toLocaleString(language)}</span>
                        <span className="ds-park-filter-check" aria-hidden="true"><CheckIcon className="ds-park-filter-check-icon size-3.5" /></span>
                      </span>
                    </button>)}
                  </div>
                </section>;
              })}
              {savedCountIncomplete && <p role="status" className="ds-meta">{text.parkActivityUnavailable}</p>}
              <p className="text-xs leading-5 text-ink-muted">{text.skateFilterExplanation}</p>
            </div>
          </div>
          <div className="ds-park-filter-footer">
            <button type="button" className="ds-btn ds-btn-ghost" disabled={active.length === 0} onClick={() => { setResetCount(count => count + 1); onReset(); }}><ArrowPathIcon key={resetCount} className={`size-4 shrink-0${resetCount > 0 ? ' ds-filter-reset-animation' : ''}`} aria-hidden="true" />{text.skateFilterReset}</button>
            <button type="button" className="ds-btn ds-btn-primary" onClick={() => setOpen(false)}><span aria-live="polite" aria-atomic="true">{resultCount === null ? text.homeClose : resultCount === 0 ? text.skateFilterNoResults : (resultCount === 1 ? text.skateFilterShowOne : text.skateFilterShowMany).replace('{count}', () => resultCount.toLocaleString(language))}</span></button>
          </div>
        </DialogPanel>
      </div>
    </PlatformDialog>
  </>;
}
