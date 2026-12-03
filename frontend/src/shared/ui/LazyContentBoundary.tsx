import type { ReactNode } from 'react';
import { useLocale } from '@/shared/i18n/locale';
import { isNativePlatformRuntime } from '@/shared/platform';
import { FeatureErrorBoundary } from './FeatureErrorBoundary';

export function LazyContentBoundary({ children, resetKey, label }: { children: ReactNode; resetKey?: string | number; label?: string }) {
  const { text } = useLocale();
  return <FeatureErrorBoundary resetKey={resetKey} label={label} retryNote={isNativePlatformRuntime() ? text.appErrorNativeRestart : text.featureLazyRetryNote}>
    {children}
  </FeatureErrorBoundary>;
}
