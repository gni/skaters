import { useId } from 'react';
import { Popover, PopoverButton, PopoverPanel } from '@headlessui/react';
import { InformationCircleIcon, ExclamationTriangleIcon } from '@heroicons/react/24/outline';
import { useLocale } from '@/shared/i18n/locale';

interface InfoHintProps {
  message: string;
  warning?: boolean;
  descriptionId?: string;
}

export function InfoHint({ message, warning = false, descriptionId }: InfoHintProps) {
  const { text } = useLocale();
  const generatedId = useId();
  const id = descriptionId ?? generatedId;
  const label = warning ? text.infoSafety : text.infoDetails;
  const Icon = warning ? ExclamationTriangleIcon : InformationCircleIcon;

  return <Popover as="span" className="inline-flex shrink-0 align-middle" onClick={event => event.stopPropagation()} onPointerDown={event => event.stopPropagation()}>
    <span id={id} className="sr-only">{message}</span>
    <PopoverButton type="button" className="ds-info-hint" aria-label={label} aria-describedby={id} title={message}>
      <Icon className={`size-3.5 shrink-0 ${warning ? 'text-danger' : 'text-ink-muted'}`} aria-hidden="true" />
    </PopoverButton>
    <PopoverPanel anchor="bottom end" portal className="z-[1100] w-72 max-w-[calc(100vw-2rem)] rounded-lg border border-border bg-surface-overlay p-3 text-start text-sm leading-relaxed text-ink shadow-lg wrap-break-word [--anchor-gap:6px] [--anchor-padding:12px]" onClick={event => event.stopPropagation()} onPointerDown={event => event.stopPropagation()} onWheel={event => event.stopPropagation()}>
      <span className="block whitespace-pre-line">{message}</span>
    </PopoverPanel>
  </Popover>;
}
