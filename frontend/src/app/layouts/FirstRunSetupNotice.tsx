import { useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { XMarkIcon } from '@heroicons/react/24/outline';
import { useAuth } from '@/features/auth';
import { getSessionGeneration } from '@/shared/api/client';
import { useLocale } from '@/shared/i18n/locale';
import { dismissFirstRunSetup, isFirstRunProfile, isFirstRunSetupDismissed } from '@/shared/privacy/firstRunSetup';

/** Keep onboarding optional and outside the map's immersive workspace. */
export default function FirstRunSetupNotice({ owner }: { owner: number }) {
    const { user, sessionEpoch, sessionCheckFailed, sessionRecovering, sessionRecoveryFailed } = useAuth();
    const { text } = useLocale();
    const { pathname, search } = useLocation();
    const [dismissed, setDismissed] = useState(() => isFirstRunSetupDismissed(owner));
    if (dismissed || !user || user.id !== owner || sessionEpoch === null || sessionEpoch !== getSessionGeneration() || sessionCheckFailed || sessionRecovering || sessionRecoveryFailed || !isFirstRunProfile(user.profile)) return null;
    // Do not cover recording controls or interrupt a requested park/session link.
    if (pathname !== '/' || search !== '') return null;

    function dismiss() {
        if (sessionEpoch !== getSessionGeneration()) return;
        dismissFirstRunSetup(owner);
        setDismissed(true);
    }

    return <aside aria-label={text.firstRunSetupTitle} className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-border bg-surface px-4 py-2">
        <div className="min-w-0 flex-1">
            <p className="text-sm font-medium">{text.firstRunSetupTitle}</p>
            <p className="ds-meta wrap-break-word">{text.firstRunSetupHelp}</p>
        </div>
        <div className="flex shrink-0 items-center gap-1">
            <Link to="/profile?setup=1" className="ds-btn ds-btn-secondary" onClick={dismiss}>{text.firstRunSetupAction}</Link>
            <button type="button" className="ds-btn ds-btn-icon ds-btn-ghost" aria-label={text.firstRunSetupLater} onClick={dismiss}><XMarkIcon className="size-4" aria-hidden="true" /></button>
        </div>
    </aside>;
}
