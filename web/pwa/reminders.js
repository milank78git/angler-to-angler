import { action, input, node, page, t } from './panel.js';
import { download } from './media.js';
import { bytes } from './vault.js';
import { today } from './domain.js';

/** Subtract a calendar month, clamping the last day in shorter months as Android does. */
export function due(day, offset) {
  const date = new Date(day + 'T00:00:00Z');
  if (offset === 'month') {
    const end = date.getUTCDate();
    date.setUTCDate(0);
    date.setUTCDate(Math.min(end, date.getUTCDate()));
  } else date.setUTCDate(date.getUTCDate() - Number(offset));
  return date.toISOString().slice(0, 10);
}
/** Keep identifiers and exact reminder details on the client. Only delivery times and watch IDs leave it. */
export function reminders(config, client, vault, request, preferences) {
  const { account, save } = vault;
  const state = (account.reminders ??= { watch: [], photos: [], license: {}, signals: {} });
  const kinds = ['messages', 'replies', 'tips', 'catches', 'weekly', 'ratings'];
  let favourites = [],
    timer;
  /** Compare consecutive dates using the same current water rules as the season screen. */
  async function events() {
    const { activeRules } = await import('./app.js');
    const { localSeasonRule } = await import('./seasons.js');
    const pack = activeRules(),
      entries = [];
    const day = today(Intl.DateTimeFormat().resolvedOptions().timeZone);
    /** Include future reminders in both push and calendar exports. */
    function add(date, title) {
      if (date >= day) entries.push({ date, title });
    }
    for (const expiration of state.photos) add(due(expiration, 30), t('retention.notice'));
    const { expiry, reminder } = state.license;
    if (expiry && ['week', 'month'].includes(reminder)) {
      add(due(expiry, reminder === 'week' ? 7 : 'month'), t('license.title'));
      add(expiry, t('license.today').replace('{date}', expiry));
    }
    for (const key of state.watch) {
      const [id, water, species] = key.split('/');
      const site = pack?.waters.find((w) => w.id === water);
      if (!site || pack.id !== id || !pack.species[species]) continue;
      let previous;
      const start = today(pack.zone);
      for (let index = -1; index <= 366; index++) {
        const date = due(start, -index);
        const { status } = localSeasonRule(pack, site, 'main', species, date);
        if (['closed', 'outside'].includes(previous) && previous !== status)
          add(
            date,
            site.name +
              ' · ' +
              t(pack.species[species].message) +
              ' · ' +
              t(
                status === 'closed'
                  ? 'seasons.closed_season'
                  : status === 'outside'
                    ? 'seasons.outside_the_listed_closed_season'
                    : 'seasons.no_verified_rule_for_this_selection',
              ),
          );
        previous = status;
      }
    }
    return entries.sort((a, b) => a.date.localeCompare(b.date));
  }
  /** Export all-day calendar entries even without browser notifications or a push server. */
  function calendar(entries) {
    const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Angler//Reminders//EN'];
    for (const { date, title } of entries) {
      lines.push(
        'BEGIN:VEVENT',
        'UID:' + crypto.randomUUID() + '@horistum.com',
        'DTSTAMP:' + new Date().toISOString().replace(/[-:]|\.\d{3}/g, ''),
        'DTSTART;VALUE=DATE:' + date.replaceAll('-', ''),
        'SUMMARY:' + title.replace(/[\r\n]/g, ' ').replace(/[\\,;]/g, '\\$&'),
        'BEGIN:VALARM',
        'ACTION:DISPLAY',
        'DESCRIPTION:Angler',
        'TRIGGER:PT8H',
        'END:VALARM',
        'END:VEVENT',
      );
    }
    download(
      new Blob([[...lines, 'END:VCALENDAR', ''].join('\r\n')], { type: 'text/calendar' }),
      'angler.ics',
    );
  }
  /** Read non-identifying signal counters and ignore the initial baseline. */
  async function poll() {
    if (
      !navigator.onLine ||
      document.hidden ||
      document.body.classList.contains('locked') ||
      !client.active()
    )
      return;
    let changed = false;
    for (const type of ['posts', 'community']) {
      const watch = state.signals[type];
      if (!watch) continue;
      const args = { device_key: watch.id };
      const register = !watch.seen || Date.now() - watch.time > 604800000;
      const latest = register
        ? await client.rpc(
            type === 'posts' ? 'watch_favourites' : 'watch_community',
            type === 'posts' ? { ...args, water_keys: favourites } : args,
          )
        : await request('/rest/v1/rpc/angler_' + (type === 'posts' ? 'post' : 'community') + '_signal', args);
      if (watch !== state.signals[type]) continue;
      if (register) watch.time = Date.now();
      for (const key of type === 'posts' ? ['position'] : kinds) {
        if (latest[key] > watch.seen?.[key]) {
          preferences.alert(t('alerts.' + (key === 'position' ? 'new_post' : key)));
          changed = true;
        }
      }
      watch.seen = latest;
    }
    if (changed || Object.keys(state.signals).length) await save();
  }
  /** Submit the minimum reminder schedule to the authenticated same-origin scheduler. */
  async function schedule(subscription = undefined, remove = false) {
    if (
      !config.pushKey ||
      !('PushManager' in window) ||
      !navigator.serviceWorker?.controller ||
      (!state.push && !subscription)
    )
      return;
    const registration = await navigator.serviceWorker.ready;
    const sub = subscription || (await registration.pushManager.getSubscription());
    if (!sub) return;
    const times = remove ? [] : (await events()).map((e) => new Date(e.date + 'T08:00:00').getTime());
    const response = await fetch('./api/reminders', {
      method: 'POST',
      credentials: 'omit',
      redirect: 'error',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + (await client.token()) },
      body: JSON.stringify({
        endpoint: sub.endpoint,
        remove,
        times: [...new Set(times)].filter((n) => n > Date.now()),
        watches: Object.fromEntries(Object.entries(state.signals).map(([name, value]) => [name, value.id])),
      }),
    });
    if (!response.ok) throw Error('Push schedule unavailable');
  }
  /** Coalesce changes to the encrypted schedule and retry on reconnect. */
  function changed() {
    save().catch(() => preferences.alert(t('unavailable')));
    clearTimeout(timer);
    timer = setTimeout(() => schedule().catch(() => {}), 1500);
  }
  /** Obtain permission only after a deliberate button tap. */
  async function enable() {
    if ((await Notification.requestPermission()) !== 'granted') return;
    const registration = await navigator.serviceWorker.ready;
    const key = bytes(config.pushKey.replaceAll('-', '+').replaceAll('_', '/'));
    const sub = await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: key,
    });
    try {
      await schedule(sub);
    } catch (e) {
      await sub.unsubscribe();
      throw e;
    }
    state.push = true;
    await save();
    window.refreshLicense?.();
    await settings();
  }
  /** Cancel local delivery even if the server is currently unavailable. */
  async function stop() {
    clearTimeout(timer);
    if (!state.push || !navigator.serviceWorker?.controller) return;
    const sub = await (await navigator.serviceWorker.ready).pushManager.getSubscription();
    if (sub) {
      await sub.unsubscribe();
      if (navigator.onLine)
        await Promise.race([
          schedule(sub, true).catch(() => {}),
          new Promise((resolve) => setTimeout(resolve, 3000)),
        ]);
    }
    state.push = false;
    await save();
    window.refreshLicense?.();
  }
  /** Register favourite waters only after opting in and revoke previous watch keys on opt-out. */
  async function toggle(kind, on) {
    const previous = state.signals[kind];
    if (previous) await request('/rest/v1/rpc/angler_end_post_watch', { device_key: previous.id });
    if (on) state.signals[kind] = { id: crypto.randomUUID() };
    else delete state.signals[kind];
    changed();
    await poll();
    await settings();
  }
  /** Review, export or turn off reminders without granting notification permission on launch. */
  async function settings() {
    const active = page('alerts', preferences.settings);
    node('p', t('privacy')).className = 'hint';
    for (const kind of ['posts', 'community']) {
      const box = input('alerts.' + kind, 'checkbox');
      box.checked = Boolean(state.signals[kind]);
      box.onchange = () => {
        box.disabled = true;
        toggle(kind, box.checked).catch(() => preferences.alert(t('alerts.awaiting_registration')));
      };
    }
    if (
      config.pushKey &&
      'PushManager' in window &&
      'Notification' in window &&
      navigator.serviceWorker?.controller
    )
      action(
        state.push ? 'stop' : 'push',
        state.push
          ? async () => {
              await stop();
              await settings();
            }
          : enable,
        true,
      );
    const entries = await events();
    if (!active()) return;
    if (!entries.length) node('p', t('empty'));
    else action('calendar', () => calendar(entries));
    for (const entry of entries) node('p', entry.date + ' · ' + entry.title);
  }
  /** Keep the shared licence banner available offline. */
  function licenseMessage() {
    const { expiry, reminder } = state.license;
    const day = today(Intl.DateTimeFormat().resolvedOptions().timeZone);
    if (
      !expiry ||
      !['week', 'month'].includes(reminder) ||
      day < due(expiry, reminder === 'week' ? 7 : 'month')
    )
      return '';
    return t('license.' + (day > expiry ? 'expired' : day === expiry ? 'today' : 'soon')).replace(
      '{date}',
      expiry,
    );
  }
  /** Persist only data needed to compute the licence reminder. */
  function observe(name, result) {
    if (name !== 'my_details' || !result) return;
    if (state.license.expiry === result.expiry && state.license.reminder === result.reminder) return;
    state.license = { expiry: result.expiry, reminder: result.reminder };
    changed();
  }
  /** Poll only while visible and let the scheduler handle closed windows. */
  function resume() {
    poll().catch(() => {});
    schedule().catch(() => {});
  }
  window.addEventListener('online', resume);
  setInterval(() => poll().catch(() => {}), 300000);
  setTimeout(resume, 3000);
  return {
    settings,
    observe,
    stop,
    methods: {
      licenseMessage,
      licenseNotificationsEnabled: () =>
        Boolean(state.push && globalThis.Notification?.permission === 'granted'),
      enableLicenseNotifications: () => settings(),
      photoReminderDates: (raw) => {
        if (JSON.stringify(state.photos) === raw) return;
        state.photos = JSON.parse(raw);
        changed();
      },
      watching: (key) => state.watch.includes(key),
      reminder: (key, on) => {
        state.watch = state.watch.filter((v) => v !== key);
        if (on) state.watch.push(key);
        changed();
        window.reminderChanged?.();
        if (on) settings().catch(() => {});
      },
      postFavourites: (id, raw) => {
        if (id !== account.id) return;
        favourites = JSON.parse(raw);
        const watch = state.signals.posts;
        if (watch && watch.waters !== raw) {
          watch.waters = raw;
          watch.time = 0;
          poll().catch(() => {});
        }
      },
    },
  };
}
