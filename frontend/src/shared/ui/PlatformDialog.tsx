import { Dialog } from '@headlessui/react';
import type { ReactNode } from 'react';
import { NativeBackPriority, useNativeBackHandler } from '@/shared/platform/native/back';

interface PlatformDialogProps {
  readonly open: boolean;
  readonly onClose: (open: boolean) => void;
  readonly className?: string;
  readonly children: ReactNode;
}

export function PlatformDialog({ open, onClose, className, children }: PlatformDialogProps) {
  useNativeBackHandler(open, () => {
    // Consume Back even if the existing close callback refuses dismissal
    // while a save, check-in or other protected operation is pending.
    onClose(false);
    return true;
  }, NativeBackPriority.dialog);

  return <Dialog open={open} onClose={onClose} className={className}>{children}</Dialog>;
}
