import { useEffect, useState } from 'react';

const LOADING_DELAY_MS = 250;

/** Delay decorative loading placeholders, never the underlying content. */
export function useDelayedLoading(loading: boolean): boolean {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    if (!loading) {
      setVisible(false);
      return;
    }
    const timer = window.setTimeout(() => setVisible(true), LOADING_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [loading]);

  return loading && visible;
}
