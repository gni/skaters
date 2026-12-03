import { useId } from 'react';
import { CheckIcon, ComputerDesktopIcon, MoonIcon, SunIcon } from '@heroicons/react/24/outline';
import { setLanguagePreference, useLanguagePreference, useLocale, type LanguagePreference } from '@/shared/i18n/locale';
import { accentColors, locationColors, fontSizes, setAccentColor, setLocationColor, setAppearanceTheme, setFontSize, useAccentColor, useThemePreference, useLocationColor, useFontSize } from '@/shared/styles/appearance';
import type { LocationColor, FontSize, ThemePreference } from '@/shared/styles/appearance';
import { SettingsSection, SettingsRow } from './SettingsSection';
import { SegmentedControl } from './SegmentedControl';

function ColorOptions<T extends LocationColor>({ labelId, descriptionId, options, value, labels, onChange, location = false }: { labelId: string; descriptionId?: string; options: readonly T[]; value: T; labels: Record<LocationColor, string>; onChange: (value: T) => void; location?: boolean }) {
  const name = useId();
  return <div role="radiogroup" aria-labelledby={labelId} aria-describedby={descriptionId} className="ds-color-options">
    {options.map(option => <label key={option} title={labels[option]} className="ds-color-option">
      <input type="radio" className="sr-only" name={name} checked={value === option} value={option} onChange={() => onChange(option)} />
      <span className="sr-only">{labels[option]}</span>
      <span className="ds-color-swatch" style={{ backgroundColor: `var(--${location ? 'location' : 'palette'}-${option})`, color: location ? 'var(--location-check)' : 'var(--ds-text-on-accent)' }} aria-hidden="true">{value === option && <CheckIcon className="size-4 stroke-2" />}</span>
    </label>)}
  </div>;
}

export default function AppearanceSettings() {
  const { text } = useLocale();
  const theme = useThemePreference();
  const color = useAccentColor();
  const locationColor = useLocationColor();
  const fontSize = useFontSize();
  const language = useLanguagePreference();
  const colorLabels: Record<LocationColor, string> = {
    violet: text.appearanceViolet,
    blue: text.appearanceBlue,
    emerald: text.appearanceEmerald,
    rose: text.appearanceRose,
    orange: text.appearanceOrange,
    navy: text.appearanceNavy,
    azure: text.appearanceAzure,
  };
  const sizeLabels: Record<FontSize, string> = { sm: text.appearanceSmall, base: text.appearanceDefault, lg: text.appearanceLarge };

  return <SettingsSection id="appearance-title" title={text.appearanceHeading} action={<button type="button" className="ds-btn ds-btn-ghost" aria-label={text.appearanceReset} disabled={color === 'blue' && locationColor === 'emerald' && fontSize === 'base'} onClick={() => { setAccentColor('blue'); setLocationColor('emerald'); setFontSize('base'); }}>{text.appearanceResetShort}</button>}>
    <SettingsRow label={text.appearanceTheme} labelId="appearance-theme-label">
      <SegmentedControl<ThemePreference> labelId="appearance-theme-label" value={theme} onChange={setAppearanceTheme} options={[
        { value: 'auto', label: text.appearanceAuto, icon: <ComputerDesktopIcon /> },
        { value: 'light', label: text.appearanceLight, icon: <SunIcon /> },
        { value: 'dark', label: text.appearanceDark, icon: <MoonIcon /> },
      ]} />
    </SettingsRow>
    <SettingsRow label={text.appearanceAccent} labelId="appearance-accent-label" description={colorLabels[color]}>
      <ColorOptions labelId="appearance-accent-label" options={accentColors} value={color} labels={colorLabels} onChange={setAccentColor} />
    </SettingsRow>
    <SettingsRow label={text.appearanceLocationColor} labelId="appearance-location-label" description={text.appearanceLocationColorHelp} descriptionId="appearance-location-color-help">
      <ColorOptions location labelId="appearance-location-label" descriptionId="appearance-location-color-help" options={locationColors} value={locationColor} labels={colorLabels} onChange={setLocationColor} />
    </SettingsRow>
    <SettingsRow label={text.appearanceFontSize} labelId="appearance-font-label">
      <SegmentedControl<FontSize> labelId="appearance-font-label" value={fontSize} onChange={setFontSize} options={fontSizes.map(value => ({ value, label: sizeLabels[value] }))} />
    </SettingsRow>
    <SettingsRow label={text.profileLanguage} labelId="appearance-language-label">
      <SegmentedControl<LanguagePreference> labelId="appearance-language-label" value={language} onChange={setLanguagePreference} options={[
        { value: 'auto', label: text.appearanceAuto },
        { value: 'fr', label: text.appearanceFrench, lang: 'fr' },
        { value: 'en', label: text.appearanceEnglish, lang: 'en' },
      ]} />
    </SettingsRow>
  </SettingsSection>;
}
