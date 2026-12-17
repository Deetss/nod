import { fileURLToPath } from 'node:url';
import { serve } from '@hono/node-server';
import { createApp } from './app';
import { buildProvider } from './build-provider';
import { FIXTURE_BOT } from './bot-fixtures';
import { FIXTURE_REVIEWER } from './fixture-findings';
import { loadAssetLinks } from './assetlinks';
import { ActivityStore } from './activity-store';
import { DeviceStore } from './devices';
import { appEnv } from './env';
import { migrateLegacyDirs } from './migrate';
import { startBackground } from './background';
import { webPushSender } from './push';
import { loadOrCreateVapid } from './vapid';
import { readBuildId } from './build-info';
import { Orca } from './orca';
import { OrcaPrefsStore } from './orca-prefs';
import { consoleSink } from './request-log';
import { defaultSettingsPath, loadSettings } from './settings';
import { exitRestarter } from './restart';
import { detectTailnet, newSessionToken, phoneOrigin } from './security';
import { loadOrCreateSessionToken } from './session-token';
import { startupLines } from './service';
import { PairingCodes } from './pairing';

const DEFAULT_PORT = 4477;
/** `pnpm serve`: the headless service, with phone access on. */
const SERVICE = process.argv.includes('--serve');

function parsePort(raw: string | undefined): number {
  if (raw === undefined || raw === '') return DEFAULT_PORT;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > 65535) {
    console.error(`PORT must be a number from 1 to 65535, got "${raw}".`);
    process.exit(1);
  }
  return n;
}

async function main(): Promise<void> {
  migrateLegacyDirs();
  const fixtures = process.argv.includes('--fixtures') || appEnv('FIXTURES') === '1';
  const port = parsePort(process.env.PORT);
  const loaded = await loadSettings(undefined, consoleSink);
  // Fixtures turn the bot on; NOD_FIXTURE_BOT=off keeps the settings file's bot, to capture the bot-off UI.
  const settings = fixtures && appEnv('FIXTURE_BOT') !== 'off' ? { ...loaded, bot: { ...FIXTURE_BOT, name: 'review-bot', command: '/review-bot' }, reviewer: FIXTURE_REVIEWER } : loaded;
  const provider = await buildProvider(fixtures, settings).catch((e: unknown) => {
    console.error(e instanceof Error ? e.message : 'Could not start.');
    return process.exit(1);
  });
  const distDir = fileURLToPath(new URL('../dist/web', import.meta.url));
  const phone = SERVICE || appEnv('PHONE') === '1' ? await detectTailnet() : undefined;
  const orca = new Orca({ fixtures, settings });
  void orca.status();
  void orca.handoffProblem();
  const devices = await DeviceStore.open();
  const activity = fixtures ? ActivityStore.memory() : await ActivityStore.open();
  const orcaPrefs = fixtures ? OrcaPrefsStore.memory() : await OrcaPrefsStore.open();
  // Screenshot fixtures: one fixture session runs under a clauth profile, so its chip names it.
  if (fixtures && process.env.NOD_CLAUTH_FIXTURE) orcaPrefs.rememberLaunch('local', 'fixture-acme-api::/fixture/crew-issue-412', 'work');
  const vapid = phone ? await loadOrCreateVapid() : undefined;
  const assetLinks = phone ? await loadAssetLinks(settings.android.packageId) : undefined;
  const pushSender = vapid ? webPushSender(vapid, settings.push.contact) : undefined;
  const { sync } = startBackground({ provider, devices, pushSender, fixtures });
  const app = createApp({
    provider,
    sync,
    port,
    mode: SERVICE ? 'service' : 'own',
    token: fixtures ? newSessionToken() : await loadOrCreateSessionToken(),
    distDir,
    phone,
    orca,
    settings,
    settingsPath: defaultSettingsPath(),
    restart: exitRestarter(),
    devices,
    pairing: fixtures ? new PairingCodes() : await PairingCodes.open(),
    activity,
    orcaPrefs,
    vapidPublicKey: vapid?.publicKey,
    pushSender,
    assetLinks,
    buildId: await readBuildId(distDir),
  });

  const server = serve({ fetch: app.fetch, port, hostname: '127.0.0.1' }, () => {
    const mode = fixtures ? ' (fixture data, no GitHub calls)' : '';
    const bound = `http://127.0.0.1:${port}`;
    if (SERVICE) {
      for (const line of startupLines({ bound, phone, deviceCount: devices.list().length })) console.log(line);
      return;
    }
    console.log(`Nod running at ${bound}${mode}`);
    if (phone) console.log(`Phone access on: ${phoneOrigin(phone.host)}`);
  });
  server.on('error', (e: NodeJS.ErrnoException) => {
    if (e.code === 'EADDRINUSE') {
      console.error(`Port ${port} is already in use. Stop the other process or set PORT.`);
    } else {
      console.error(`Server error: ${e.message}`);
    }
    process.exit(1);
  });
}

void main();
