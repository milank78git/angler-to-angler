import { replaceMarkup } from './markup.js';
import { attachHints } from './guide.js';
import { nationalRulesHtml } from './water-fish-rules.js';
import { fishDirectory, fishOption, matchingSpecies } from './fish-catalogue.js';
import { bindWaterPicker, waterOption, waterPicker } from './water-picker.js';
import { localRuleWater } from './water-directory.js';
import { languageTag } from './i18n.js';
import * as Domain from './domain.js';
import {
  by,
  screen,
  t,
  loc,
  esc,
  selectField,
  button,
  icon,
  back,
  bindBack,
  bind,
  link,
  displayDay,
} from './ui.js';
/** Return the authority period for this water, species and fishing date, when monitored. */
function datedRule(water, species, day) {
  if (!Domain.validDay(day) || !water?.risSince || day < water.risSince || !water.datedRules?.[species])
    return undefined;
  return water.datedRules[species].find((rule) => rule.from <= day && day <= rule.until) || null;
}

/** Resolve dated local observations and the reviewed fallback for both the detail and catch form. */
export function localSeasonRule(pack, w, section, speciesId, day, daily = null) {
  const official = section === 'main' ? daily || datedRule(w, speciesId, day) : undefined;
  let status = Domain.season(pack, speciesId, section, day);
  if (official !== undefined) status = official ? (official.closed ? 'closed' : 'outside') : 'unknown';
  const verified = status === 'closed' || status === 'outside';
  return {
    status,
    official,
    minCm: verified ? (official ? official.minCm : w.size[speciesId]) : undefined,
    maxCm: verified ? official?.maxCm : undefined,
  };
}

/** Show a size and date window only for a verified result on the selected section. */
export function localSeasonHtml(pack, w, section, speciesId, day, daily = null) {
  const { status, official, minCm, maxCm } = localSeasonRule(pack, w, section, speciesId, day, daily);
  const labels = {
    closed: t('seasons.closed_season'),
    outside: t('seasons.outside_the_listed_closed_season'),
    unknown: t('seasons.no_verified_rule_for_this_selection'),
    prohibited: t('seasons.fishing_is_prohibited_in_this_section'),
  };
  const glyph = {
    closed: 'calendar-off',
    prohibited: 'ban',
    unknown: 'circle-help',
    outside: 'calendar-days',
  }[status];
  const heading = `<strong>${icon(glyph)}${labels[status]}</strong>`;
  // An old selection may refer to a species that disappeared from the new atlas edition.
  if (status === 'unknown' || status === 'prohibited')
    return `<div class="panel result ${status}">${heading}</div>`;
  const windowLabel = official
    ? daily
      ? displayDay(day)
      : [official.from, official.until].map(displayDay).join(' – ')
    : pack.species[speciesId].window
        .map((d) =>
          new Intl.DateTimeFormat(languageTag, {
            day: 'numeric',
            month: 'short',
            timeZone: 'UTC',
          }).format(new Date('2000-' + d + 'T12:00Z')),
        )
        .join(' – ');
  const minimum = minCm ? ' · ' + t('seasons.minimum_size') + ' ' + minCm + ' cm' : '';
  const maximum = maxCm ? ' · ' + t('fish_catalogue.maximum_retained_size') + ' ' + maxCm + ' cm' : '';
  return `<div class="panel result ${status}">${heading}<p>${windowLabel}${minimum}${maximum}</p></div>`;
}

/** Refresh reminders using the stable species keys understood by the Android scheduler. */
function showReminder(pack, w, speciesId) {
  const key = pack.id + '/' + w.id + '/' + speciesId;
  if (!window.Device) return;
  const watching = Device.watching(key),
    today = Domain.today(pack.zone);
  const current = datedRule(w, speciesId, today);
  if (!watching && (current === null || (!current && (today > pack.until || today < pack.from)))) return;
  replaceMarkup(
    by('watch'),
    button(
      'watch-toggle',
      watching ? t('seasons.stop_reminders') : t('seasons.remind_me_of_season_changes'),
    ) +
      '<p class="meta">' +
      t('seasons.for_the_main_river_includes_a_reminder') +
      '</p>',
  );
  bind('watch-toggle', () => Device.reminder(key, !watching));
}
/** Resolve the current water and display the applicable seasonal rules and reminders.
 * @param {import('../../../../types/screens.js').ScreenContext} context
 */
export async function rulesScreen({ view, pack, nav, waterDirectory, hints }) {
  const { route } = view;
  const contextual = route.page === 'waterRules';
  const site = waterDirectory.byId.get(route.id);
  const fixed = contextual && !route.country && site;
  const picker = fixed
    ? selectField('rule-water', t('common.water'), [[site.key, waterOption(site)]], site.key)
    : waterPicker('rule-water', t('common.water'), t('seasons.choose_water'));
  replaceMarkup(
    screen,
    (contextual ? back(route.country ? t('common.back') : site?.name || t('atlas.title')) : '') +
      `<div class="page-intro"><div class="title-mark">${icon('calendar-days')}</div><h1>${t('common.seasons_sizes')}</h1></div>
    <div class="columns"><section class="surface">${picker}<div id="rule-fields"></div></section>
    <div><div id="status" aria-live="polite"></div><div id="watch"></div></div></div><div id="rule-sources"></div>`,
  );
  if (contextual) bindBack(nav);
  let current;
  view.dispose = () => current?.dispose();
  /** Replace the lookup controls when the selected water or catalogue edition changes. */
  async function showWater(water) {
    if (current && route.id === (water?.id ?? null)) return;
    current?.dispose();
    if (route.id !== water?.id) {
      delete route.lookupClass;
      route.section = 'main';
    }
    route.id = water?.id ?? null;
    for (const id of ['rule-fields', 'status', 'watch', 'rule-sources']) by(id).replaceChildren();
    by('rule-sources').hidden = true;
    // A slow species catalog response must never repopulate the rules for an earlier search.
    const result = { route, active: () => view.active() && current === result, dispose: () => {} };
    current = result;
    if (!water) return;
    try {
      await showWaterRules(result, pack, nav, waterDirectory, water);
      if (result.active()) attachHints(by('rule-fields'), route.page, hints);
    } catch (error) {
      if (!result.active()) return;
      console.error('Could not load water rules', error);
      replaceMarkup(
        by('status'),
        '<p role="alert">' +
          esc(t('journal.could_not_open_this_screen')) +
          '</p>' +
          button('retry-rules', t('common.retry')),
      );
      bind('retry-rules', () => nav.show());
    }
  }
  if (fixed) {
    by('rule-water').disabled = true;
    await showWater(site);
  } else {
    by('rule-water-search').value = route.waterQuery || '';
    const selection = bindWaterPicker(
      'rule-water',
      view,
      waterDirectory,
      site?.key,
      route.country,
      (water, query) => {
        route.waterQuery = query;
        showWater(water);
      },
    );
    by('rule-water').onchange = () => {
      showWater(selection());
    };
    await showWater(selection());
  }
}

/** Render details for the current lookup while leaving the search input and its caret in place. */
async function showWaterRules(view, pack, nav, waterDirectory, site) {
  const { route } = view;
  const w = localRuleWater(pack, site);
  if (site.country !== 'CZ') {
    const authority = waterDirectory.countries[site.country]?.authority;
    replaceMarkup(
      by('status'),
      `<div class="panel result unknown"><strong>${icon('circle-help')}${t('seasons.no_verified_rule_for_this_selection')}
        </strong><div class="rulesrc">${link(site.source, t('waters.official_fishery_record'))}
        ${authority ? link(authority, t('waters.national_fishing_information')) : ''}</div></div>`,
    );
    if (waterDirectory.countries[site.country] && !route.latin) {
      replaceMarkup(by('rule-fields'), button('water-fish-rules', t('fish_rules.for_water'), 'secondary'));
      bind('water-fish-rules', () =>
        nav.open('fishCatalogue', {
          country: site.country,
          siteId: site.id,
          waterClass: typeof site.trout === 'boolean' ? (site.trout ? 'cztrout' : 'nontrout') : undefined,
        }),
      );
    }
    return;
  }
  const data = await fishDirectory();
  if (!view.active()) return;
  const localIds = new Map(Object.entries(pack.species).map(([id, fish]) => [fish.latin, id]));
  const requested = route.lookupLatin ?? route.latin ?? pack.species[route.species]?.latin ?? '';
  const published = new Set(Object.values(site.speciesRules || {}).flatMap((table) => Object.keys(table)));
  if (w) for (const latin of localIds.keys()) published.add(latin);
  if (requested) published.add(requested);
  const species = matchingSpecies(data, site.country, '', published);
  const publishedClass = typeof site.trout === 'boolean' ? (site.trout ? 'cztrout' : 'nontrout') : '';
  const classes = [
    ['nontrout', t('waters.non_trout_water')],
    ['cztrout', t('waters.trout_water')],
  ];
  replaceMarkup(
    by('rule-fields'),
    (w
      ? selectField(
          'section',
          t('seasons.section'),
          [
            ['main', t('seasons.main_river')],
            ['restricted', loc(w.restriction)],
            ['other', t('seasons.other_section_tributary')],
          ],
          route.section || 'main',
        )
      : '') +
      (publishedClass
        ? '<p>' +
          esc(t('fish_rules.water_class')) +
          ' · ' +
          esc(t(site.trout ? 'waters.trout_water' : 'waters.non_trout_water')) +
          '</p>'
        : selectField(
            'lookup-class',
            t('fish_rules.water_class'),
            [['', t('dated_rules.choose_class')], ...classes],
            route.lookupClass || '',
          )) +
      selectField(
        'lookup-species',
        t('common.fish_species'),
        [['', t('dated_rules.choose_species')], ...species.map((fish) => [fish.latin, fishOption(fish)])],
        requested,
      ) +
      '<label for="rule-date">' +
      esc(t('seasons.fishing_date')) +
      '</label><input id="rule-date" type="date" value="' +
      esc(route.day ?? Domain.today(site.zone)) +
      '">' +
      button('water-fish-rules', t('fish_catalogue.title'), 'secondary'),
  );
  /** Prefer an exact-day water rule and keep unverified dates and section restrictions explicit. */
  function refresh() {
    const latin = by('lookup-species').value;
    const day = by('rule-date').value;
    const section = w ? by('section').value : 'main';
    const type = publishedClass || by('lookup-class').value;
    Object.assign(route, { lookupLatin: latin, day, section, lookupClass: type });
    by('watch').replaceChildren();
    by('rule-sources').hidden = true;
    if (!latin && w) {
      by('status').replaceChildren();
      return;
    }
    const speciesId = localIds.get(latin);
    const daily = section === 'main' && site.speciesRules?.[day]?.[latin];
    if (daily || (w && latin && (speciesId || section !== 'main'))) {
      const local = localSeasonHtml(pack, w, section, speciesId, day, daily);
      const period = daily || (section === 'main' ? datedRule(w, speciesId, day) : undefined);
      const coverage = daily
        ? displayDay(day)
        : period
          ? [period.from, period.until].map(displayDay).join(' – ')
          : period === null
            ? t('seasons.no_verified_rule_for_this_selection')
            : t('seasons.checked') +
              ' ' +
              displayDay(pack.revision) +
              ' · ' +
              t('seasons.valid_through') +
              ' ' +
              displayDay(pack.until);
      replaceMarkup(
        by('rule-sources'),
        `<details class="fold"><summary>${icon('info')}${t('seasons.coverage_and_sources')}</summary>
          <div class="fold-body"><p>${t('seasons.the_selected_rule_covers_this_species_and')}</p>
          <p class="sub">${esc(coverage)}</p><div class="rulesrc">${link(site.source, t('seasons.fishery_authority'))}
          ${w && !daily ? link(pack.law, t('seasons.national_closed_seasons')) : ''}</div></div></details>`,
      );
      by('rule-sources').hidden = false;
      if (section === 'main' && w && speciesId) showReminder(pack, w, speciesId);
      replaceMarkup(
        by('status'),
        local +
          (section === 'main' && !period && (period === null || day < pack.from || day > pack.until)
            ? nationalRulesHtml(data, site, type, latin, day, true)
            : ''),
      );
    } else {
      replaceMarkup(by('status'), nationalRulesHtml(data, site, type, latin, day, true));
    }
  }
  for (const id of [
    'lookup-species',
    'rule-date',
    ...(w ? ['section'] : []),
    ...(publishedClass ? [] : ['lookup-class']),
  ])
    by(id).onchange = refresh;
  bind('water-fish-rules', () => {
    const { lookupLatin: latin, lookupClass: waterClass, day } = route;
    nav.open(latin ? 'fishDetail' : 'fishCatalogue', {
      country: site.country,
      siteId: site.id,
      waterClass,
      latin,
      day,
    });
  });
  if (w) {
    window.addEventListener('reminderchange', refresh);
    view.dispose = () => window.removeEventListener('reminderchange', refresh);
  }
  refresh();
}
