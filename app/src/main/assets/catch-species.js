import { replaceMarkup } from './markup.js';
import { countryOptions, fishOption, matchingSpecies } from './fish-catalogue.js';
import { localSeasonHtml, localSeasonRule } from './seasons.js';
import { scopedFishRules, forFishingDate } from './fish-rules.js';
import { nationalRulesHtml } from './water-fish-rules.js';
import { localRuleWater } from './water-directory.js';
import { fold } from './domain.js';
import { button, by, displayDay, esc, field, icon, link, loc, selectField, t } from './ui.js';

const manual = 'manual';
const pageSize = 50;
let openPicker;

/** Close suggestions before Android Back leaves the catch form. */
export function dismissCatchSpecies() {
  if (!openPicker) return false;
  if (!openPicker.host.isConnected) {
    openPicker = undefined;
    return false;
  }
  openPicker.close(true);
  return true;
}

/** Use one visible field for both catalogue suggestions and explicitly confirmed custom names. */
export function catchSpeciesFields() {
  return (
    '<div id="catch-lookup" class="water-lookup">' +
    field(
      'catch-search',
      t('common.fish_species'),
      '<div class="water-input">' +
        icon('search') +
        '<input id="catch-search" type="search" role="combobox" required autocomplete="off" ' +
        'aria-autocomplete="list" aria-expanded="false" aria-controls="catch-suggestions" ' +
        'enterkeyhint="search" placeholder="' +
        esc(t('fish_catalogue.find_a_species')) +
        '"></div>',
    ) +
    '<select id="fish" hidden aria-hidden="true" tabindex="-1"><option value=""></option></select>' +
    '<div id="catch-popup" class="water-options" hidden>' +
    '<div id="catch-suggestions" class="water-suggestions" role="listbox" aria-label="' +
    esc(t('common.fish_species')) +
    '"></div><p id="catch-matches" role="status"></p>' +
    button('catch-more', t('fish_catalogue.more_species'), 'secondary') +
    '</div></div><p id="catch-season-warning" class="field-warning catch-rule-warning" role="status" hidden></p><div id="catch-scope"></div>'
  );
}

/** Resolve older pilot keys and scientific catalogue keys without guessing a species from free text. */
export function catchLatin(record, pack, directory) {
  const id = record.speciesId;
  return pack.species[id]?.latin || (directory?.names.has(id) ? id : undefined);
}

/** Resolve the selected scientific name in the local rules edition currently on the phone. */
function localSpeciesId(pack, latin) {
  return Object.keys(pack.species).find((key) => pack.species[key].latin === latin);
}

/** Match the national reference only where the water's published classification is supported. */
function catchWaterClass(site) {
  if (site?.country !== 'CZ' || typeof site.trout !== 'boolean') return null;
  return site.trout ? 'cztrout' : 'nontrout';
}

/** Apply the same published rules when inspecting either a draft or a saved catch. */
export function catchRulesHtml(pack, directory, site, day, latin) {
  const pilot = localRuleWater(pack, site);
  const pilotId = pilot && localSpeciesId(pack, latin);
  let html = '<p class="meta">' + esc(site.name) + ' · ' + esc(displayDay(day)) + '</p>';
  const daily = site?.speciesRules?.[day]?.[latin];
  if (pilotId || daily) {
    html +=
      '<h3>' +
      esc(t('catch_picker.main_section')) +
      '</h3>' +
      localSeasonHtml(pack, pilot, 'main', pilotId, day, daily);
  }
  const waterClass = catchWaterClass(site);
  if (directory && waterClass) return html + nationalRulesHtml(directory, site, waterClass, latin, day);
  return html + '<p>' + esc(t('dated_rules.local')) + ' ' + link(site.source, site.name) + '</p>';
}

/** Collect only restrictions verified for this water, species and fishing day. */
function catchRestrictions(pack, rules, site, day, latin) {
  const sizes = [];
  let closed = false,
    waterClosed = false;
  const local = localRuleWater(pack, site);
  const pilotId = local && localSpeciesId(pack, latin);
  const daily = site?.speciesRules?.[day]?.[latin];
  if (pilotId || daily) {
    const rule = localSeasonRule(pack, local, 'main', pilotId, day, daily);
    closed = rule.status === 'closed';
    sizes.push(rule);
  }
  const waterClass = catchWaterClass(site);
  if (rules && waterClass) {
    const { species, water } = scopedFishRules(rules, site.country, waterClass, latin);
    /** Check the source's coverage on the trip day for either a species or a whole-water rule. */
    const status = (rule) => forFishingDate(rule, rules.sources[rule.source], day);
    waterClosed = water.some((rule) => status(rule) === 'closed');
    for (const rule of species) {
      const current = status(rule);
      if (current === 'unverified') continue;
      if (current === 'closed') closed = true;
      sizes.push(rule);
    }
  }
  return { sizes, closed, waterClosed };
}

/** Use the trip's country independently of the language and the last country browsed in the catalogue. */
export function bindCatchSpecies(pack, trip, directory, original = null, onSelection = null) {
  const select = by('fish'),
    search = by('catch-search'),
    host = by('catch-lookup'),
    popup = by('catch-popup'),
    list = by('catch-suggestions');
  const pilotIds = new Map(Object.entries(pack.species).map(([id, fish]) => [fish.latin, id]));
  const fallback = Object.values(pack.species).map((fish) => ({
    latin: fish.latin,
    label: loc(fish),
    search: fold(loc(fish) + ' ' + fish.latin),
  }));
  const savedId = original && (catchLatin(original, pack, directory) || original.speciesId || manual);
  const panel = by('catch-rules'),
    body = by('catch-rule-body');
  let rulePack = pack,
    ruleDirectory = directory,
    site,
    scopeDefault = directory?.countries.includes(trip.country) ? trip.country : '',
    limit = pageSize,
    confirmedKey = savedId || '',
    confirmedName = original?.speciesName || '',
    query = '',
    editing = false,
    opened = false,
    disposed = false,
    active;
  /** Ignore late events after the form is retired or disabled. */
  const alive = () => !disposed && host.isConnected && !search.disabled;
  /** Keep the occurrence filter independent of the water used for catch rules. */
  const country = () => by('catch-country-scope')?.value ?? trip.country;
  /** Resolve catalogue and offline pilot names by scientific identifier. */
  const fish = (key) => directory?.names.get(key) || fallback.find((entry) => entry.latin === key);
  /** Display the confirmed name, including historical and custom entries. */
  const label = (key) =>
    key === manual ? confirmedName : fish(key) ? fishOption(fish(key)) : original?.speciesName || key;
  /** Preserve the stored identity when an edit keeps the original selection. */
  const unchanged = () =>
    original &&
    confirmedKey === savedId &&
    (confirmedKey !== manual || confirmedName === original.speciesName);

  if (directory) {
    replaceMarkup(
      by('catch-scope'),
      selectField('catch-country-scope', t('catch_picker.scope'), countryOptions(directory), scopeDefault),
    );
    by('catch-country-scope').onchange = () => {
      if (!alive()) return;
      filterSelection();
      showSelection();
    };
  }

  /** Apply occurrence filtering without losing a historical entry or a pending search. */
  function filterSelection() {
    limit = pageSize;
    if (
      confirmedKey &&
      confirmedKey !== manual &&
      !unchanged() &&
      country() &&
      !directory.names.get(confirmedKey)?.countries.includes(country())
    ) {
      confirmedKey = confirmedName = '';
      select.value = '';
      if (!editing) search.value = search.title = '';
    }
    populate();
  }

  /** Keep rules tied to a confirmed identity, never to a partially typed query. */
  function showSelection() {
    const latin = select.value === manual ? null : select.value || null;
    const restrictions =
      site && select.value ? catchRestrictions(rulePack, ruleDirectory?.rules, site, trip.day, latin) : null;
    const seasonWarning = by('catch-season-warning');
    const message = [
      restrictions?.waterClosed && t('seasons.fishing_is_prohibited_in_this_section'),
      restrictions?.closed && t('seasons.closed_season'),
    ]
      .filter(Boolean)
      .join(' · ');
    seasonWarning.textContent = message;
    seasonWarning.hidden = !message;
    if (message) search.setAttribute('aria-describedby', seasonWarning.id);
    else search.removeAttribute('aria-describedby');
    onSelection?.(latin, restrictions?.sizes);
    panel.hidden = !site || !select.value;
    if (panel.hidden) replaceMarkup(body, '');
    else if (panel.open) replaceMarkup(body, catchRulesHtml(rulePack, ruleDirectory, site, trip.day, latin));
  }

  /** Filter only after typing; preserve the input node and caret while rebuilding bounded suggestions. */
  function populate() {
    const text = editing ? query.trim() : '';
    const matches = !text
      ? []
      : directory
        ? matchingSpecies(directory, country(), text)
        : !trip.country || trip.country === pack.country
          ? fallback.filter((entry) => entry.search.includes(fold(text)))
          : [];
    const rows = matches.slice(0, limit).map((entry) => [entry.latin, fishOption(entry)]);
    if (text && text.length <= 100) rows.push([manual, t('catch-form.other.species') + ' · ' + text]);
    list.replaceChildren(
      ...rows.map(([key, name], index) => {
        const option = document.createElement('div');
        option.id = 'catch-suggestion-' + index;
        option.dataset.key = key;
        option.setAttribute('role', 'option');
        option.setAttribute('aria-selected', 'false');
        option.textContent = name;
        return option;
      }),
    );
    active = undefined;
    search.removeAttribute('aria-activedescendant');
    search.setCustomValidity(!select.value && text ? t('dated_rules.choose_species') : '');
    by('catch-more').hidden = matches.length <= limit;
    by('catch-matches').textContent = !text
      ? ''
      : !directory
        ? t('catch_picker.unavailable')
        : matches.length
          ? t('fish_catalogue.species_count') + ' · ' + matches.length
          : t('catch_picker.no_match');
  }

  /** Restore the last confirmed identity when a pending search is cancelled. */
  function close(restore = false) {
    opened = false;
    popup.hidden = true;
    active = undefined;
    search.setAttribute('aria-expanded', 'false');
    search.removeAttribute('aria-activedescendant');
    if (openPicker?.host === host) openPicker = undefined;
    if (restore && editing) commit(confirmedKey, confirmedName);
  }

  /** Present results below the same input without opening an unfiltered species list. */
  function show() {
    if (!alive() || !editing || !query.trim()) return;
    if (openPicker && openPicker.host !== host) openPicker.close();
    if (!opened) list.scrollTop = 0;
    opened = true;
    openPicker = { host, close };
    popup.hidden = false;
    search.setAttribute('aria-expanded', 'true');
  }

  /** Confirm a suggestion or explicit clear and notify the draft's dirty-state tracker. */
  function commit(key, name = '') {
    confirmedKey = key;
    confirmedName = name;
    editing = false;
    query = '';
    limit = pageSize;
    select.replaceChildren(new Option('', ''), ...(key ? [new Option(label(key), key)] : []));
    select.value = key;
    search.value = key ? label(key) : '';
    search.title = search.value;
    populate();
    close();
    showSelection();
    select.dispatchEvent(new Event('change', { bubbles: true }));
  }

  search.oninput = () => {
    if (!alive()) return;
    query = search.value;
    editing = true;
    limit = pageSize;
    search.title = '';
    if (!query.trim()) {
      commit('');
      return;
    }
    select.value = '';
    populate();
    showSelection();
    show();
  };
  search.onfocus = () => {
    show();
    if (!editing && confirmedKey) search.select();
  };
  search.onclick = show;
  search.oninvalid = show;
  host.addEventListener('focusout', (event) => {
    if (!host.contains(/** @type {Node} */ (event.relatedTarget))) close();
  });
  /** Dismiss suggestions when the angler taps outside the field. */
  const outside = (event) => {
    if (!host.contains(event.target)) close();
  };
  document.addEventListener('pointerdown', outside);
  // Mouse selection retains focus; pointerdown remains native so touch scrolling still works.
  list.onmousedown = (event) => event.preventDefault();
  list.onclick = (event) => {
    const option = event.target instanceof Element && event.target.closest('[role="option"]');
    if (!option || !list.contains(option) || !alive()) return;
    const key = /** @type {HTMLElement} */ (option).dataset.key;
    const name = key === manual ? query.trim() : '';
    search.focus({ preventScroll: true });
    commit(key, name);
  };
  search.onkeydown = (event) => {
    if (event.isComposing || !alive()) return;
    if (event.key === 'Escape' && (opened || editing)) {
      event.preventDefault();
      event.stopPropagation();
      close(true);
    } else if (event.key === 'Enter' && editing) {
      event.preventDefault();
      const catalogue = Array.from(list.children).filter(
        (row) => /** @type {HTMLElement} */ (row).dataset.key !== manual,
      );
      const option = active || (catalogue.length === 1 && catalogue[0]);
      if (option) {
        const key = /** @type {HTMLElement} */ (option).dataset.key;
        commit(key, key === manual ? query.trim() : '');
      } else show();
    } else if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && editing && query.trim()) {
      event.preventDefault();
      show();
      if (!list.childElementCount) return;
      const down = event.key === 'ArrowDown';
      active = active
        ? (down ? active.nextElementSibling : active.previousElementSibling) || active
        : down
          ? list.firstElementChild
          : list.lastElementChild;
      for (const option of list.children) option.setAttribute('aria-selected', String(option === active));
      search.setAttribute('aria-activedescendant', active.id);
      active.scrollIntoView({ block: 'nearest' });
    }
  };
  by('catch-more').onclick = () => {
    if (!alive()) return;
    limit += pageSize;
    populate();
    show();
  };
  panel.ontoggle = () => {
    if (!disposed && panel.open && panel.isConnected) showSelection();
  };
  commit(confirmedKey, confirmedName);
  return {
    /** Release document listeners and any native Back dismissal owned by this form. */
    dispose() {
      disposed = true;
      close();
      document.removeEventListener('pointerdown', outside);
    },
    /** Refresh water rules and its country default; routine edition refreshes retain the user's filter. */
    setWater(water, edition = null) {
      site = water;
      rulePack = edition?.pack ?? pack;
      ruleDirectory = edition?.rules ? { rules: edition.rules } : directory;
      const waterCountry = site?.country ?? trip.country;
      const nextDefault = directory?.countries.includes(waterCountry) ? waterCountry : '';
      if (directory && nextDefault !== scopeDefault) {
        scopeDefault = nextDefault;
        by('catch-country-scope').value = scopeDefault;
        filterSelection();
      }
      showSelection();
    },
    /** Project the selection back to the journal's legacy, scientific or manual species representation. */
    record() {
      const id = select.value;
      if (!id) return { speciesId: null, speciesName: '' };
      if (unchanged()) return { speciesId: original.speciesId, speciesName: original.speciesName };
      if (id === manual) return { speciesId: null, speciesName: confirmedName };
      const pilotId = pilotIds.get(id);
      return {
        speciesId: pilotId || id,
        speciesName: pilotId ? loc(pack.species[pilotId]) : directory?.names.get(id)?.label || '',
      };
    },
  };
}
