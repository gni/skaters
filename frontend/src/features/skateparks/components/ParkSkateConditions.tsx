import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import type { Skatepark } from '@/shared/api/contracts';
import { useLocale } from '@/shared/i18n/locale';
import { useAuth } from '@/features/auth';
import { getSessionGeneration } from '@/shared/api/client';
import { useWeatherPreference } from '@/shared/privacy/weatherPreference';
import { useConnectivityHint } from '@/shared/platform';
import ParkAirQuality, { useParkAirQuality } from './ParkAirQuality';
import { calculateSolarDay } from '../skateMath';
import { concreteStatus, getCachedParkWeather, getParkWeather, type SkateWeather } from '../skateWeather';
import { CloudIcon, SunIcon } from '@heroicons/react/24/outline';
import { InfoHint } from '@/shared/ui/InfoHint';

interface Props {
  park: Skatepark;
  indoor?: boolean;
  hasLights?: boolean;
  creditHost?: HTMLElement | null;
  compact?: boolean;
}

export default function ParkSkateConditions({ park, indoor, hasLights, creditHost, compact = false }: Props) {
  const { language, text } = useLocale();
  const { user, sessionCheckFailed, sessionEpoch, sessionRecovering, sessionRecoveryFailed } = useAuth();
  const owner = !sessionCheckFailed && !sessionRecovering && !sessionRecoveryFailed && sessionEpoch !== null && sessionEpoch === getSessionGeneration() ? user?.id : undefined;
  const weatherEnabled = useWeatherPreference(owner);
  const airQuality = useParkAirQuality(park, owner, sessionEpoch);
  const connectivity = useConnectivityHint();
  const [now, setNow] = useState(Date.now);
  const key = `${owner}:${sessionEpoch}:${park.id}:${park.latitude}:${park.longitude}:${park.status}`;
  const [result, setResult] = useState<{ key: string; weather: SkateWeather | null } | null>(null);

  useEffect(() => {
    const update = () => setNow(Date.now());
    update();
    const timer = window.setInterval(update, 60000);
    document.addEventListener('visibilitychange', update);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', update);
    };
  }, []);

  useEffect(() => {
    let active = true;
    if (!weatherEnabled || park.status !== 'verified') { setResult(null); return; }
    const refresh = () => {
      if (document.visibilityState === 'hidden') return;
      const cached = getCachedParkWeather(park, owner);
      if (cached) setResult({ key, weather: cached });
      void getParkWeather(park, owner).then(weather => {
        if (active) setResult({ key, weather });
      });
    };
    refresh();
    const timer = window.setInterval(refresh, 30 * 60 * 1000);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      active = false;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [park, key, owner, weatherEnabled, connectivity]);

  const candidate = weatherEnabled && result?.key === key ? result.weather : null;
  const weather = candidate && now - candidate.validAt < 90 * 60 * 1000 ? candidate : null;
  const condition = concreteStatus(weather, indoor);
  const labels = {
    protected: text.skateWeatherProtected,
    raining: text.skateWeatherRaining,
    wet: text.skateWeatherWet,
    drying: text.skateWeatherDrying,
    dry: text.skateWeatherDry,
    damp: text.skateWeatherDamp,
    ice: text.skateWeatherIce,
    unknown: text.skateWeatherUnknown,
  };
  const solar = useMemo(() => calculateSolarDay(park, now), [park, now]);
  const number = new Intl.NumberFormat(language, { maximumFractionDigits: 0 });
  const wind = new Intl.NumberFormat(language, { style: 'unit', unit: 'kilometer-per-hour', maximumFractionDigits: 0 });
  const temperature = new Intl.NumberFormat(language, { style: 'unit', unit: 'celsius', maximumFractionDigits: 0 });
  const dark = solar?.state === 'night' || solar?.state === 'polar-night';
  const approachingSunset = solar?.minutesUntilSunset != null && solar.minutesUntilSunset <= 120;
  const lighting = dark || approachingSunset
    ? hasLights === true ? text.skateLitTonight : hasLights === false ? text.skateNoLights : text.skateLightsUnknown
    : null;

  const weatherRequested = weatherEnabled && park.status === 'verified';
  const providerCredit = (weather || airQuality.data) ? <div className="ds-park-provider-credit">
    <a className="ds-park-weather-credit" href="https://open-meteo.com/" target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer" aria-label={weather && airQuality.data ? text.parkCombinedAttribution : weather ? text.parkWeatherAttribution : text.parkAirQualityCredit}>Open-Meteo</a>
    {airQuality.data && <><span aria-hidden="true">·</span><a className="ds-park-weather-credit" href="https://open-meteo.com/en/docs/air-quality-api" target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">CAMS ENSEMBLE</a></>}
    <span aria-hidden="true">·</span><a className="ds-park-weather-credit" href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">CC BY 4.0</a>
  </div> : null;

  return <>
    {(weatherRequested || indoor === true || lighting) && <section className="ds-park-conditions flex flex-col gap-0.5 py-1 text-xs leading-4 text-ink-muted tabular-nums" aria-label={text.parkSkateConditions}>
    {(weather || indoor === true) && <div className="flex items-center gap-1.5">
      <CloudIcon aria-hidden="true" className="size-3.5 shrink-0" />
      <span className="min-w-0 flex-1">{[labels[condition], weather ? temperature.format(weather.temperature) : null, weather ? wind.format(weather.windSpeed) : null].filter(Boolean).join(' · ')}</span>
      {weather && <InfoHint warning={condition === 'ice' || condition === 'wet' || condition === 'raining'} message={[text.skateWeatherModelTime.replace('{time}', new Intl.DateTimeFormat(language, { dateStyle: 'short', timeStyle: 'short' }).format(weather.validAt)), indoor !== true ? text.skateWeatherEstimateNote : null].filter(Boolean).join('\n\n')} />}
    </div>}
    {weatherRequested && !weather && <p role="status">{result?.key === key || connectivity === 'offline' ? text.parkWeatherUnavailable : text.parkWeatherLoading}</p>}
    {weather && !compact && (weather.humidity !== null || weather.dayRain !== null) && <div className="pl-5">
      <p>{[
        weather.humidity !== null ? text.skateWeatherHumidity.replace('{value}', new Intl.NumberFormat(language, { style: 'percent', maximumFractionDigits: 0 }).format(weather.humidity / 100)) : null,
        weather.dayRain !== null ? text.skateWeatherRain24h.replace('{value}', new Intl.NumberFormat(language, { style: 'unit', unit: 'millimeter', maximumFractionDigits: 1 }).format(weather.dayRain)) : null,
      ].filter(Boolean).join(' · ')}</p>
    </div>}
    {lighting && <p className="flex items-center gap-1.5">
      <SunIcon aria-hidden="true" className="size-3.5 shrink-0" />
      <span>{dark ? text.skateAfterDark : text.skateSunsetIn.replace('{minutes}', number.format(solar?.minutesUntilSunset ?? 0))} · {lighting}</span>
    </p>}
    </section>}
    <ParkAirQuality quality={airQuality} compact={compact} />
    {providerCredit && (creditHost ? createPortal(providerCredit, creditHost) : providerCredit)}
  </>;
}
