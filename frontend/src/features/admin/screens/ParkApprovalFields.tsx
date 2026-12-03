import { lazy, Suspense, useState } from 'react';
import { useLocale } from '@/shared/i18n/locale';
import { FeatureErrorBoundary } from '@/shared/ui/FeatureErrorBoundary';
import type { Skatepark } from '@/shared/api/contracts';
import { moderationMessages } from '../messages';

const ParkApprovalMap = lazy(() => import('./ParkApprovalMap'));

export type ApprovalDraft = { name: string; countryCode: string; latitude: string; longitude: string };

export function approvalDraft(park: Skatepark): ApprovalDraft {
  return { name: park.name, countryCode: park.country_code ?? '', latitude: String(park.latitude), longitude: String(park.longitude) };
}

export function approvalMetadata(draft: ApprovalDraft) {
  const name = draft.name.trim();
  const country = draft.countryCode.trim().toUpperCase();
  const latitude = Number(draft.latitude), longitude = Number(draft.longitude);
  if (!name || name.length > 200 || /[\u0000-\u001f\u007f-\u009f]/.test(name) || (country && !/^[A-Z]{2}$/.test(country))) return null;
  if (!draft.latitude.trim() || !draft.longitude.trim() || !Number.isFinite(latitude) || !Number.isFinite(longitude) || Math.abs(latitude) > 90 || Math.abs(longitude) > 180) return null;
  return { name, country_code: country || null, latitude, longitude };
}

type Props = { draft: ApprovalDraft; original: Skatepark; disabled: boolean; onChange: (draft: ApprovalDraft) => void };

export default function ParkApprovalFields({ draft, original, disabled, onChange }: Props) {
  const { language, text: sharedText } = useLocale();
  const text = { ...sharedText, ...moderationMessages(language) };
  const [mapOpen, setMapOpen] = useState(false);
  const metadata = approvalMetadata(draft);
  const changed = draft.name !== original.name || draft.countryCode !== (original.country_code ?? '') || draft.latitude !== String(original.latitude) || draft.longitude !== String(original.longitude);
  return <div className="mt-4 space-y-3">
    <div className="ds-field"><label className="ds-label" htmlFor="approval-name">{text.adminApprovalName}</label><input id="approval-name" className="ds-input w-full" value={draft.name} maxLength={200} required disabled={disabled} onChange={event => onChange({ ...draft, name: event.target.value })} /></div>
    <div className="ds-field"><label className="ds-label" htmlFor="approval-country">{text.adminApprovalCountry}</label><input id="approval-country" className="ds-input w-full" value={draft.countryCode} maxLength={2} autoCapitalize="characters" spellCheck={false} placeholder="FR" disabled={disabled} onChange={event => onChange({ ...draft, countryCode: event.target.value.toUpperCase() })} /><p className="ds-meta">{text.adminApprovalCountryHelp}</p></div>
    <div className="grid grid-cols-2 gap-3">
      <div className="ds-field"><label className="ds-label" htmlFor="approval-latitude">{text.mapLatitude}</label><input id="approval-latitude" className="ds-input w-full tabular-nums" type="number" step="any" min={-90} max={90} required value={draft.latitude} disabled={disabled} onChange={event => onChange({ ...draft, latitude: event.target.value })} /></div>
      <div className="ds-field"><label className="ds-label" htmlFor="approval-longitude">{text.mapLongitude}</label><input id="approval-longitude" className="ds-input w-full tabular-nums" type="number" step="any" min={-180} max={180} required value={draft.longitude} disabled={disabled} onChange={event => onChange({ ...draft, longitude: event.target.value })} /></div>
    </div>
    {!metadata && <p role="status" className="ds-meta text-danger">{text.adminApprovalInvalid}</p>}
    <div className="flex flex-wrap gap-2">
      <button type="button" className="ds-btn ds-btn-secondary" aria-expanded={mapOpen} disabled={disabled || (!mapOpen && !metadata)} onClick={() => setMapOpen(value => !value)}>{mapOpen ? text.adminApprovalHideMap : text.adminApprovalShowMap}</button>
      {changed && <button type="button" className="ds-btn ds-btn-secondary" disabled={disabled} onClick={() => onChange(approvalDraft(original))}>{text.adminApprovalRestore}</button>}
    </div>
    {mapOpen && metadata && <FeatureErrorBoundary label={text.adminApprovalShowMap} resetKey={original.id}>
      <p className="ds-meta mb-2">{text.adminApprovalMapHelp}</p>
      <Suspense fallback={<p role="status" className="ds-meta">{text.adminApprovalMapLoading}</p>}><ParkApprovalMap latitude={metadata.latitude} longitude={metadata.longitude} disabled={disabled} onChange={(latitude, longitude) => onChange({ ...draft, latitude: String(latitude), longitude: String(longitude) })} /></Suspense>
    </FeatureErrorBoundary>}
  </div>;
}
