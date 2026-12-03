import { useLocale } from '@/shared/i18n/locale';
import { useId } from 'react';
import { SegmentedControl } from '@/shared/ui/SegmentedControl';
import ParkDetailSection from './ParkDetailSection';
import { GROUND_TYPES, OBSTACLE_TYPES, ESSENTIAL_TYPES, ACCESS_TYPES, validateSpotDNA, type SpotDNA } from '../spotDNA';

export function useSpotDNALabels() {
  const { text } = useLocale();
  return {
    ground: { glass: text.skateDNAGlass, smooth: text.skateDNASmooth, rough: text.skateDNARough, crusty: text.skateDNACrusty },
    obstacles: { bowl: text.skateDNABowl, 'mini-ramp': text.skateDNAMiniRamp, flatbar: text.skateDNAFlatbar, ledges: text.skateDNALedges, hubba: text.skateDNAHubba, 'manny-pad': text.skateDNAMannyPad, stairs: text.skateDNAStairs, bank: text.skateDNABank, diy: text.skateDNADIY },
    essentials: { indoor: text.skateDNAIndoor, hasLights: text.skateDNALights, water: text.skateDNAWater, shade: text.skateDNAShade },
    access: { free: text.skateDNAFree, paid: text.skateDNAPaid },
  };
}

type Props = { value: SpotDNA; onChange: (value: SpotDNA) => void; disabled?: boolean; mobilePanel?: boolean };

export default function SpotDNAEditor({ value, onChange, disabled = false, mobilePanel = false }: Props) {
  const { text } = useLocale();
  const labels = useSpotDNALabels();
  const id = useId();
  const update = (patch: Partial<SpotDNA>) => onChange(validateSpotDNA({ ...value, ...patch }));

  return <ParkDetailSection panelId="spot-editor" title={text.skateDNAEdit} className="ds-spot-dna-editor" mobilePanel={mobilePanel}>
    <fieldset disabled={disabled} className="min-w-0 space-y-4 pb-2">
      <legend className="sr-only">{text.skateDNA}</legend>
      <p className="ds-meta">{text.skateDNALocal}</p>
      <label className="block space-y-1">
        <span className="ds-label">{text.skateDNAGround}</span>
        <select className="ds-select w-full" value={value.ground ?? ''} onChange={event => update({ ground: GROUND_TYPES.find(item => item === event.target.value) })}>
          <option value="">{text.skateDNAUnknown}</option>
          {GROUND_TYPES.map(item => <option key={item} value={item}>{labels.ground[item]}</option>)}
        </select>
      </label>
      <fieldset className="min-w-0 space-y-2">
        <legend className="ds-label">{text.skateDNAObstacles}</legend>
        <div className="flex flex-wrap gap-2">
          {OBSTACLE_TYPES.map(item => {
            const selected = value.obstacles?.includes(item) === true;
            return <button key={item} type="button" aria-pressed={selected} className="ds-btn ds-btn-secondary ds-spot-dna-chip" onClick={() => update({ obstacles: selected ? (value.obstacles ?? []).filter(entry => entry !== item) : [...(value.obstacles ?? []), item] })}>{labels.obstacles[item]}</button>;
          })}
        </div>
      </fieldset>
      <fieldset className="min-w-0 space-y-2">
        <legend className="ds-label">{text.skateDNAEssentials}</legend>
        <div className="ds-settings-group">
          {ESSENTIAL_TYPES.map(item => <div key={item} className="ds-settings-row">
            <span id={`${id}-${item}`} className="ds-settings-label">{labels.essentials[item]}</span>
            <div className="ds-settings-control"><SegmentedControl labelId={`${id}-${item}`} value={value[item] === undefined ? '' : value[item] ? 'true' : 'false'} disabled={disabled} onChange={next => update({ [item]: next === '' ? undefined : next === 'true' })} options={[{ value: '', label: text.skateDNAUnknown }, { value: 'true', label: text.skateDNAYes }, { value: 'false', label: text.skateDNANo }]} /></div>
          </div>)}
          <div className="ds-settings-row">
            <span id={`${id}-access`} className="ds-settings-label">{text.skateDNAAccess}</span>
            <div className="ds-settings-control"><SegmentedControl labelId={`${id}-access`} value={value.access ?? ''} disabled={disabled} onChange={next => update({ access: ACCESS_TYPES.find(item => item === next) })} options={[{ value: '', label: text.skateDNAUnknown }, ...ACCESS_TYPES.map(item => ({ value: item, label: labels.access[item] }))]} /></div>
          </div>
        </div>
      </fieldset>
    </fieldset>
  </ParkDetailSection>;
}
