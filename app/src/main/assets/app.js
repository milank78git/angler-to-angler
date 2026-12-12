import { dismissPhotoDetail } from './photo-retention.js';
import { rpc } from './profile-api.js';
import { replaceMarkup } from './markup.js';
import { anglerDetails, bindLicenseNotice } from './angler-details.js';
import { parkingEditor } from './parking-editor.js';
import { journalStatistics } from './journal-statistics.js';
import { dismissJournalControls } from './journal-controls.js';
import { createWaterDirectory, waterDistances } from './water-directory.js';
import { dismissWaterPicker } from './water-picker.js';
import { fishCatalogue, fishDetail, setFishingRules } from './fish-catalogue.js';
import { openGuide, closeGuide, attachHints } from './guide.js';
import { contentLanguage } from './i18n.js';
import { by, screen, t, bind, button, icon, confirmAction, dismissConfirmation } from './ui.js';
import { marketShelf, marketDetail, tipEditor as marketEditor } from './tips.js';
import { Navigation } from './navigation.js';
import { listWaters, waterScreen } from './waters.js';
import { rulesScreen } from './seasons.js';
import { listTrips, tripForm, tripScreen } from './trips.js';
import { catchForm } from './catch-form.js';
import { dismissCatchSpecies } from './catch-species.js';
import { publicCardEditor, myPublicCards } from './public-cards.js';
import { activityContribution, myActivity, waterActivity } from './water-activity.js';
import { weeklyGroups, weeklyBoard } from './weekly-catch.js';
import { messageInbox, messageThread, messageComposer } from './messages.js';
import { waterDiscussion, discussionComposer } from './discussion.js';
import { shareCard } from './share-card.js';
import { profileScreen, editProfile, directoryScreen } from './profiles.js';
import { evidenceScreen, reviewScreen } from './verification.js';
const tabs = by('tabs'),
  catalog = {};
const views = {
  anglerDetails,
  parkingEditor,
  journalStatistics,
  marketShelf,
  marketDetail,
  marketEditor,
  fishCatalogue,
  fishDetail,
  waters: listWaters,
  water: waterScreen,
  rules: rulesScreen,
  waterRules: rulesScreen,
  trips: listTrips,
  trip: tripScreen,
  newTrip: tripForm,
  newCatch: catchForm,
  shareCard,
  publicCardEditor,
  myPublicCards,
  activityContribution,
  myActivity,
  waterActivity,
  weeklyGroups,
  weeklyBoard,
  messageInbox,
  messageThread,
  messageComposer,
  waterDiscussion,
  discussionComposer,
  anglerProfile: profileScreen,
  editProfile,
  directory: directoryScreen,
  evidence: evidenceScreen,
  review: reviewScreen,
};
const nav = new Navigation(
  render,
  () =>
    confirmAction({
      title: t('journal.discard_unsaved_changes'),
      message: t('journal.leaving_this_form_will_discard_your_edits'),
      accept: t('journal.discard_changes'),
      destructive: true,
    }),
  () => window.scrollY,
  () => dismissCatchSpecies() || dismissWaterPicker(),
);

/** Forward native navigation and device events to the current screen. */
window.handleBack = () =>
  dismissPhotoDetail() || closeGuide() || dismissConfirmation() || dismissJournalControls() || nav.back();
window.reminderChanged = () => window.dispatchEvent(new Event('reminderchange'));
window.positionResult = (id, fix) =>
  window.dispatchEvent(new CustomEvent('angler-position', { detail: { id, fix } }));

/** Mount the route, restore focus and scroll, and let only the current view clear its busy indicator. */
async function render(view, area) {
  dismissPhotoDetail();
  dismissConfirmation();
  const { page } = view.route;
  const editing = [
    'anglerDetails',
    'parkingEditor',
    'newTrip',
    'newCatch',
    'editProfile',
    'discussionComposer',
    'messageComposer',
    'marketEditor',
  ].includes(page);
  tabs.hidden = editing;
  document.body.classList.toggle('editing', editing);
  for (const key of ['waters', 'rules', 'trips'])
    by('tab' + key).setAttribute('aria-current', area === key ? 'page' : 'false');
  // Retire old interactive nodes before the new screen starts asynchronous reads.
  screen.replaceChildren();
  screen.dataset.page = page;
  screen.setAttribute('aria-busy', 'true');
  try {
    const edition = catalog.waterDirectory;
    // Rendering may outlive its route when a native request or IndexedDB read is slow.
    await views[page]({ view, nav, ...catalog });
    if (!view.active()) return;
    if (edition !== catalog.waterDirectory) view.refreshWaters?.(catalog.waterDirectory);
    attachHints(screen, page, catalog.hints);
    const title = screen.querySelector('h1');
    if (title) {
      title.tabIndex = -1;
      title.focus({ preventScroll: true });
      document.title = title.textContent + ' · ' + by('brand').textContent;
    }
    window.scrollTo(0, view.route.scroll || 0);
  } catch (error) {
    if (!view.active()) return;
    console.error('Could not render ' + page, error);
    replaceMarkup(
      screen,
      '<p role="alert">' +
        t('journal.could_not_open_this_screen') +
        '</p>' +
        button('retry', t('common.retry')),
    );
    bind('retry', () => nav.show());
  } finally {
    if (view.active()) screen.removeAttribute('aria-busy');
  }
}
/** Keep the WebView theme, toggle label and Android system bars in sync. */
function setTheme(mode) {
  const dark = mode === 'dark';
  document.documentElement.dataset.theme = mode;
  by('theme').setAttribute('aria-label', dark ? t('journal.use_light_theme') : t('journal.use_dark_theme'));
  replaceMarkup(by('theme'), icon(dark ? 'sun' : 'moon'));
  if (window.Device && typeof Device.systemBars === 'function')
    Device.systemBars(dark, !!localStorage.getItem('ui.theme'));
}
/** Load the offline edition and wire device notifications before selecting the initial destination. */
async function start() {
  document.documentElement.lang = contentLanguage;
  by('guide-open').ariaLabel = by('guide-open').title = t('common.help');
  bind('guide-open', () => openGuide({ page: nav.current?.route.page }));
  bindLicenseNotice(nav);
  by('profile').textContent = t('profile.title');
  bind('profile', () => {
    if (nav.current?.route.page !== 'anglerProfile' || nav.current.route.id) nav.open('anglerProfile');
  });
  by('brand').textContent = t('app.name');
  const versionLabel = window.Device?.versionLabel?.();
  if (versionLabel) {
    by('app-version').textContent = versionLabel;
    by('app-version').hidden = false;
  }
  replaceMarkup(by('mark'), icon('fish-symbol'));
  replaceMarkup(by('offline'), icon('check') + t('journal.offline_pack'));
  window.addEventListener('journal-restored', () => {
    if (nav.current?.route.page === 'trips') nav.show();
  });
  const system = matchMedia('(prefers-color-scheme: dark)');
  /** Apply the saved theme, falling back to the Android or browser preference on a new installation. */
  const sync = () =>
    setTheme(
      localStorage.getItem('ui.theme') ||
        ((window.Device ? Device.nightMode() : system.matches) ? 'dark' : 'light'),
    );
  sync();
  if (system.addEventListener) system.addEventListener('change', sync);
  else system.addListener(sync);
  bind('theme', () => {
    const mode = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    localStorage.setItem('ui.theme', mode);
    window.dispatchEvent(new Event('journal-edited'));
    setTheme(mode);
  });
  try {
    /** Read a bundled catalogue resource and surface a missing file to the startup recovery screen. */
    const json = async (path) => {
      const response = await fetch(path);
      if (!response.ok) throw Error(path);
      return response.json();
    };
    const [pack, rivers, hints, rules] = await Promise.all(
      ['catalog.json', 'rivers.json', 'field-hints.json', 'europe-rules.json'].map(json),
    );
    Object.assign(catalog, { pack, rivers, hints });
    let bundledHours,
      installed,
      request = 0;
    /** Publish a complete atlas edition only while its request is still the newest one. */
    async function readDirectory() {
      const key = window.Device?.waterCatalogueVersion?.() || '';
      if (installed === key) return false;
      const generation = ++request;
      let directory,
        currentPack = pack,
        currentRules = rules;
      if (key) {
        try {
          const release = await json('water-update.json?revision=' + encodeURIComponent(key));
          if (release.anglingRules) {
            currentPack = JSON.parse(release.anglingRules['catalog.json']);
            const updatedRules = JSON.parse(release.anglingRules['europe-rules.json']);
            // A previously downloaded edition may still advertise countries retired in this release.
            const codes = Object.keys(updatedRules.countries);
            if (
              codes.length === Object.keys(rules.countries).length &&
              codes.every((code) => Object.hasOwn(rules.countries, code))
            ) {
              currentRules = updatedRules;
            }
          }
          // A pre-hours download can still use an applicable calendar shipped in the APK.
          // An explicit empty calendar in a newer edition withdraws the bundled hours.
          if (!Object.hasOwn(release.cz, 'fishingHours')) {
            bundledHours ??= await json('czech-fishing-hours.json');
            if (bundledHours?.asOf >= release.cz.asOf) release.cz.fishingHours = bundledHours;
          }
          directory = createWaterDirectory(
            currentPack,
            release.cz,
            release.europe,
            release.sources,
            currentRules.countries,
            release.shapes,
            currentRules,
          );
        } catch (error) {
          console.warn('Cannot open atlas edition', error);
        }
      }
      if (!directory) {
        if (catalog.waterDirectory) return false;
        currentPack = pack;
        currentRules = rules;
        const [cz, europe, sources] = await Promise.all(
          ['czech-waters.json', 'europe-waters.json', 'water-sources.json'].map(json),
        );
        directory = createWaterDirectory(pack, cz, europe, sources, rules.countries, undefined, rules);
      }
      if (request !== generation) return false;
      catalog.pack = currentPack;
      setFishingRules(currentRules);
      catalog.waterDirectory = directory;
      installed = key;
      return true;
    }
    // Register after the initial read, then recheck to catch an installation during startup.
    await readDirectory();
    window.waterCatalogueChanged = async () => {
      if (!(await readDirectory()) || !nav.current) return;
      const view = nav.current;
      if (
        ['waters', 'water', 'rules', 'waterRules', 'fishCatalogue', 'fishDetail', 'trip'].includes(
          view.route.page,
        )
      )
        nav.show();
      else view.refreshWaters?.(catalog.waterDirectory);
    };
    await window.waterCatalogueChanged();
    /** Send the active owner's known favourite water keys to the Android notification job. */
    function updatePostWaters() {
      const owner = window.Device?.subjectId?.();
      if (!owner || !window.Device?.postFavourites) return;
      const prefix = 'water.' + owner + '.' + catalog.pack.id + '.';
      const keys = [];
      for (let i = 0; i < localStorage.length; i++) {
        const name = localStorage.key(i);
        if (!name?.startsWith(prefix) || localStorage.getItem(name) !== '1') continue;
        const water = catalog.waterDirectory.byId.get(name.slice(prefix.length));
        if (water) keys.push(water.key);
      }
      window.Device.postFavourites(owner, JSON.stringify(keys.sort()));
    }
    updatePostWaters();
    window.addEventListener('favourites-changed', updatePostWaters);
    window.addEventListener('journal-restored', updatePostWaters);

    window.fieldNearby = async (lat, lon) => {
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;
      const directory = catalog.waterDirectory;
      const shapes = await directory.geography().catch(() => ({}));
      if (directory !== catalog.waterDirectory) return;
      const distances = waterDistances(directory.waters, shapes, { lat, lon });
      let nearest,
        km = 10;
      for (const [id, distance] of distances) {
        if (distance <= km) {
          nearest = directory.byId.get(id);
          km = distance;
        }
      }
      if (nearest)
        window.Device?.nearbyWater?.(
          nearest.key,
          nearest.name +
            ' · ' +
            new Intl.NumberFormat(document.documentElement.lang, { maximumFractionDigits: 1 }).format(km) +
            ' km',
        );
    };
    window.refreshFieldSettings = () => window.Device?.checkNearby?.();
    window.refreshFieldSettings();

    const destinations = [
      ['waters', t('app.waters'), 'map'],
      ['rules', t('journal.seasons'), 'calendar-days'],
      ['trips', t('journal.journal'), 'book-open'],
    ];
    tabs.setAttribute('aria-label', t('journal.main_navigation'));
    replaceMarkup(
      tabs,
      destinations.map(([k, label, glyph]) => button('tab' + k, label, 'destination', glyph)).join(''),
    );
    destinations.forEach(([k]) => bind('tab' + k, () => nav.open(k)));
    by('profile').disabled = false;
    by('license-notice').disabled = false;
    const weekly = window.Device?.weeklyDestination?.();
    const notice = window.Device?.fieldKind?.();
    const water = catalog.waterDirectory.byKey.get(window.Device?.fieldWater?.());
    if (notice === 'license') nav.open('anglerDetails');
    else if (notice === 'photoExpiry') nav.open('trips');
    else if (notice === 'messages') nav.open('messageInbox');
    else if (notice === 'ratings') nav.open('marketShelf', { shelf: 'mine' });
    else if (['tips', 'catches', 'weekly'].includes(notice)) {
      nav.show();
      window.Device?.openGroups?.();
    } else if (notice === 'replies') {
      const reply = await rpc('latest_reply').catch(() => null);
      const site = catalog.waterDirectory.byKey.get(reply?.water);
      if (site) nav.open('waterDiscussion', { id: site.id, questionId: reply.question });
      else nav.show();
    } else if (notice === 'posts' && water) nav.open('waterDiscussion', { id: water.id });
    else if (notice === 'nearby' && water) nav.open('water', { id: water.id });
    else if (notice === 'waters') {
      nav.stacks.get('waters')[0].additions = new Set(JSON.parse(window.Device.addedWaters()));
      nav.show();
    } else if (weekly)
      nav.open('weeklyBoard', { ...JSON.parse(weekly), onExit: () => window.Device.closeGroupBoard() });
    else if (window.Device?.openProfile?.()) nav.open('anglerProfile');
    else nav.show();
  } catch (error) {
    console.error('Journal startup failed', error?.name);
    screen.textContent = t('journal.could_not_open_local_data_try_restarting');
  }
}
if (document.readyState === 'loading') window.addEventListener('DOMContentLoaded', start, { once: true });
else start();

/** Let a host with in-page group management open the same board without replacing the journal. */
export function openGroupBoard(groupId, groupName) {
  nav.open('weeklyBoard', { groupId, groupName });
}

/** Read the currently installed rules, including a successfully reloaded signed atlas. */
export function activeRules() {
  return catalog.pack;
}

/** Let a host compare the same provider identities used by the atlas's additions filter. */
export function waterIdentities() {
  return catalog.waterDirectory?.waters.map((water) =>
    water.code ? water.provider + ':' + water.code : water.key,
  );
}

/** Use the regular discard guard when opening an atlas update from a notification. */
export function showNewWaters(keys) {
  nav.leave(() => {
    nav.area = 'waters';
    nav.stacks.set('waters', [{ page: 'waters', additions: new Set(keys) }]);
    nav.show();
  });
}
