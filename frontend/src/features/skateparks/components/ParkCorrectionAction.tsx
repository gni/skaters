import { useEffect, useRef, useState, type FormEvent } from 'react';
import { DialogPanel, DialogTitle } from '@headlessui/react';
import { useAuth } from '@/features/auth';
import { useLocale } from '@/shared/i18n/locale';
import { ApiError, captureSessionGeneration, getSessionGeneration, rateLimitedErrorMessage } from '@/shared/api/client';
import { useConnectivityHint } from '@/shared/platform';
import { useChunkReloadBlocker } from '@/shared/platform/chunkRecovery';
import { PlatformDialog } from '@/shared/ui/PlatformDialog';
import { submitParkCorrection, type ParkCorrectionCreate } from '../api';

export default function ParkCorrectionAction({ parkId }: { parkId: number }) {
  const { text } = useLocale();
  const { user, sessionEpoch, sessionCheckFailed, sessionRecovering, sessionRecoveryFailed } = useAuth();
  const authorized = !!user && sessionEpoch !== null && sessionEpoch === getSessionGeneration() && !sessionCheckFailed && !sessionRecovering && !sessionRecoveryFailed;
  const connectivity = useConnectivityHint();
  const [open, setOpen] = useState(false);
  const [saved, setSaved] = useState(false);
  const [category, setCategory] = useState<ParkCorrectionCreate['category']>('wrong_name');
  const [note, setNote] = useState('');
  const [name, setName] = useState('');
  const [latitude, setLatitude] = useState('');
  const [longitude, setLongitude] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const lock = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  useChunkReloadBlocker(open && authorized);

  function reset() {
    setOpen(false);
    setCategory('wrong_name');
    setNote('');
    setName('');
    setLatitude('');
    setLongitude('');
    setError('');
  }
  useEffect(() => {
    if (!authorized) {
      reset();
      setSaved(false);
    }
  }, [authorized]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!authorized || connectivity === 'offline' || lock.current || !open) return;
    const body: ParkCorrectionCreate = { category, note: note.trim() || null };
    if (category === 'wrong_name' && name.trim()) body.suggested_name = name.trim();
    if (category === 'wrong_location' && (latitude.trim() || longitude.trim())) {
      const lat = Number(latitude), lon = Number(longitude);
      if (!latitude.trim() || !longitude.trim() || !Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
        setError(text.parkCorrectionInvalidCoordinates);
        return;
      }
      body.suggested_latitude = lat;
      body.suggested_longitude = lon;
    }
    lock.current = true;
    setPending(true);
    setError('');
    const checkSession = captureSessionGeneration();
    try {
      await submitParkCorrection(parkId, body);
      checkSession();
      if (mounted.current) { reset(); setSaved(true); }
    } catch (cause) {
      try { checkSession(); } catch { return; }
      if (mounted.current) setError(cause instanceof ApiError && cause.status === 409 ? cause.message : rateLimitedErrorMessage(cause, text.parkCorrectionFailed));
    } finally {
      lock.current = false;
      if (mounted.current) setPending(false);
    }
  }

  if (!authorized) return null;
  return <div className="space-y-2 py-2">
    <button type="button" className="ds-btn ds-btn-secondary" aria-haspopup="dialog" disabled={connectivity === 'offline' || pending} onClick={() => { setSaved(false); setOpen(true); }}>{text.parkCorrectionAction}</button>
    {saved && <p role="status" className="ds-meta text-success">{text.parkCorrectionSaved}</p>}
    {open && <PlatformDialog open onClose={() => { if (!lock.current) reset(); }} className="relative z-50">
      <div className="workspace-scrim" aria-hidden="true" />
      <div className="ds-dialog-viewport overflow-y-auto md:p-4">
        <div className="flex min-h-full items-end justify-center md:items-center">
          <DialogPanel className="ds-modal w-full max-w-lg rounded-t-xl rounded-b-none md:rounded-xl space-y-4" aria-busy={pending}>
            <DialogTitle className="ds-h2">{text.parkCorrectionAction}</DialogTitle>
            <p className="ds-meta">{text.parkCorrectionHelp}</p>
            <form className="ds-form" onSubmit={submit}>
              <div className="ds-field"><label className="ds-label" htmlFor="correction-category">{text.parkCorrectionCategory}</label><select className="ds-input" id="correction-category" value={category} disabled={pending} onChange={event => { setCategory(event.target.value as ParkCorrectionCreate['category']); setError(''); }}>
                <option value="wrong_name">{text.parkCorrectionName}</option>
                <option value="wrong_location">{text.parkCorrectionLocation}</option>
                <option value="closed_or_demolished">{text.parkCorrectionClosed}</option>
                <option value="duplicate">{text.parkCorrectionDuplicate}</option>
              </select></div>
              {category === 'wrong_name' && <div className="ds-field"><label className="ds-label" htmlFor="correction-name">{text.parkCorrectionSuggestedName}</label><input id="correction-name" className="ds-input" maxLength={200} value={name} onChange={event => setName(event.target.value)} disabled={pending} /></div>}
              {category === 'wrong_location' && <div className="grid grid-cols-2 gap-3">
                <div className="ds-field"><label className="ds-label" htmlFor="correction-latitude">{text.mapLatitude}</label><input id="correction-latitude" className="ds-input" type="number" step="any" min={-90} max={90} value={latitude} onChange={event => setLatitude(event.target.value)} disabled={pending} /></div>
                <div className="ds-field"><label className="ds-label" htmlFor="correction-longitude">{text.mapLongitude}</label><input id="correction-longitude" className="ds-input" type="number" step="any" min={-180} max={180} value={longitude} onChange={event => setLongitude(event.target.value)} disabled={pending} /></div>
              </div>}
              <div className="ds-field"><label className="ds-label" htmlFor="correction-note">{text.parkCorrectionNote}</label><textarea id="correction-note" className="ds-input min-h-20" rows={3} maxLength={500} value={note} onChange={event => setNote(event.target.value)} disabled={pending} /></div>
              {connectivity === 'offline' && <p role="status" className="ds-meta">{text.communityOffline}</p>}
              {error && <p role="alert" className="ds-alert">{error}</p>}
              <div className="ds-form-footer"><button type="button" className="ds-btn ds-btn-secondary" disabled={pending} onClick={reset}>{text.homeCancel}</button><button type="submit" className="ds-btn ds-btn-primary" disabled={pending || connectivity === 'offline'}>{pending ? text.parkCorrectionSending : text.parkCorrectionSend}</button></div>
            </form>
          </DialogPanel>
        </div>
      </div>
    </PlatformDialog>}
  </div>;
}
