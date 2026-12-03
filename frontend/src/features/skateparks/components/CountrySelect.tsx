import { useLocale } from '@/shared/i18n/locale';
import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { getParkCountries } from '../api';
import { useConnectivityHint } from '@/shared/platform';
import { RefreshNotice } from '@/shared/ui/RefreshNotice';
import { rateLimitedErrorMessage } from '@/shared/api/client';

export default function CountrySelect({ id, value, onChange, label, required = false, disabled = false }: {
  id: string; value: string; onChange: (value: string) => void; label?: string; required?: boolean; disabled?: boolean;
}) {
  const { language, text } = useLocale();
  const offline = useConnectivityHint() === 'offline';
  const { data: codes, isError: failed, error, isFetching, isRefetching, refetch } = useQuery({
    queryKey: ['skateparks', 'countries'],
    queryFn: ({ signal }) => getParkCountries(signal),
    staleTime: 60 * 60 * 1000,
    gcTime: 60 * 60 * 1000,
    refetchOnWindowFocus: false,
  });
  const options = useMemo(() => {
    if (!codes) return undefined;
    const names = new Intl.DisplayNames([language], { type: 'region' });
    const order = new Intl.Collator(language);
    return codes.map(code => ({ code, name: names.of(code) ?? code }))
      .sort((a, b) => order.compare(a.name, b.name));
  }, [codes, language]);

  return <div className="ds-field">
    <label htmlFor={id} className="ds-label">{label ?? text.country}</label>
    <select id={id} autoComplete={required ? 'country' : undefined} className="ds-select" value={value} required={required} disabled={disabled || !options || options.length === 0} onChange={event => onChange(event.target.value)}>
      <option value="" disabled={required}>{options?.length ? (required ? text.selectCountry : text.countryNotSet) : failed || offline || options?.length === 0 ? text.countriesUnavailable : text.loadingCountries}</option>
      {value && !options?.some(option => option.code === value) && <option value={value}>{value}</option>}
      {options?.map(({ code, name }) => <option key={code} value={code}>{name}</option>)}
    </select>
    {offline && <p role="status" className="ds-meta">{text.connectivityOffline}</p>}
    {!options && !failed && !offline && <p role="status" className="sr-only">{text.loadingCountries}</p>}
    {options !== undefined && options.length > 0 && <RefreshNotice refreshing={isRefetching} stale={failed} error={error} retryDisabled={disabled || offline} onRetry={() => void refetch()} />}
    {((failed && !options) || options?.length === 0) && <div className="ds-alert flex flex-wrap items-center justify-between gap-2">
      <p role={isFetching ? 'status' : 'alert'}>{isFetching ? text.loadingCountries : failed ? rateLimitedErrorMessage(error, text.countriesLoadFailed) : text.countriesUnavailable}</p>
      <button type="button" disabled={disabled || isFetching || offline} className="ds-btn ds-btn-secondary" onClick={() => { void refetch(); }}>{text.retry}</button>
    </div>}
  </div>;
}
