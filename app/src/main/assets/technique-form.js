import { replaceMarkup } from './markup.js';
import { countryOptions, fishOption, matchingSpecies, preferredCountry } from './fish-catalogue.js';
import { waterPicker, bindWaterPicker } from './water-picker.js';
import {
  by,
  screen,
  esc,
  back,
  bindBack,
  t,
  displayDay,
  field,
  textInput,
  selectField,
  trackEdits,
  toast,
} from './ui.js';
import { today } from './domain.js';

/** Map stored access codes to the displayed fishing access options. */
export const techniqueAccess = () => ({
  shore: t('market.from_shore'),
  boat: t('market.from_a_boat'),
  both: t('market.shore_or_boat'),
});

/** Render the common technique fields and return the validated draft to the owning screen. */
export function techniqueForm({ view, nav, waterDirectory }, old, directory, options) {
  const route = view.route;
  const initialWater = old?.water ?? route.water;
  const deviceZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  /** Use the selected water's timezone when validating an offer's local availability dates. */
  const zoneOf = (water) => water?.zone || deviceZone;
  const currentDay = today(zoneOf(waterDirectory.byKey.get(initialWater)));
  replaceMarkup(
    screen,
    back(t('common.back')) +
      '<h1>' +
      esc(options.title) +
      '</h1>' +
      '<form id="market-form" class="entry-form"><fieldset class="surface"><legend>' +
      t('market.public_preview') +
      '</legend>' +
      textInput('offer-title', t('market.technique_title'), old?.title, 'required maxlength="80"') +
      selectField(
        'offer-country',
        t('market.fish_catalogue_country'),
        countryOptions(directory),
        preferredCountry(directory),
      ) +
      textInput('species-filter', t('market.search_the_fish_catalogue'), '', 'type="search"') +
      field('offer-species', t('market.target_fish'), '<select id="offer-species" required></select>') +
      textInput(
        'offer-day',
        t('market.date_fished'),
        old?.day ?? route.day ?? currentDay,
        'required type="date" min="1900-01-01" max="' + currentDay + '"',
      ) +
      waterPicker('offer-water', t('market.water_shown_in_preview'), t('market.omit')) +
      selectField(
        'offer-access',
        t('market.where_to_fish'),
        Object.entries(techniqueAccess()),
        old?.access ?? 'shore',
      ) +
      (options.extraFields || '') +
      '</fieldset><fieldset class="surface"><legend>' +
      options.techniqueLabel +
      '</legend>' +
      field(
        'offer-technique',
        t('market.written_technique'),
        '<textarea required minlength="10" maxlength="2000" rows="5" id="offer-technique">' +
          esc(old?.technique) +
          '</textarea>',
      ) +
      '</fieldset><button id="market-preview" class="primary">' +
      options.previewLabel +
      '</button></form>',
  );
  bindBack(nav);
  const selectedWater = bindWaterPicker('offer-water', view, waterDirectory, initialWater);
  const dayInput = by('offer-day');
  let automaticDay = !old?.day && !route.day;
  dayInput.addEventListener('input', () => {
    automaticDay = false;
  });
  /** Validate the offer date in the selected fishing location's time zone. */
  function updateDay() {
    dayInput.max = today(zoneOf(selectedWater()));
    if (automaticDay) dayInput.value = dayInput.max;
  }
  by('offer-water').addEventListener('change', updateDay);
  by('offer-water-search').addEventListener('input', updateDay);
  dayInput.addEventListener('focus', updateDay);
  by('market-preview').addEventListener('click', updateDay);
  const picker = by('offer-species');
  const country = by('offer-country');
  const search = by('species-filter');
  /** Rebuild the available offer species for the editor's current search and country. */
  function choices(selected) {
    const items = matchingSpecies(directory, country.value, search.value);
    picker.replaceChildren(new Option(t('market.choose_a_catalogue_species'), ''));
    // An author can keep a historical species while editing other offer details.
    if (
      selected &&
      selected === old?.species &&
      !search.value.trim() &&
      !items.some((fish) => fish.latin === selected)
    ) {
      const fish = directory.names.get(selected);
      picker.add(
        new Option(t('market.saved_species') + ' · ' + (fish ? fishOption(fish) : selected), selected),
      );
    }
    for (const fish of items) picker.add(new Option(fishOption(fish), fish.latin));
    picker.value = selected;
    if (picker.selectedIndex < 0) picker.selectedIndex = 0;
  }
  choices(old?.species || '');
  search.oninput = () => choices(picker.value);
  country.onchange = () => {
    localStorage.setItem('fish.country', country.value);
    window.dispatchEvent(new Event('journal-edited'));
    choices(picker.value);
  };
  const form = by('market-form');
  trackEdits(form, view);
  form.onsubmit = (event) => {
    event.preventDefault();
    /** Read the current value from the matching offer editor control. */
    const val = (id) =>
      /** @type {HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement} */ (
        by('offer-' + id)
      ).value.trim();
    const draft = {
      title: val('title'),
      species: val('species'),
      day: val('day'),
      timeZone: zoneOf(selectedWater()),
      access: val('access'),
      water: val('water') || null,
      ...options.extraValues?.(val),
      technique: val('technique'),
    };
    if (!draft.title || !draft.species || draft.technique.length < 10) return toast(options.invalid);
    options.review(
      draft,
      [
        draft.title,
        draft.species,
        displayDay(draft.day),
        techniqueAccess()[draft.access],
        selectedWater()?.name || draft.water,
      ].filter(Boolean),
      form,
    );
  };
}
