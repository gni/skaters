import { useLocale } from '@/shared/i18n/locale';
import { ESSENTIAL_TYPES, type SpotDNA } from '../spotDNA';
import SpotDNAEditor, { useSpotDNALabels } from './SpotDNAEditor';
import ParkDetailSection from './ParkDetailSection';
import { validateOfficialAttributes, type OfficialParkAttributes } from '../officialParkAttributes';

type Props = { value: SpotDNA; onChange: (value: SpotDNA) => void; officialAttributes?: OfficialParkAttributes | null };

export default function SpotDNADetails({ value, onChange, officialAttributes }: Props) {
  const { language, text } = useLocale();
  const official = validateOfficialAttributes(officialAttributes);
  const yesNo = (entry?: boolean | null) => typeof entry === 'boolean' ? entry ? text.skateDNAYes : text.skateDNANo : null;
  const number = new Intl.NumberFormat(language, { maximumFractionDigits: 1 });
  const dimension = (entry: number | null | undefined, unit: string) => entry == null ? null : `${number.format(entry)} ${unit}`;
  const environments = { indoor: text.officialParkIndoor, outdoor: text.skateFilterOutdoor, 'covered-outdoor': text.skateFilterCovered, retractable: text.officialParkRetractable };
  const materials = { concrete: text.skateFilterConcrete, asphalt: text.skateFilterAsphalt, wood: text.officialParkWood, metal: text.officialParkMetal, synthetic: text.officialParkSynthetic, natural: text.officialParkNatural, parquet: text.officialParkParquet, stabilized: text.officialParkStabilized, other: text.officialParkOther };
  const officialRows: [string, string | number | null | undefined][] = official ? [
    [text.skateFilterEnvironment, official.environment ? environments[official.environment] : null],
    [text.officialParkGround, official.ground_material ? materials[official.ground_material] : null],
    [text.officialParkArea, dimension(official.surface_m2, 'm²')],
    [text.officialParkLength, dimension(official.length_m, 'm')],
    [text.officialParkWidth, dimension(official.width_m, 'm')],
    [text.officialParkLighting, yesNo(official.lighting)],
    [text.skateFilterOpenAccess, yesNo(official.open_access)],
    [text.skateFilterToilets, yesNo(official.toilets)],
    [text.skateFilterShowers, yesNo(official.showers)],
    [text.skateFilterAccessible, yesNo(official.accessible_play_area)],
    [text.officialParkTransport, yesNo(official.public_transport)],
    [text.officialParkOpened, official.opened_year],
    [text.officialParkRenovated, official.renovated_year],
  ] : [];
  const labels = useSpotDNALabels();
  const tags = [
    ...(value.ground ? [{ key: 'ground', label: labels.ground[value.ground] }] : []),
    ...(value.obstacles ?? []).map(item => ({ key: `obstacle-${item}`, label: labels.obstacles[item] })),
    ...ESSENTIAL_TYPES.filter(key => value[key] !== undefined).map(key => ({ key, label: value[key] ? labels.essentials[key] : `${labels.essentials[key]} : ${text.skateDNANo}` })),
    ...(value.access ? [{ key: 'access', label: labels.access[value.access] }] : []),
  ];

  return <section className="ds-park-dna" aria-label={text.skateDNA}>
    <h3 className="text-[13px] font-medium">{text.skateDNA}</h3>
    {official && <p className="mt-1 text-xs leading-5 text-ink-muted">{[official.ground_material ? materials[official.ground_material] : null, official.environment ? environments[official.environment] : null, dimension(official.surface_m2, 'm²')].filter(Boolean).join(' · ')}</p>}
    {tags.length > 0 && <ul className="ds-park-dna-tags" aria-label={text.skateDNA}>
      {tags.map(tag => <li key={tag.key}>{tag.label}</li>)}
    </ul>}
    <SpotDNAEditor value={value} onChange={onChange} mobilePanel />
    {official && <div className="border-t border-border">
      {official.installation_out_of_service === true && <p className="mb-2 text-xs leading-5 text-ink">{text.officialParkUnavailable}</p>}
      <ParkDetailSection panelId="official-data" title={text.officialParkTitle}>
        <dl className="space-y-1 py-2 text-xs leading-5">
          {officialRows.filter(([, entry]) => entry != null).map(([label, entry]) => <div key={label} className="flex items-baseline justify-between gap-3"><dt className="min-w-0 text-ink-muted">{label}</dt><dd className="min-w-0 text-end font-medium tabular-nums">{entry}</dd></div>)}
        </dl>
        <p className="pb-2 text-xs leading-5 text-ink-muted">{text.officialParkAttribution}{official.source_updated_on && <> · {text.officialParkUpdated.replace('{date}', () => new Intl.DateTimeFormat(language, { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(`${official.source_updated_on}T00:00:00Z`)))}</>}. {text.officialParkPriority}</p>
      </ParkDetailSection>
    </div>}
  </section>;
}
