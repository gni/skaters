import { useEffect, useState } from 'react';
import type { Skatepark } from '@/shared/api/contracts';
import { useLocale } from '@/shared/i18n/locale';
import { InfoHint } from '@/shared/ui/InfoHint';
import { useAirQualityPreference } from '@/shared/privacy/airQualityPreference';
import { useConnectivityHint } from '@/shared/platform';
import { airQualityBand, getParkAirQuality, type AirQuality } from '../parkAirQuality';

export function useParkAirQuality(park: Skatepark, owner: number | undefined, sessionEpoch: number | null) {
  const enabled = useAirQualityPreference(owner);
  const connectivity = useConnectivityHint();
  const key = `${owner}:${sessionEpoch}:${park.id}:${park.latitude}:${park.longitude}:${park.status}`;
  const [now, setNow] = useState(Date.now);
  const [result, setResult] = useState<{ key: string; data: AirQuality | null } | null>(null);

  useEffect(() => {
    if (!enabled || park.status !== 'verified') { setResult(null); return; }
    let active = true;
    const refresh = () => {
      setNow(Date.now());
      if (document.visibilityState === 'hidden') return;
      void getParkAirQuality(park, owner).then(data => {
        if (active) setResult({ key, data });
      });
    };
    refresh();
    const timer = window.setInterval(refresh, 30 * 60 * 1000);
    const clock = window.setInterval(() => setNow(Date.now()), 60000);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      active = false;
      window.clearInterval(timer);
      window.clearInterval(clock);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [enabled, park, owner, key, connectivity]);

  const available = enabled && park.status === 'verified';
  const candidate = available && result?.key === key ? result.data : null;
  const data = candidate && now - candidate.validAt < 7200000 ? candidate : null;
  return { enabled: available, data, unavailable: result?.key === key || connectivity === 'offline' };
}

interface Props {
  quality: ReturnType<typeof useParkAirQuality>;
  compact?: boolean;
}

export default function ParkAirQuality({ quality, compact = false }: Props) {
  const { language, text } = useLocale();
  const { enabled, data, unavailable } = quality;
  if (!enabled) return null;
  const bands = [text.parkAirQualityGood, text.parkAirQualityFair, text.parkAirQualityModerate, text.parkAirQualityPoor, text.parkAirQualityVeryPoor, text.parkAirQualityExtremelyPoor];
  const indexFormat = new Intl.NumberFormat(language, { maximumFractionDigits: 1 });
  const concentration = new Intl.NumberFormat(language, { maximumFractionDigits: 0 });
  const pollutants = data ? [data.pm25 !== null ? `PM2.5: ${concentration.format(data.pm25)} µg/m³` : null, data.pm10 !== null ? `PM10: ${concentration.format(data.pm10)} µg/m³` : null].filter(Boolean) : [];
  const time = new Intl.DateTimeFormat(language, { dateStyle: 'short', timeStyle: 'short' });

  return <section aria-label={text.parkAirQuality} className="space-y-0.5 py-1 text-xs leading-4 text-ink-muted tabular-nums">
    {data ? <>
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0"><p className="font-medium text-ink">{text.parkAirQualityForecastLabel}: {bands[airQualityBand(data.index)]}</p><p>{text.parkAirQualityIndex.replace('{value}', indexFormat.format(data.index))}</p></div>
        <InfoHint warning={airQualityBand(data.index) >= 3} message={`${text.parkAirQualityEstimate}\n\n${text.skateWeatherModelTime.replace('{time}', time.format(data.validAt))}`} />
      </div>
      {!compact && pollutants.length > 0 && <p>{pollutants.join(' · ')}</p>}
    </> : <p role="status">{unavailable ? text.parkAirQualityUnavailable : text.parkAirQualityLoading}</p>}
  </section>;
}
