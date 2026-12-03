import { Description, DialogPanel, DialogTitle } from '@headlessui/react';
import { ExclamationTriangleIcon } from '@heroicons/react/24/outline';
import { useLocale } from '@/shared/i18n/locale';
import { PlatformDialog } from './PlatformDialog';

interface ConfirmationDialogProps {
  readonly open: boolean;
  readonly title: string;
  readonly message: string;
  readonly confirmLabel: string;
  readonly destructive?: boolean;
  readonly confirmDisabled?: boolean;
  readonly onConfirm: () => void;
  readonly onCancel: () => void;
}

export function ConfirmationDialog({ open, title, message, confirmLabel, destructive = false, confirmDisabled = false, onConfirm, onCancel }: ConfirmationDialogProps) {
  const { text } = useLocale();

  return <PlatformDialog open={open} onClose={onCancel} className="relative z-50">
    <div className="workspace-scrim" aria-hidden="true" />
    <div className="ds-dialog-viewport overflow-y-auto md:p-4">
      <div className="flex min-h-full items-end justify-center md:items-center">
        <DialogPanel className="ds-modal ds-confirmation-dialog w-full max-w-md space-y-5 rounded-t-xl rounded-b-none md:rounded-xl">
          <DialogTitle className="ds-h2 flex items-start gap-2 wrap-break-word">
            {destructive && <ExclamationTriangleIcon className="mt-0.5 size-5 shrink-0 text-danger" aria-hidden="true" />}
            <span className="min-w-0">{title}</span>
          </DialogTitle>
          <Description as="p" className="whitespace-pre-line wrap-break-word text-sm leading-relaxed text-ink-muted">{message}</Description>
          <div className="grid gap-2 border-t border-border pt-4 sm:flex sm:flex-wrap sm:justify-end">
            <button type="button" data-autofocus className="ds-btn ds-btn-secondary" onClick={onCancel}>{text.homeCancel}</button>
            <button type="button" className={`ds-btn ${destructive ? 'ds-btn-danger' : 'ds-btn-primary'}`} disabled={confirmDisabled} onClick={onConfirm}>{confirmLabel}</button>
          </div>
        </DialogPanel>
      </div>
    </div>
  </PlatformDialog>;
}
