import { Switch } from '@headlessui/react';

interface ToggleSwitchProps {
  checked: boolean;
  disabled?: boolean;
  busy?: boolean;
  waiting?: boolean;
  labelId: string;
  descriptionId?: string;
  onChange: (checked: boolean) => void;
}

export function ToggleSwitch({ checked, disabled, busy, waiting, labelId, descriptionId, onChange }: ToggleSwitchProps) {
  return <Switch checked={checked} disabled={disabled} onChange={onChange} aria-labelledby={labelId} aria-describedby={descriptionId} aria-busy={busy || undefined} data-action-waiting={waiting ? 'true' : undefined} className="ds-btn-switch">
    <span className="ds-switch-track" aria-hidden="true"><span className="ds-switch-thumb" /></span>
  </Switch>;
}
