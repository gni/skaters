import { createContext, useCallback, useContext, useEffect, useId, useMemo, useState, type ReactNode } from 'react';
import { CheckCircleIcon, ExclamationCircleIcon, XMarkIcon } from '@heroicons/react/24/outline';
import { useLocale } from '@/shared/i18n/locale';

type ToastKind = 'info' | 'success' | 'error';
type ToastEntry = { id: string; message: string; kind: ToastKind; announce: boolean; onDismiss?: () => void };
type ToastRegistry = { register: (entry: ToastEntry) => void; remove: (id: string) => void };
const ToastContext = createContext<ToastRegistry | null>(null);

export function ToastProvider({ children }: { children: ReactNode }) {
  const { text } = useLocale();
  const [entries, setEntries] = useState<ToastEntry[]>([]);
  const register = useCallback((entry: ToastEntry) => {
    setEntries(previous => [...previous.filter(item => item.id !== entry.id), entry]);
  }, []);
  const remove = useCallback((id: string) => {
    setEntries(previous => previous.filter(item => item.id !== id));
  }, []);
  const registry = useMemo(() => ({ register, remove }), [register, remove]);

  return <ToastContext.Provider value={registry}>
    {children}
    <div className="ds-toast-region">
      {entries.map(entry => <div key={entry.id} className="ds-toast" data-dismissible={Boolean(entry.onDismiss)} data-kind={entry.kind}>
        {entry.kind === 'error' && <ExclamationCircleIcon className="size-4 shrink-0 text-danger" aria-hidden="true" />}
        {entry.kind === 'success' && <CheckCircleIcon className="size-4 shrink-0 text-success" aria-hidden="true" />}
        <p role={entry.announce ? (entry.kind === 'error' ? 'alert' : 'status') : undefined} aria-hidden={entry.announce ? undefined : true} className="min-w-0 wrap-break-word text-sm">{entry.message}</p>
        {entry.onDismiss && <button type="button" className="ds-btn ds-btn-icon ds-btn-ghost" aria-label={text.homeClose} title={text.homeClose} onClick={entry.onDismiss}><XMarkIcon className="size-4" aria-hidden="true" /></button>}
      </div>)}
    </div>
  </ToastContext.Provider>;
}

interface ToastNoticeProps {
  message: string;
  kind?: ToastKind;
  duration?: number;
  announce?: boolean;
  onDismiss?: () => void;
}

export function ToastNotice({ message, kind = 'info', duration = kind === 'error' ? 6000 : kind === 'success' ? 4000 : 0, announce = true, onDismiss }: ToastNoticeProps) {
  const registry = useContext(ToastContext);
  const id = useId();
  const register = registry?.register;
  const remove = registry?.remove;

  useEffect(() => {
    if (!register || !remove || !message) return;
    let timer: number | undefined;
    const dismiss = () => {
      if (timer !== undefined) window.clearTimeout(timer);
      remove(id);
      onDismiss?.();
    };
    register({ id, message, kind, announce, onDismiss: duration > 0 || onDismiss ? dismiss : undefined });
    if (duration > 0) timer = window.setTimeout(dismiss, duration);
    return () => {
      if (timer !== undefined) window.clearTimeout(timer);
      remove(id);
    };
  }, [register, remove, id, message, kind, announce, onDismiss, duration]);

  return null;
}
