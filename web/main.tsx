import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { STATE_PARAM, api } from './api';
import { rememberApk } from './apk-version';
import { App } from './App';
import { setFirstRun, setOrgSettings } from './org-settings';
import { PrimerRoot } from './PrimerRoot';
import { migrateStorageKeys } from './storage-migrate';
import '@primer/primitives/dist/css/primitives.css';
import '@primer/primitives/dist/css/functional/themes/dark.css';
import '@primer/primitives/dist/css/functional/themes/light.css';
import './tokens.css';
import './base.css';
import './inbox.css';
import './detail.css';
import './app-dialog.css';
import './ci.css';
import './diff.css';
import './issues.css';
import './closed.css';
import './sub-issues.css';
import './copy-link.css';
import './activity.css';
import './density.css';
import './density-list.css';
import './density-detail.css';
import './density-pr.css';
import './fix-checks.css';
import './status-box.css';
import './pr-detail.css';
import './orca.css';
import './orca/hosts.css';
import './orca/profile.css';
import './timeline.css';
import './findings.css';
import './dispatch-all.css';
import './pair.css';
import './mentions/mentions.css';
import './settings.css';
import './hub-settings.css';
import './hub-fallback.css';
import './connection.css';
import './connections/connections.css';
import './phone/phone-connections.css';
import './phone/phone-shell.css';
import './phone/phone-list.css';
import './phone/phone-pull.css';
import './phone/phone-states.css';
import './phone/phone-sheets.css';
import './phone/phone-timeline.css';
import './phone/phone-diff.css';
import './phone/phone-issue.css';
import './phone/phone-actions.css';
import './phone/phone-picker.css';
import './phone/phone-fit.css';
import './phone/phone-search.css';
import './phone/phone-swipe.css';
import './phone/phone-review.css';
import './layout-a.css';

migrateStorageKeys();
rememberApk();

const root = document.getElementById('root');
if (root) {
  // Org and status names come from the server's settings file; defaults apply if it is unreachable.
  // Fixture capture: `?state=findings-nobot` shows the finding cards with no bot configured.
  const loaded = api.settings().then(
    (s) => setOrgSettings(STATE_PARAM === 'findings-nobot' ? { ...s, bot: { ...s.bot, enabled: false } } : s),
    () => undefined,
  );
  const saved = api.settingsSaved().then((r) => setFirstRun(!r.saved), () => undefined);
  void Promise.all([loaded, saved]).then(() =>
    createRoot(root).render(
      <StrictMode>
        <PrimerRoot>
          <App />
        </PrimerRoot>
      </StrictMode>,
    ),
  );
}
