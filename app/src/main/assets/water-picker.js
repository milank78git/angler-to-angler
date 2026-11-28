import { by, button, esc, field, icon, t } from './ui.js';
import { fold } from './domain.js';
import { matchesWater } from './water-directory.js';

let openPicker;

/** Dismiss the current suggestion list before Android Back leaves its screen. */
export function dismissWaterPicker() {
  if (!openPicker) return false;
  const picker = openPicker;
  if (!picker.host.isConnected) {
    openPicker = undefined;
    return false;
  }
  picker.close(true);
  return true;
}

/** Render one searchable field; the hidden select preserves the existing form value contract. */
export function waterPicker(id, label, emptyLabel) {
  return (
    '<div id="' +
    id +
    '-lookup" class="water-lookup">' +
    field(
      id + '-search',
      label,
      '<div class="water-input">' +
        icon('search') +
        '<input id="' +
        id +
        '-search" ' +
        'type="search" role="combobox" autocomplete="off" aria-autocomplete="list" ' +
        'aria-expanded="false" aria-controls="' +
        id +
        '-suggestions" enterkeyhint="search" ' +
        'placeholder="' +
        esc(t('market.find_a_water_by_name_or_number')) +
        '"></div>',
    ) +
    '<select id="' +
    id +
    '" hidden aria-hidden="true" tabindex="-1">' +
    (emptyLabel ? '<option value="">' + esc(emptyLabel) + '</option>' : '') +
    '</select>' +
    '<div id="' +
    id +
    '-popup" class="water-options" hidden>' +
    '<div id="' +
    id +
    '-suggestions" class="water-suggestions" role="listbox" aria-label="' +
    esc(label) +
    '"></div>' +
    '<p id="' +
    id +
    '-empty" role="status" hidden>' +
    esc(t('waters.no_matching_water')) +
    '</p>' +
    button(id + '-more', t('waters.show_more_waters'), 'secondary') +
    '</div></div>'
  );
}

/** Disambiguate similar water names using the available number, country and source code. */
export function waterOption(water) {
  return [water.name, water.number, water.country, water.code !== water.number ? water.code : '']
    .filter(Boolean)
    .join(' · ');
}

/** Keep typed queries separate from committed identities in forms and live rule lookups. */
export function bindWaterPicker(id, view, directory, selectedKey, country, onSearch) {
  const host = by(id + '-lookup');
  const search = /** @type {HTMLInputElement} */ (by(id + '-search'));
  const select = /** @type {HTMLSelectElement} */ (by(id));
  const popup = by(id + '-popup');
  const list = by(id + '-suggestions');
  const more = by(id + '-more');
  const empty = select.options[0]?.text;
  const pageSize = 60;
  let confirmedKey = selectedKey || '';
  let retained = directory.byKey.get(confirmedKey);
  let query = search.value;
  let editing = !!query;
  let limit = pageSize;
  let opened = false;
  let active;

  /** Retain a selected historical record when a refreshed edition no longer includes it. */
  const record = (key) => directory.byKey.get(key) || (retained?.key === key ? retained : undefined);
  /** Resolve the selected key or unique rules preview, including retained historical records. */
  const selection = () => record(select.value);
  /** Display a resolved water label, preserve an unknown key verbatim, and keep empty selections blank. */
  const label = (key) => (key ? (record(key) ? waterOption(record(key)) : key) : '');

  /** Keep a committed identity available even when it is outside the visible result page. */
  function setValue(key) {
    if (key && !Array.from(select.options).some((option) => option.value === key))
      select.add(new Option(label(key), key));
    select.value = key || '';
  }

  /** Rebuild the bounded suggestions without changing an in-progress query or its caret. */
  function populate() {
    const folded = editing ? fold(query) : '';
    const matches = [];
    for (const water of directory.waters) {
      if ((country && water.country !== country) || !matchesWater(water, folded)) continue;
      matches.push(water);
      if (matches.length > limit) break;
    }
    const visible = matches.slice(0, limit);
    const key = editing ? (onSearch && folded && matches.length === 1 ? matches[0].key : '') : confirmedKey;
    select.replaceChildren(
      ...(empty ? [new Option(empty, '')] : []),
      ...visible.map((water) => new Option(waterOption(water), water.key)),
    );
    setValue(key);
    if (!editing) search.value = label(confirmedKey);
    search.title = editing ? '' : search.value;
    search.setCustomValidity(!onSearch && editing && query.trim() ? t('seasons.choose_water') : '');
    const rows = visible.map((water) => [water.key, waterOption(water)]);
    if (!folded && confirmedKey && !visible.some((water) => water.key === confirmedKey))
      rows.unshift([confirmedKey, label(confirmedKey)]);
    if (!folded && empty) rows.unshift(['', empty]);
    list.replaceChildren(
      ...rows.map(([key, text], index) => {
        const option = document.createElement('div');
        option.id = list.id + '-' + index;
        option.dataset.key = key;
        option.setAttribute('role', 'option');
        option.setAttribute('aria-selected', String(key === select.value));
        option.textContent = text;
        return option;
      }),
    );
    active = undefined;
    search.removeAttribute('aria-activedescendant');
    more.hidden = matches.length <= limit;
    by(id + '-empty').hidden = matches.length > 0;
  }

  /** Close the list; Escape and native Back also cancel an uncommitted query. */
  function close(restore = false) {
    opened = false;
    popup.hidden = true;
    active = undefined;
    search.setAttribute('aria-expanded', 'false');
    search.removeAttribute('aria-activedescendant');
    if (openPicker?.host === host) openPicker = undefined;
    if (restore && editing) commit(confirmedKey);
  }

  /** Show suggestions for the existing query or browse from the current selection. */
  function show() {
    if (!view.active() || search.disabled) return;
    if (openPicker && openPicker.host !== host) openPicker.close();
    if (!opened) list.scrollTop = 0;
    opened = true;
    openPicker = { host, close };
    popup.hidden = false;
    search.setAttribute('aria-expanded', 'true');
  }

  /** Notify existing consumers only after a deliberate selection or clear. */
  function commit(key) {
    setValue(key);
    select.dispatchEvent(new Event('change', { bubbles: true }));
  }

  // External form actions also use this change event, including converting a trip to a private water.
  select.addEventListener('change', () => {
    confirmedKey = select.value;
    retained = record(confirmedKey);
    query = '';
    editing = false;
    limit = pageSize;
    populate();
    close();
    if (onSearch) onSearch(selection(), '');
  });

  search.oninput = () => {
    query = search.value;
    editing = true;
    limit = pageSize;
    if (!query.trim()) {
      commit('');
      if (view.active() && host.isConnected) show();
      return;
    }
    populate();
    show();
    if (onSearch) onSearch(selection(), query);
  };
  search.onfocus = () => {
    show();
    if (!editing && confirmedKey) search.select();
  };
  search.onclick = () => {
    if (!opened) show();
  };
  host.addEventListener('focusout', (event) => {
    if (!host.contains(/** @type {Node} */ (event.relatedTarget))) close();
  });
  /** Close on outside taps, including non-focusable areas, without discarding the query. */
  const outside = (event) => {
    if (!host.contains(event.target)) close();
  };
  document.addEventListener('pointerdown', outside);
  // Preserve input focus on a mouse click; touch scrolling must keep its native gesture handling.
  list.onmousedown = (event) => event.preventDefault();
  list.onclick = (event) => {
    const option = event.target instanceof Element && event.target.closest('[role="option"]');
    if (!option || !list.contains(option) || !view.active() || search.disabled) return;
    search.focus({ preventScroll: true });
    commit(/** @type {HTMLElement} */ (option).dataset.key);
  };
  search.onkeydown = (event) => {
    if (event.isComposing) return;
    if (event.key === 'Escape' && (opened || editing)) {
      event.preventDefault();
      event.stopPropagation();
      close(true);
    } else if (event.key === 'Enter' && opened) {
      event.preventDefault();
      const option = active || (list.childElementCount === 1 && list.firstElementChild);
      if (option) commit(option.dataset.key);
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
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
  more.onclick = () => {
    limit += pageSize;
    populate();
    show();
  };
  view.refreshWaters = (updated) => {
    retained = record(confirmedKey);
    directory = updated;
    populate();
    if (onSearch && editing) onSearch(selection(), query);
  };
  const dispose = view.dispose;
  view.dispose = () => {
    close();
    document.removeEventListener('pointerdown', outside);
    dispose?.();
  };
  populate();
  return selection;
}
