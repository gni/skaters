import { useId, type ReactNode } from 'react';

interface Segment<T extends string> {
  value: T;
  label: string;
  icon?: ReactNode;
  lang?: string;
}

interface SegmentedControlProps<T extends string> {
  labelId: string;
  descriptionId?: string;
  value: T;
  options: readonly Segment<T>[];
  onChange: (value: T) => void;
  disabled?: boolean;
}

export function SegmentedControl<T extends string>({ labelId, descriptionId, value, options, onChange, disabled }: SegmentedControlProps<T>) {
  const name = useId();
  return <div role="radiogroup" aria-labelledby={labelId} aria-describedby={descriptionId} className="ds-segmented-control">
    {options.map(option => <label key={option.value} className="ds-segmented-option" lang={option.lang}>
      <input className="sr-only" type="radio" name={name} value={option.value} checked={value === option.value} disabled={disabled} onChange={() => onChange(option.value)} />
      <span className="ds-segmented-face">{option.icon && <span className="ds-segmented-icon" aria-hidden="true">{option.icon}</span>}<span>{option.label}</span></span>
    </label>)}
  </div>;
}
