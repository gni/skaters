import type { ReactNode } from 'react';

interface SettingsSectionProps {
  id: string;
  title: string;
  description?: string;
  action?: ReactNode;
  children: ReactNode;
}

export function SettingsSection({ id, title, description, action, children }: SettingsSectionProps) {
  return <section aria-labelledby={id} className="ds-settings-section">
    <header className="ds-settings-heading">
      <div className="min-w-0">
        <h2 id={id}>{title}</h2>
        {description && <p>{description}</p>}
      </div>
      {action}
    </header>
    <div className="ds-settings-group">{children}</div>
  </section>;
}

interface SettingsRowProps {
  label: ReactNode;
  labelId?: string;
  description?: ReactNode;
  descriptionId?: string;
  children: ReactNode;
}

export function SettingsRow({ label, labelId, description, descriptionId, children }: SettingsRowProps) {
  return <div className="ds-settings-row">
    <div className="ds-settings-copy">
      <p className="ds-settings-label" id={labelId}>{label}</p>
      {description && <div className="ds-settings-helper" id={descriptionId}>{description}</div>}
    </div>
    <div className="ds-settings-control">{children}</div>
  </div>;
}
