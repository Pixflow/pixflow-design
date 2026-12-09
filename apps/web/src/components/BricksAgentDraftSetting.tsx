import { useEffect, useId, useState } from 'react';
import { useT } from '../i18n';
import { pixflowWordPressRestFetch } from '../pixflow/runtime-fetch';
type DraftSettings = {
  bricksAgentDraftsAvailable?: boolean;
  bricksAgentDraftsEnabled?: boolean;
  bricksAgentDraftsCanManage?: boolean;
};

export function BricksAgentDraftSetting() {
  const t = useT();
  const descriptionId = useId();
  const [settings, setSettings] = useState<DraftSettings>();
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    pixflowWordPressRestFetch('/od/app-config', { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error('Settings request failed');
        const data: { config: DraftSettings } = await response.json();
        setSettings(data.config);
      })
      .catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, []);

  async function save(enabled: boolean) {
    setSaving(true);
    setFailed(false);
    try {
      const response = await pixflowWordPressRestFetch('/od/app-config', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ bricksAgentDraftsEnabled: enabled }),
      });
      if (!response.ok) throw new Error('Settings request failed');
      const data: { config: DraftSettings } = await response.json();
      setSettings(data.config);
    } catch {
      setFailed(true);
    } finally {
      setSaving(false);
    }
  }

  const title = t('settings.bricksAgentDraftsLabel');
  const available = settings?.bricksAgentDraftsAvailable === true;
  return (
    <section className="settings-section settings-section-card">
      <div className="section-head">
        <div>
          <h3>{title}</h3>
          <p className="hint" id={descriptionId}>
            {t(available ? 'settings.bricksAgentDraftsDescription' : 'settings.bricksAgentDraftsUnavailable')}
          </p>
          {failed && <p className="hint" role="alert">{t('settings.autosaveError')}</p>}
        </div>
        <label className="toggle-switch">
          <input
            type="checkbox"
            role="switch"
            aria-label={title}
            aria-describedby={descriptionId}
            checked={available && settings?.bricksAgentDraftsEnabled === true}
            disabled={!available || !settings?.bricksAgentDraftsCanManage || saving}
            onChange={(event) => void save(event.target.checked)}
          />
          <span className="toggle-slider" />
        </label>
      </div>
    </section>
  );
}
