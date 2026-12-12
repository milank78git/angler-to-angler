import { newJournalId } from './journal.js';
import { insertMarkup, replaceMarkup } from './markup.js';
/** Build the navigation actions available for this atlas record. */
function waterButtons(selector) {
  return /** @type {NodeListOf<HTMLButtonElement>} */ (by('waters').querySelectorAll(selector));
}
import { parkingPoints, waterParking, waterRating } from './water-community.js';
import { atlasMap } from './world-map.js';
import { attachFishingHours } from './water-hours.js';
import {
  attachFishingMethods,
  closureHtml,
  filterWatersByMethod,
  fishingMethods,
  watchFishingDay,
} from './water-methods.js';
import { attachWaterPhoto } from './water-photo.js';
import { attachAtlasMap, waterFeature } from './atlas-map.js';
import { languageTag } from './i18n.js';
import { countryName } from './fish-catalogue.js';
import { atlasCountryAt, suggestedAtlasCountry } from './country-lookup.js';
import { localRuleWater, matchesWater, matchesWaterType, waterDistances } from './water-directory.js';
import { waterReports } from './water-reports.js';
import { rpc } from './profile-api.js';
import * as Domain from './domain.js';
import {
  screen,
  t,
  loc,
  esc,
  by,
  button,
  icon,
  bind,
  back,
  bindBack,
  link,
  sectionTitle,
  selectField,
  emptyState,
  toast,
} from './ui.js';
/** Projects coordinates at local latitude using equal horizontal and vertical distance scales. */
export function waterMap(w, rivers, boundariesOnly = false) {
  const lines = rivers[w.id],
    pts = w.bounds.concat([w.danger], w.access ? [w.access.pt] : []);
  const cos = Math.cos((pts[0][1] * Math.PI) / 180);
  const xs = pts.map((p) => p[0] * cos),
    ys = pts.map((p) => p[1]);
  const cx = (Math.min(...xs) + Math.max(...xs)) / 2,
    cy = (Math.min(...ys) + Math.max(...ys)) / 2;
  const scale = Math.min(
    292 / (Math.max(...xs) - Math.min(...xs)),
    120 / (Math.max(...ys) - Math.min(...ys)),
  );
  /** Project river coordinates into the compact water preview. */
  const xy = (p) => [(170 + (p[0] * cos - cx) * scale).toFixed(1), (85 - (p[1] - cy) * scale).toFixed(1)];
  const paths = lines.map((line) => {
    const points = line.map((p) => xy(p).join(',')).join(' ');
    return `<polyline points="${points}" fill="none" stroke="#57978d" stroke-width="5" stroke-linejoin="round"/>`;
  });
  /** Place a labelled marker in the water detail map. */
  function marker(point, label, color) {
    const [x, y] = xy(point);
    return `<g transform="translate(${x} ${y})"><circle r="9" fill="${color}" stroke="white" stroke-width="1.7"/>
      <text y="3.8" text-anchor="middle" fill="white" font-size="11" font-weight="bold">${label}</text></g>`;
  }
  return `<figure><svg aria-label="${esc(t('waters.overview_of_river_and_boundary_points'))}" role="img" viewBox="0 0 340 170">
    <defs><pattern id="grid" width="22" height="22" patternUnits="userSpaceOnUse"><path d="M22 0H0V22" fill="none"
      stroke="#cbd8cd" stroke-width=".8"/></pattern></defs>
    <rect width="340" height="170" fill="url(#grid)"/>${paths.join('')}
    ${marker(w.bounds[0], '1', '#294f43')}${marker(w.bounds[1], '2', '#294f43')}${boundariesOnly ? '' : marker(w.danger, '!', '#9c4736')}
    ${w.access && !boundariesOnly ? marker(w.access.pt, 'A', '#33668c') : ''}<text x="315" y="21" font-size="12" fill="#476554">↑ N</text>
    </svg><figcaption>${link('https://www.openstreetmap.org/copyright', '© OpenStreetMap contributors · ODbL')}</figcaption></figure>`;
}
/** Read the active owner's bookmark for this water and atlas pack. */
function isFavorite(pack, w) {
  return localStorage.getItem(`water.${window.Device.subjectId()}.${pack.id}.${w.id}`) === '1';
}
/** Render the current bookmark state and accessible toggle label. */
function favoriteButton(pack, w) {
  const saved = isFavorite(pack, w);
  const label = saved ? t('waters.remove_from_favorites') : t('waters.save_to_favorites');
  return `<button class="icon-btn favorite" type="button" data-favorite="${esc(w.id)}"
    aria-label="${esc(label + ' · ' + w.name)}" aria-pressed="${saved}">${icon('bookmark')}</button>`;
}
/** Persist the bookmark change and notify observers of the updated favourites. */
function toggleFavorite(pack, id) {
  const w = pack.waters.find((x) => x.id === id);
  const key = `water.${window.Device.subjectId()}.${pack.id}.${id}`;
  if (isFavorite(pack, w)) localStorage.removeItem(key);
  else {
    // A deliberate re-add can have the exact same bytes as the last acknowledged favorite.
    localStorage.setItem(
      'journal.sync.v1.' + window.Device.subjectId() + '.added.pref/water/' + pack.id + '.' + id,
      newJournalId(),
    );
    localStorage.setItem(key, '1');
  }
  window.dispatchEvent(new Event('favourites-changed'));
  window.dispatchEvent(new Event('journal-edited'));
}
let locationRequest = 2000000;

/** Describe the published geographic scope even for countries without an offline edition. */
function coverage(directory, country) {
  if (!country) return '';
  const links = [];
  if (country === 'CZ')
    links.push(
      link('https://ris.rybsvaz.cz/soupisy', t('sources.crs.short')),
      link('https://mrsbrno.cz/reviry', 'MRS'),
    );
  const providers = Object.values(directory.sources.providers).filter((p) => p.country === country);
  links.push(...providers.map((p) => link(p.url, p.label + ' · ' + p.scope)));
  const local = directory.sources.directories[country];
  if (local) links.push(link(local[1], local[0]));
  const rules = directory.countries[country];
  if (rules?.authority) links.push(link(rules.authority, t('waters.national_fishing_information')));
  if (rules?.url) links.push(link(rules.url, 'FAOLEX · ' + countryName(country)));
  const missing = !providers.length && country !== 'CZ';
  return (
    (missing ? '<p>' + t('waters.an_offline_directory_is_not_yet_available') + '</p>' : '') +
    links.map((l) => '<p>' + l + '</p>').join('')
  );
}

/** Build the interactive water list from the active directory and available parking data.
 * @param {import('../../../../types/screens.js').ScreenContext} context
 */
export async function listWaters({ view, pack, nav, waterDirectory }) {
  const parking = await parkingPoints().catch(() => null);
  if (!view.active()) return;
  const collator = new Intl.Collator(languageTag, {
    numeric: true,
    sensitivity: 'base',
    ignorePunctuation: true,
  });
  const ordered = [...waterDirectory.waters].sort(
    (a, b) =>
      collator.compare(a.name, b.name) ||
      collator.compare(a.number || '', b.number || '') ||
      collator.compare(a.key, b.key),
  );
  const atlas = { ...pack, waters: ordered };
  const { route } = view;
  // RIS often qualifies every permission with rig or bait rules. Respect an explicit strict search on return.
  route.includeConditional ??= true;
  if (!parking && route.parkingOnly) {
    route.parkingOnly = false;
    route.filtersOpen = true;
  }
  if (route.geography !== waterDirectory.geography) {
    delete route.distances;
    route.geography = waterDirectory.geography;
  }
  const countries = Object.keys(waterDirectory.countries)
    .map((code) => [code, countryName(code)])
    .sort((a, b) => a[1].localeCompare(b[1], languageTag));
  const subject = window.Device.subjectId();
  const countryPreference = 'atlas.country.' + subject;
  const locationChoice = 'atlas.location-choice.' + subject;
  const previous = localStorage.getItem(countryPreference);
  const savedCountry = previous === '' || countries.some(([code]) => code === previous);
  if (route.country === undefined && !route.additions) {
    route.country = savedCountry
      ? previous
      : suggestedAtlasCountry(
          ordered,
          window.Device.networkCountry?.(),
          Intl.DateTimeFormat().resolvedOptions().timeZone,
          window.Device?.systemLocaleTag?.() || navigator.language,
        );
  }
  const offerLocation = !route.additions && !savedCountry && !localStorage.getItem(locationChoice);
  replaceMarkup(
    screen,
    `<div class="page-intro"><div class="title-mark">${icon('map')}</div><h1>${t('atlas.title')}</h1></div>
    ${
      offerLocation
        ? `<aside id="atlas-location-offer" class="surface" aria-labelledby="atlas-location-title">
          <h2 id="atlas-location-title">${t('atlas.location_title')}</h2><p>${t('atlas.location_explanation')}</p>
          <div class="quick-actions">${button('atlas-location-use', t('atlas.location_use'), 'primary', 'navigation')}
          ${button('atlas-location-skip', t('atlas.location_skip'), 'secondary')}</div></aside>`
        : ''
    }
    <p id="nearby-status" role="status"></p>
    <div class="quick-actions home-features">${button('home-market', t('tips.title'), 'primary')}
      ${button('home-fish', t('fish_catalogue.title'), 'secondary', 'fish-symbol')}</div>
    <div class="catalog-tools"><div class="search-box">${icon('search')}<label class="sr" for="search">
      ${t('waters.name_water_number_or_town')}</label><input type="search" id="search" value="${esc(route.query || '')}"
      placeholder="${esc(t('waters.search_waters_numbers_or_towns'))}"></div>
    <div class="atlas-actions">${button('atlas-filter-toggle', t('settings.filters'), 'secondary', 'sliders-horizontal')}
      ${button('atlas-settings', t('settings.title'), 'secondary')}${button('map-toggle', t('atlas.map'), 'secondary', 'map')}</div>
    <div id="atlas-filters">
    ${button('atlas-locate-country', t('atlas.location_use'), 'secondary', 'navigation')}
    ${button('nearby', t('waters.sort_by_location'), 'secondary', 'navigation')}
    ${selectField(
      'water-country',
      t('waters.fishery_country'),
      [['', t('waters.all_countries')], ...countries],
      route.country || '',
    )}
    ${selectField(
      'water-type',
      t('waters.water_type'),
      [
        ['', t('common.all')],
        ['trout', t('waters.trout_water')],
        ['nontrout', t('waters.non_trout_water')],
      ],
      route.waterType || '',
    )}
    <fieldset><legend>${esc(t('methods.title'))}</legend>
    ${selectField(
      'water-method',
      t('methods.technique'),
      [['', t('common.all')], ...fishingMethods.map((key) => [key, t('methods.' + key)])],
      route.method || '',
    )}
    <label class="card-option"><input id="water-boat" type="checkbox"${route.boatOnly ? ' checked' : ''}>
      ${esc(t('methods.boat'))}</label>
    <label for="water-method-day">${esc(t('methods.day'))}</label>
    <input id="water-method-day" type="date">
    <label class="card-option"><input id="water-method-conditional" type="checkbox"${route.includeConditional ? ' checked' : ''}>
      ${esc(t('methods.include_conditional'))}</label>
    <p class="meta">${esc(t('methods.coverage'))}</p></fieldset>
    <label class="card-option"><input id="water-parking" type="checkbox"${route.parkingOnly ? ' checked' : ''}
      ${parking ? '' : ' disabled'}>${esc(t('parking.filter'))}</label>
    <div id="parking-index-error" hidden><span role="status">${esc(t('parking.filter_offline'))}
      </span> ${button('retry-parking-index', t('common.retry'), 'secondary')}</div>
    ${parking ? '' : '<p role="status">' + esc(t('parking.unavailable')) + '</p>' + button('retry-parking', t('common.retry'), 'secondary')}
    <details id="atlas-sources"><summary>${t('seasons.coverage_and_sources')}</summary><div id="water-coverage"></div></details></div>
    <div class="filter-row"><div class="segments">${button('all-waters', t('common.all'))}
      ${button('saved', t('waters.favorites'), '', 'bookmark')}</div><span class="count" id="found" role="status"></span></div></div>
    <button id="water-method-more" type="button" class="secondary" hidden></button>
    <p id="water-method-message" role="status" hidden></p>
    <button id="water-method-browse" type="button" class="secondary" hidden></button>
    <button id="water-method-settings" type="button" class="secondary" hidden>${esc(t('common.water_atlas_updates'))}</button>
    ${route.additions ? '<p class="meta">' + t('alerts.waters') + ' · ' + button('clear-additions', t('common.all'), 'secondary') + '</p>' : ''}
      <section id="atlas-world" class="surface" hidden></section><div id="waters" class="water-list"></div>
      ${button('more-waters', t('waters.show_more_waters'), 'secondary')}`,
  );
  if (route.additions)
    bind('clear-additions', () => {
      delete route.additions;
      nav.show();
    });
  const filters = by('atlas-filters'),
    toggle = by('atlas-filter-toggle');
  /** Keep the rendered filter controls synchronized with the route state. */
  function syncFilters() {
    filters.hidden = !(route.filtersOpen ?? matchMedia('(min-width: 600px)').matches);
    toggle.setAttribute('aria-expanded', String(!filters.hidden));
    toggle.querySelector('span').textContent = [
      t('settings.filters'),
      route.country && countryName(route.country),
      route.parkingOnly && t('parking.filter'),
      route.method && t('methods.' + route.method),
      route.boatOnly && t('methods.boat'),
      route.waterType && t(route.waterType === 'trout' ? 'waters.trout_water' : 'waters.non_trout_water'),
    ]
      .filter(Boolean)
      .join(' · ');
  }
  toggle.setAttribute('aria-controls', filters.id);
  toggle.onclick = () => {
    route.filtersOpen = filters.hidden;
    syncFilters();
  };
  syncFilters();
  if (!parking) bind('retry-parking', () => nav.show());
  let sharedParking = new Set(),
    parkingRequest = 0;
  const indexError = by('parking-index-error');
  /** Retrieve shared parking records for the current map filter. */
  async function loadSharedParking() {
    const request = ++parkingRequest;
    indexError.hidden = true;
    try {
      const data = await rpc('parking_waters');
      if (!view.active() || request !== parkingRequest) return;
      if (!Array.isArray(data?.waters)) throw Error('Invalid parking index');
      sharedParking = new Set(data.waters);
      if (route.parkingOnly) results();
    } catch {
      if (view.active() && request === parkingRequest) indexError.hidden = !route.parkingOnly;
    }
  }
  bind('retry-parking-index', loadSharedParking);
  by('water-parking').onchange = () => {
    indexError.hidden = true;
    route.parkingOnly = by('water-parking').checked;
    if (route.parkingOnly) loadSharedParking();
    route.limit = pageSize;
    syncFilters();
    results();
  };
  bind('atlas-settings', () => window.Device?.openWaterSettings?.());
  bind('water-method-settings', () => window.Device?.openWaterSettings?.());
  by('home-market').hidden = Boolean(window.Device?.groupSharingOnly?.());
  bind('home-market', () => nav.open('marketShelf'));
  bind('home-fish', () => nav.open('fishCatalogue'));
  const pageSize = 40;
  let pending = 0,
    locatingCountry = false;
  const distanceNote = t('waters.approximate_distance_to_the_mapped_water_section');
  const status = by('nearby-status');
  if (route.distances) status.textContent = distanceNote;

  /** Retire the current location suggestion. */
  function dismissOffer() {
    const offer = by('atlas-location-offer');
    if (offer) {
      offer.hidden = true;
      localStorage.setItem(locationChoice, '1');
      window.dispatchEvent(new Event('journal-edited'));
    }
  }
  /** Apply the new country to the route and its visible atlas results. */
  function setCountry(code) {
    route.country = code;
    localStorage.setItem(countryPreference, code);
    window.dispatchEvent(new Event('journal-edited'));
    by('water-country').value = code;
    by('atlas-sources').hidden = !code;
    replaceMarkup(by('water-coverage'), coverage(waterDirectory, code));
    syncFilters();
  }
  /** Update location controls while a native fix is pending. */
  function setLocationBusy(busy) {
    by('nearby').disabled = busy;
    by('atlas-locate-country').disabled = busy;
  }
  /** Cancel the current native lookup before replacing its result or leaving the view. */
  function cancelLocation() {
    if (pending) window.Device.cancelLocation(pending);
    pending = 0;
  }
  /** Start a location lookup for the angler's explicit atlas action. */
  function requestLocation(findCountry) {
    if (pending) return;
    if (!window.Device?.atlasLocation) return toast(t('waters.location_unavailable'));
    dismissOffer();
    locatingCountry = findCountry;
    pending = ++locationRequest;
    setLocationBusy(true);
    status.textContent = t('atlas.locating');
    window.Device.atlasLocation(pending);
  }
  /** Accept a location reply only for the pending request from this water list. */
  const receive = async ({ detail }) => {
    if (!view.active() || !pending || detail.id !== pending) return;
    try {
      const fix = detail.fix;
      if (
        !Number.isFinite(fix?.lat) ||
        !Number.isFinite(fix?.lon) ||
        Math.abs(fix.lat) > 90 ||
        Math.abs(fix.lon) > 180
      ) {
        status.textContent = t('atlas.location_failed');
        return;
      }
      const warnings = [];
      let country;
      if (locatingCountry) {
        country = await atlasCountryAt(fix).catch(() => '');
        if (!view.active() || detail.id !== pending) return;
        if (!country) warnings.push(t('fish_catalogue.country_unavailable_choose_it_from_the_list'));
      }
      const geometry = await waterDirectory.geography().catch(() => {
        warnings.push(t('waters.could_not_load_the_water_outlines'));
        return {};
      });
      if (!view.active() || detail.id !== pending) return;
      const distances = waterDistances(atlas.waters, geometry, fix);
      if (locatingCountry) {
        if (country) setCountry(country);
        else {
          route.filtersOpen = true;
          syncFilters();
        }
      }
      route.distances = distances;
      // Apply the explicit request once, including when the angler opens the map after using the list.
      route.pendingMapFocus = { lat: fix.lat, lon: fix.lon, accuracy: fix.accuracy };
      route.limit = pageSize;
      status.textContent = warnings.length ? warnings.join(' ') : distanceNote;
      results();
    } catch {
      if (view.active() && detail.id === pending) status.textContent = t('atlas.location_failed');
    } finally {
      if (view.active() && detail.id === pending) {
        pending = 0;
        setLocationBusy(false);
      }
    }
  };
  window.addEventListener('angler-position', receive);
  if (offerLocation) {
    bind('atlas-location-use', () => requestLocation(true));
    bind('atlas-location-skip', dismissOffer);
  }
  bind('atlas-locate-country', () => requestLocation(true));
  bind('nearby', () => requestLocation(false));
  view.dispose = () => {
    window.removeEventListener('angler-position', receive);
    cancelLocation();
    map?.dispose();
  };
  let map,
    shapes,
    mapGeneration = 0;
  const mapHost = by('atlas-world');
  bind('map-toggle', () => {
    route.mapOpen = !route.mapOpen;
    results();
  });
  /** Share the reason for an empty search and the appropriate action across the list and map. */
  function methodFeedback(candidates, total, qualified, closure, day, today) {
    const count = [t('waters.waters'), total];
    if (qualified && route.includeConditional) {
      count.push(t('methods.conditional'));
      if (qualified !== total) count.push(qualified);
    }
    by('found').textContent = count.join(' · ');
    const more = by('water-method-more');
    more.hidden = route.includeConditional || !qualified;
    more.textContent = more.hidden ? '' : t('methods.include_conditional') + ' · ' + qualified;
    const canBrowse = candidates.length > 0 && !total && !qualified;
    const browse = by('water-method-browse');
    browse.hidden = !canBrowse;
    browse.textContent = canBrowse ? t('methods.browse') + ' ·\u00a0' + candidates.length : '';
    const message = by('water-method-message');
    const missingLocal = !closure && canBrowse && !candidates.some((water) => water.methodRules?.[day]);
    const missingDay =
      missingLocal &&
      (!route.country || route.country === 'CZ') &&
      !atlas.waters.some((water) => water.methodRules?.[day]);
    message.hidden = !closure && !canBrowse;
    message.classList.toggle('field-warning', !!closure);
    if (closure) {
      replaceMarkup(message, closureHtml(closure));
    } else {
      message.textContent = message.hidden
        ? ''
        : t(missingDay ? 'methods.no_day_data' : missingLocal ? 'methods.no_local_data' : 'methods.empty');
    }
    by('water-method-settings').hidden = !missingDay || day !== today || !window.Device?.openWaterSettings;
  }
  /** Rebuild the visible results from the current country, query and location filters. */
  function results() {
    const q = Domain.fold(route.query || '');
    const { distances, limit = pageSize } = route;
    const today = Domain.today('Europe/Prague');
    const day = route.methodDay || today;
    by('water-method-day').value = day;
    const methodFilters = {
      method: route.method,
      boatOnly: route.boatOnly,
      methodDay: day,
      includeConditional: route.includeConditional,
    };
    const methodActive = route.method || route.boatOnly;
    const candidates = atlas.waters.filter(
      (w) =>
        (!route.additions || route.additions.has(w.code ? w.provider + ':' + w.code : w.key)) &&
        (!route.country || route.country === w.country) &&
        (!route.favorites || isFavorite(pack, w)) &&
        (!route.parkingOnly || parking[w.key]?.length > 0 || sharedParking.has(w.key)) &&
        matchesWaterType(w, route.waterType) &&
        matchesWater(w, q),
    );
    const { matches, conditional, closure } = filterWatersByMethod(
      candidates,
      methodFilters,
      waterDirectory.ruleEdition?.rules,
    );
    if (distances)
      matches.sort((a, b) => (distances.get(a.id) ?? Infinity) - (distances.get(b.id) ?? Infinity));
    const shown = matches.slice(0, limit);
    const generation = ++mapGeneration;
    mapHost.hidden = !route.mapOpen;
    by('waters').hidden = !!route.mapOpen;
    by('map-toggle').setAttribute('aria-pressed', String(!!route.mapOpen));
    by('map-toggle').querySelector('span').textContent = t(route.mapOpen ? 'atlas.list' : 'atlas.map');
    if (!route.mapOpen) map?.pause();
    if (route.mapOpen) {
      map ||= atlasMap(mapHost, route, (id) => nav.open('water', { id, methodDay: route.methodDay }));
      shapes ||= waterDirectory.geography().catch(() => {
        shapes = null;
        return {};
      });
      shapes.then((geometry) => {
        if (view.active() && generation === mapGeneration)
          map.update(
            matches,
            geometry,
            JSON.stringify([
              q,
              route.country,
              route.favorites,
              !!route.parkingOnly,
              route.method,
              route.boatOnly,
              day,
              route.includeConditional,
              route.waterType,
            ]),
          );
      });
    }
    by('more-waters').hidden = !!route.mapOpen || matches.length <= limit;
    by('all-waters').setAttribute('aria-pressed', String(!route.favorites));
    by('saved').setAttribute('aria-pressed', String(!!route.favorites));
    methodFeedback(candidates, matches.length, conditional.size, closure, day, today);
    replaceMarkup(
      by('waters'),
      shown
        .map(
          (
            w,
          ) => `<article class="water-card"><button type="button" class="water-open" data-water="${esc(w.id)}">
            <span class="water-copy"><span class="number">
            ${esc([w.number || w.code, w.country].filter(Boolean).join(' · '))}</span><strong>${esc(w.name)}</strong>
            <span class="sub">${esc(w.area)}${distances?.has(w.id) ? ' · ' + distances.get(w.id).toFixed(1) + ' km' : ''}
            ${methodActive && !closure ? ' · ' + esc(t(conditional.has(w) ? 'methods.conditional' : 'methods.check_conditions')) : ''}
            </span>${closure ? '<span class="water-closure">' + esc(t('fish-catalogue.closed.season')) + '</span>' : ''}
            </span></button>${favoriteButton(pack, w)}</article>`,
        )
        .join('') ||
        (methodActive && candidates.length
          ? ''
          : emptyState(
              route.favorites ? 'bookmark' : 'search',
              route.favorites && !q && !route.parkingOnly && !route.waterType
                ? t('waters.no_favorites_yet')
                : t('waters.no_matching_water'),
              route.parkingOnly
                ? t('parking.filter_empty')
                : route.favorites && !q
                  ? t('waters.use_the_bookmark_beside_a_water_to')
                  : t('waters.try_another_number_name_or_town'),
            )),
    );
    waterButtons('[data-water]').forEach(
      (b) => (b.onclick = () => nav.open('water', { id: b.dataset.water, methodDay: route.methodDay })),
    );
    waterButtons('[data-favorite]').forEach(
      (b) =>
        (b.onclick = () => {
          toggleFavorite(atlas, b.dataset.favorite);
          results();
          const target = Array.from(waterButtons('[data-favorite]')).find(
            (el) => el.dataset.favorite === b.dataset.favorite,
          );
          (target || by('saved')).focus({ preventScroll: true });
        }),
    );
  }
  bind('more-waters', () => {
    const previous = route.limit || pageSize;
    route.limit = previous + pageSize;
    results();
    waterButtons('[data-water]')[previous]?.focus();
  });
  by('water-country').onchange = () => {
    cancelLocation();
    // A manual destination takes precedence over a location queued while the map was hidden.
    delete route.pendingMapFocus;
    setLocationBusy(false);
    dismissOffer();
    status.textContent = route.distances ? distanceNote : '';
    setCountry(by('water-country').value);
    route.limit = pageSize;
    results();
  };
  bind('all-waters', () => {
    route.favorites = false;
    route.limit = pageSize;
    results();
  });
  bind('saved', () => {
    route.favorites = true;
    route.limit = pageSize;
    results();
  });
  by('search').oninput = () => {
    route.query = by('search').value;
    route.limit = pageSize;
    results();
  };
  /** Keep selection, pagination, list and map synchronized when a method filter changes. */
  function changeMethods() {
    route.method = by('water-method').value;
    route.boatOnly = by('water-boat').checked;
    route.includeConditional = by('water-method-conditional').checked;
    route.limit = pageSize;
    syncFilters();
    results();
  }
  by('water-method').onchange = changeMethods;
  by('water-type').onchange = () => {
    route.waterType = by('water-type').value;
    changeMethods();
  };
  by('water-boat').onchange = changeMethods;
  by('water-method-conditional').onchange = changeMethods;
  bind('water-method-more', () => {
    by('water-method-conditional').checked = true;
    changeMethods();
  });
  bind('water-method-browse', () => {
    by('water-method').value = '';
    by('water-boat').checked = false;
    changeMethods();
  });
  by('water-method-day').onchange = () => {
    route.methodDay = by('water-method-day').value || undefined;
    changeMethods();
  };
  by('atlas-sources').hidden = !route.country;
  replaceMarkup(by('water-coverage'), coverage(waterDirectory, route.country));
  watchFishingDay(view, results);
  if (route.parkingOnly) loadSharedParking();
}
/** Render the actions available on this water's detail screen. */
function waterActions() {
  return (
    '<div class="quick-actions">' +
    button('new-trip', t('waters.log_a_trip'), 'primary', 'plus') +
    button('open-rules', t('common.seasons_sizes'), 'secondary', 'calendar-days') +
    button('open-activity', t('common.water_activity'), 'secondary') +
    button('open-discussion', t('common.observations_and_questions'), 'secondary') +
    button('water-market', t('tips.title'), 'secondary') +
    '</div><section class="surface" id="parking"></section><section class="surface" id="water-rating"></section>'
  );
}

/** Connect the detail controls to the selected water's stable identity. */
function bindWaterActions(nav, water, view, rules) {
  attachFishingHours(by('water-hours'), water, view);
  attachFishingMethods(by('water-methods'), water, view, rules);
  bind('new-trip', () => nav.open('newTrip', { water: water.id }));
  bind('open-rules', () => nav.open('waterRules', { id: water.id }));
  if (window.Device?.groupSharingOnly?.()) {
    for (const id of ['open-activity', 'open-discussion', 'water-market', 'parking', 'water-rating'])
      by(id).hidden = true;
    return;
  }
  waterParking(by('parking'), water, nav);
  waterRating(by('water-rating'), water);
  bind('open-activity', () => nav.open('waterActivity', { id: water.id }));
  bind('open-discussion', () => nav.open('waterDiscussion', { id: water.id }));
  bind('water-market', () => nav.open('marketShelf', { water: water.key }));
}

/** Resolve the current water and present its map, local information and community actions.
 * @param {import('../../../../types/screens.js').ScreenContext} context
 */
export function waterScreen({ view, pack, rivers, nav, waterDirectory }) {
  const { route } = view;
  const site = waterDirectory.byId.get(route.id);
  if (!site) return nav.back();
  const w = localRuleWater(pack, site);
  const bundled = site.photo || pack.waterPhotos?.[site.key];
  const feature = w
    ? waterFeature({ ...site, points: w.bounds }, waterDirectory, rivers[w.id])
    : waterFeature(site, waterDirectory);
  const heading =
    '<header class="water-heading"><h1>' +
    esc(site.name) +
    '</h1>' +
    (w ? favoriteButton(pack, w) : '') +
    '</header><p class="area-line" id="water-hours" hidden></p>' +
    '<section class="surface" id="water-methods" hidden></section><section id="water-photo"></section>';
  if (!w) {
    const us = site.provider === 'FWP';
    const publisher =
      site.publisher || { CRS: t('sources.crs.name'), MRS: t('sources.mrs.name') }[site.provider];
    const types = {
      section: t('waters.fishing_section'),
      management: t('waters.fishery_management_area_reference_point'),
      access: t('waters.fishing_access_site'),
      fishery: t('waters.fishery'),
      pond: t('waters.pond'),
      water: t('waters.water_body'),
    };
    const facts = us
      ? [t('waters.fishing_access_site'), site.area, site.access.pt.slice().reverse().join(', ')]
      : [
          site.number,
          types[site.kind],
          typeof site.trout === 'boolean' &&
            (site.trout ? t('waters.trout_water') : t('waters.non_trout_water')),
          site.scope,
          site.status,
          site.area !== site.scope && site.publisher && site.area,
          site.licence,
          site.region,
          site.manager && t('waters.organisation') + ' · ' + site.manager,
          site.acreage && site.acreage + ' ha',
          site.length && site.length + ' km',
        ];
    replaceMarkup(
      screen,
      back(t('atlas.title')) +
        heading +
        '<section class="surface" id="atlas-map"></section><section class="surface">' +
        sectionTitle('map', t('waters.official_details')) +
        facts
          .filter(Boolean)
          .map((value) => '<p>' + esc(value) + '</p>')
          .join('') +
        link(site.source, publisher) +
        (us
          ? ''
          : '<p class="meta">' +
            t('waters.imported_on') +
            ' · ' +
            esc(site.asOf || waterDirectory.asOf) +
            '</p>' +
            (site.mapped
              ? '<p>' + t('waters.nearby_sorting_uses_the_published_water_outline') + '</p>'
              : site.lines
                ? '<p>' + t('waters.nearby_sorting_uses_the_published_course_of') + '</p>'
                : site.points
                  ? '<details><summary>' +
                    t('waters.published_coordinates') +
                    ' (' +
                    site.points.length +
                    ')</summary>' +
                    site.points.map(([lon, lat]) => '<p>' + esc(lat) + ', ' + esc(lon) + '</p>').join('') +
                    '</details>'
                  : '<p>' + t('waters.this_water_has_no_location_in_the') + '</p>')) +
        '</section>' +
        waterActions() +
        '<section class="surface"><h2>' +
        t('waters.water_reports') +
        '</h2><div id="water-reports"></div></section>',
    );
    bindBack(nav);
    bindWaterActions(nav, site, view, waterDirectory.ruleEdition?.rules);
    attachWaterPhoto(by('water-photo'), site, bundled, feature, view);
    attachAtlasMap(by('atlas-map'), site, waterDirectory, view, feature);
    if (window.Device?.groupSharingOnly?.()) by('water-reports').parentElement.hidden = true;
    else waterReports(by('water-reports'), site.key, view);
    return;
  }
  replaceMarkup(
    screen,
    back(t('atlas.title')) +
      heading +
      `<p class="area-line">${icon('map-pin')}${esc(w.number)} · ${esc(loc(pack.label))} · ${esc(w.area)}</p>
    <div class="columns"><section class="surface" id="atlas-map"></section>
    <section class="surface">${sectionTitle('navigation', t('waters.getting_to_the_water'))}${
      w.access
        ? `<p>${esc(loc(w.access))}</p><div class="actions">
            ${button('navigate', t('waters.open_directions'), 'secondary', 'navigation')}</div><div class="rulesrc">
            ${link(w.access.source, t('waters.access_point_source'))}</div>`
        : `<p class="muted">${t('waters.this_pack_has_no_verified_access_point')}</p>`
    }</section></div>${waterActions()}`,
  );
  bindBack(nav);
  bindWaterActions(nav, site, view, waterDirectory.ruleEdition?.rules);
  attachWaterPhoto(by('water-photo'), site, bundled, feature, view);
  attachAtlasMap(by('atlas-map'), site, waterDirectory, view, feature, w);
  const waterKey = site.key;
  insertMarkup(
    screen,
    'beforeend',
    '<section class="surface"><h2>' +
      t('waters.water_reports') +
      '</h2><div id="water-reports"></div></section>',
  );
  if (window.Device?.groupSharingOnly?.()) by('water-reports').parentElement.hidden = true;
  else waterReports(by('water-reports'), waterKey, view);
  insertMarkup(
    by('water-reports').parentElement,
    'beforebegin',
    link(w.source, t('waters.official_fishery_record')),
  );

  const marketButton = by('water-market');
  // Availability is online. The atlas and the link remain usable while counts load or fail.
  if (!marketButton.hidden)
    rpc('tips', { op: 'count', args: { water: waterKey } })
      .then((result) => {
        if (view.active()) marketButton.querySelector('span').textContent += ' (' + result.count + ')';
      })
      .catch(() => {
        if (view.active())
          marketButton.querySelector('span').textContent += ' · ' + t('waters.count_unavailable');
      });
  const fav = /** @type {HTMLButtonElement} */ (screen.querySelector('[data-favorite]'));
  fav.onclick = () => {
    toggleFavorite(pack, w.id);
    fav.setAttribute('aria-pressed', String(isFavorite(pack, w)));
    fav.setAttribute(
      'aria-label',
      (isFavorite(pack, w) ? t('waters.remove_from_favorites') : t('waters.save_to_favorites')) +
        ' · ' +
        w.name,
    );
  };
  if (w.access)
    bind('navigate', () =>
      window.Device
        ? Device.navigate(w.access.pt[1], w.access.pt[0])
        : toast(t('waters.directions_are_available_on_android')),
    );
}
