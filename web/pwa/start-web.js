import { transport, profileBridge } from './transport.js';
import { options, unlock, eligible } from './vault.js';
import { atlas } from './atlas.js';

const locale = localStorage.getItem('angler.language') || navigator.language;
const locked = document.body.classList;
const config = await (await fetch('account-config.json', { cache: 'no-store' })).json();
const request = transport(config);
const directory = atlas(config, request);
// Dictionary imports resolve the selected language once. No user data may load before authentication.
Object.assign(window, { Device: { localeTag: () => locale } });
const dictionary = await import('./i18n.js');
await dictionary.loadDictionary();
const { action, node, t, input, prepare, page, documents, dismiss, error, panel } =
  await import('./panel.js');
const { authenticate, callback } = await import('./access.js');
await prepare();
const code = callback();
let status = 'pending';
/** Never claim the atlas is available offline before the full shell has installed. */
function offline(value) {
  status = value;
  const label = document.getElementById('offline');
  label.textContent = t(value);
  label.title = t(value);
}
/** Keep the original edition alive until the last editor has closed. */
async function install() {
  if (!navigator.serviceWorker) return offline('unavailable');
  const registration = await navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' });
  /** Surface failed first installs without hiding a previously usable pack. */
  function watch() {
    const worker = registration.installing;
    worker?.addEventListener('statechange', () => {
      if (worker.state === 'redundant' && !registration.active) offline('unavailable');
      if (worker.state === 'installed' && navigator.serviceWorker.controller) offline('change');
    });
  }
  registration.onupdatefound = watch;
  watch();
  await navigator.serviceWorker.ready;
  offline(registration.waiting ? 'change' : 'ready');
  if (window.waterCatalogueChanged) directory.automatic();
}
install().catch(() => offline('unavailable'));
/** Apply settings only to this browser installation. */
function appearance() {
  document.documentElement.toggleAttribute('data-large', localStorage.getItem('large') === '1');
}
appearance();
/** Attach the browser device before importing any module that snapshots the active owner. */
async function start(client, vault) {
  const { account } = vault;
  const { camera, positions, share, exportJournal, encodeWebp } = await import('./media.js');
  const { groupPages } = await import('./groups.js');
  const { reminders } = await import('./reminders.js');
  const languages = await (await fetch('ui-locales.json')).json();
  const updates = [];
  let wake,
    hiddenAt = 0,
    app,
    busy = false;
  /** Display only non-sensitive app messages while unlocked. */
  function alertUser(text) {
    if (locked.contains('locked')) return;
    if (!updates.includes(text)) updates.unshift(text);
    updates.splice(10);
    if (panel.open) {
      node('p', text);
      return;
    }
    const notice = document.getElementById('notice');
    notice.textContent = text;
    notice.hidden = false;
    setTimeout(() => {
      if (notice.textContent === text) notice.hidden = true;
    }, 6000);
  }
  /** Use a system wake lock only by preference and release it on backgrounding. */
  async function screenOn() {
    if (wake && !wake.released) await wake.release();
    if (!document.hidden && !locked.contains('locked') && localStorage.getItem('awake') === '1')
      wake = await navigator.wakeLock?.request('screen');
  }
  /** Bind a browser preference without touching Android's storage namespace. */
  function toggle(key, name, update, defaultOn = false) {
    const box = input(key, 'checkbox');
    box.checked = (localStorage.getItem(name) ?? (defaultOn ? '1' : '0')) === '1';
    box.onchange = () => {
      localStorage.setItem(name, box.checked ? '1' : '0');
      Promise.resolve(update()).catch(() => error());
    };
  }
  /** Keep a route to account controls even while the online profile is unavailable. */
  async function settings() {
    page('account', dismiss);
    node('p', account.name).className = 'account-name';
    action('common.fishing_groups', groups, true);
    action('alerts', alerts.settings);
    for (const text of updates) node('p', text);
    const label = node('label', t('settings.language'));
    const language = node('select', '', label);
    node('option', t('settings.language_system'), language).value = '';
    for (const code of languages)
      node('option', new Intl.DisplayNames([code], { type: 'language' }).of(code), language).value = code;
    language.value = localStorage.getItem('angler.language') || '';
    language.onchange = () => {
      localStorage.setItem('angler.language', language.value);
      location.reload();
    };
    if (dictionary.machineTranslated) node('p', t('settings.machine_translation_notice')).className = 'hint';
    toggle('settings.large', 'large', appearance);
    if (navigator.wakeLock) toggle('settings.screen_on', 'awake', screenOn);
    toggle('alerts.nearby', 'nearby', () => window.Device.checkNearby());
    if (config.atlasKey) {
      toggle('alerts.waters', 'waterAlerts', () => {});
      const additions = directory.installed().added;
      if (additions?.length)
        action('alerts.waters', () => {
          dismiss();
          app.showNewWaters(additions);
        });
      toggle('atlas_settings.check_automatically_every_day', 'autoAtlas', directory.automatic, true);
      action('atlas_settings.check_now', async () => {
        const date = await directory.refresh();
        node('p', t('seasons.checked') + ' · ' + date);
      });
    }
    node('p', t(status)).className = 'hint';
    node('p', t('storage')).className = 'hint';
    action('export', exportJournal);
    if (globalThis.PublicKeyCredential && !options().platform)
      action('enrol', () => {
        page('enrol', settings);
        const password = input('account.password', 'password');
        action(
          'enrol',
          async () => {
            try {
              await vault.addKey(password.value);
              await settings();
            } catch {
              error('unsupported');
            }
          },
          true,
        );
      });
    action('lock', lock);
    action('account.sign_out_on_this_phone', logout);
    const link = node('a', t('store.deletion_request'));
    link.href = 'https://milank78git.github.io/angler-to-angler/delete-account/';
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    await documents(config);
  }
  /** Erase the local unlock secret on sign-out even when the network is down. */
  async function logout() {
    locked.add('locked');
    dismiss();
    const access = account.access;

    try {
      await alerts.stop();
      if (navigator.onLine && access)
        await Promise.race([
          request('/auth/v1/logout?scope=local', {}, access).catch(() => {}),
          new Promise((resolve) => setTimeout(resolve, 3000)),
        ]);
    } finally {
      client.close();
    }
  }
  /** Hide private views while inactive, then resume the same editor after local verification. */
  function lock() {
    locked.add('locked');
    if (panel.open) dismiss();
    page('account.journal_locked');
    const password = input('account.password', 'password');
    /** Never resume a different owner or an expired grant. */
    async function resume(value = undefined) {
      let active;
      try {
        active = await unlock(value);
      } catch {
        return error('invalid');
      }
      if (active.account.id !== account.id || !eligible(account, config)) return location.reload();
      dismiss();
      locked.remove('locked');
      screenOn().catch(() => {});
      window.dispatchEvent(new Event('journal-restored'));
    }
    action('account.open_journal', () => resume(password.value), true);
    if (options().platform) action('platform', () => resume());
    action('account.back_to_sign_in', () => location.reload());
  }
  /** Revalidate foreground leases and fail closed at the end of seven days. */
  async function resumeOnline() {
    if (!eligible(account, config)) {
      locked.add('locked');
      location.reload();
      return;
    }
    if (document.hidden || busy || locked.contains('locked')) return;
    if (navigator.onLine && Date.now() - account.verified >= 86400000) {
      busy = true;
      try {
        await client.verify();
      } catch (e) {
        if (e.status === 401 || e.status === 403) client.close();
      } finally {
        busy = false;
      }
    }
    directory.automatic();
  }
  const alerts = reminders(config, client, vault, request, { settings, alert: alertUser });
  const groups = groupPages(client.rpc, account, settings, share, (group) =>
    app.openGroupBoard(group.id, group.name),
  );
  /** Pass only user-selected locations to a separate navigation context. */
  function navigate(lat, lon) {
    if (Number.isFinite(lat) && Number.isFinite(lon))
      window.open('https://maps.apple.com/?daddr=' + lat + ',' + lon, '_blank', 'noopener,noreferrer');
  }
  /** Keep device-level controls available to the shared client with no Android package dependency. */
  function openSettings() {
    settings().catch(() => error());
  }
  window.Device = {
    ...alerts.methods,
    ...positions(),
    ...camera(),
    subjectId: () => account.id,
    journalName: () => 'angler-web-' + account.id,
    journalCloudDefault: () => Boolean(account.cloudDefault),
    groupSharingOnly: () => account.band === 'child',
    profile: openSettings,
    profileSignIn: lock,
    openWaterSettings: openSettings,
    openGroups: () => groups().catch(() => error()),
    profileRequest: profileBridge(
      config.operations,
      client.rpc,
      (id, status, result) => window.profileReply?.(id, status, result),
      alerts.observe,
    ),
    shareCatch: share,
    networkCountry: () => '',
    localeTag: () => locale,
    locale: () => locale,
    systemLocaleTag: () => navigator.language,
    nightMode: () => matchMedia('(prefers-color-scheme: dark)').matches,
    systemBars: (dark) =>
      document.querySelector('meta[name=theme-color]').setAttribute('content', dark ? '#122925' : '#154b43'),
    versionLabel: () => 'Web · ' + config.version,
    waterCatalogueVersion: () => directory.installed().hash || '',
    navigate,
    driveToParking: navigate,
    findWater: (name) =>
      window.open('https://maps.apple.com/?q=' + encodeURIComponent(name), '_blank', 'noopener,noreferrer'),
    reportFish: (title, body) =>
      location.assign(
        'mailto:info@horistum.com?subject=' + encodeURIComponent(title) + '&body=' + encodeURIComponent(body),
      ),
    nearbyWater: (_id, text) => alertUser(text),
    openProfile: () => false,
    weeklyDestination: () => '',
    closeGroupBoard: () => window.handleBack?.(),
    addedWaters: () => JSON.stringify(directory.installed().added || []),
    fieldKind: () => '',
    fieldWater: () => '',
  };
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) hiddenAt = Date.now();
    else {
      if (hiddenAt && Date.now() - hiddenAt >= 60000) lock();
      hiddenAt = 0;
      resumeOnline();
      screenOn().catch(() => {});
    }
  });
  setInterval(resumeOnline, 60000);
  window.addEventListener('online', resumeOnline);
  window.addEventListener('pageshow', (event) => {
    if (event.persisted) lock();
  });
  navigator.storage?.persist?.().catch(() => {});
  const { Journal } = await import('./journal.js');
  const { binaryPhotos } = await import('./photo-storage.js');
  Object.assign(Journal, binaryPhotos(Journal));
  const { setWebpEncoder } = await import('./photo.js');
  setWebpEncoder(encodeWebp);
  app = await import('./app.js');
  window.addEventListener('atlas-additions', () => {
    const count = directory.installed().added?.length;
    if (count) alertUser(t('alerts.added').replace('{count}', String(count)));
  });
  directory.automatic();
  offline(status);
  setTimeout(() => screenOn().catch(() => {}), 0);
}
/** Hold a single owner lock for this browsing context to prevent cross-tab token rotation. */
async function launch(lock) {
  if (!lock) {
    page('busy');
    if (code) input('code', 'text', code).readOnly = true;
    action('retry', () => location.reload());
    return;
  }
  await authenticate(config, request, code, start);
  return new Promise((resolve) => window.addEventListener('pagehide', resolve, { once: true }));
}
if (navigator.locks) navigator.locks.request('angler-pwa-session', { ifAvailable: true }, launch);
else launch(true);
