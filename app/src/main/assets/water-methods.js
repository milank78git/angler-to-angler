import { today } from './domain.js';
import { seasonalDay } from './fish-catalogue.js';
import { sharedWaterClosure } from './fish-rules.js';
import { displayDay, esc, link, t } from './ui.js';
import { replaceMarkup } from './markup.js';

export const fishingMethods = ['spinning', 'fly', 'float', 'bottom', 'trolling', 'net'];
const keys = [...fishingMethods, 'boat', 'ice', 'bait_delivery'];
const qualifications = ['note', 'gear', 'bait'];
const textFields = [...qualifications, 'description'];

/** Use only exact downloaded days; an absent decision never means permission or prohibition. */
export function methodRulesForDay(water, day = today(water.zone || 'Europe/Prague'), selected = keys) {
  const table = water.methodRules?.[day];
  if (!table || typeof table !== 'object' || Array.isArray(table)) return {};
  return Object.fromEntries(
    selected.flatMap((key) => {
      if (!keys.includes(key)) return [];
      const rule = table[key];
      if (
        !rule ||
        typeof rule !== 'object' ||
        Array.isArray(rule) ||
        !['allowed', 'conditional', 'prohibited'].includes(rule.status) ||
        textFields.some(
          (field) =>
            field in rule &&
            (typeof rule[field] !== 'string' ||
              !rule[field].trim() ||
              rule[field].length > 6000 ||
              [...rule[field]].some((character) => character.charCodeAt(0) < 32)),
        ) ||
        ('rods' in rule && (!Number.isInteger(rule.rods) || rule.rods < 0 || rule.rods > 10))
      )
        return [];
      const qualified = qualifications.some((field) => rule[field]);
      if (rule.status === 'conditional' && !qualified) return [];
      // Older method editions may label equipment/bait qualifications as unconditional.
      return [[key, qualified && rule.status === 'allowed' ? { ...rule, status: 'conditional' } : rule]];
    }),
  );
}

/** Count a qualified water once, only after every requested permission has been verified.
 * @param {object} water
 * @param {{method?: string, boatOnly?: boolean, methodDay?: string, includeConditional?: boolean}} filters
 * @param {Set<object>} [conditionalMatches] Includes matches hidden by the strict filter.
 */
export function matchesFishingMethods(
  water,
  { method, boatOnly, methodDay, includeConditional },
  conditionalMatches,
) {
  const selected = [method, boatOnly && 'boat'].filter(Boolean);
  if (!selected.length) return true;
  const rules = methodRulesForDay(water, methodDay, selected);
  if (!selected.every((key) => ['allowed', 'conditional'].includes(rules[key]?.status))) return false;
  if (selected.every((key) => rules[key].status === 'allowed')) return true;
  conditionalMatches?.add(water);
  return includeConditional === true;
}

// Techniques listed for Czech trout waters in § 17 of Decree 197/2004.
// https://mze.gov.cz/public/portal/mze/legislativa/vap57781-8191
// This only scopes closed-season browsing. It cannot grant local or dated permission.
const troutTechniques = new Set(['fly', 'spinning', 'float', 'bottom']);

/** Separate waters displayed for planning from verified permission matches on the selected day. */
export function filterWatersByMethod(candidates, filters, rules) {
  const conditional = new Set();
  const { method, methodDay, boatOnly } = filters;
  const active = !!(method || boatOnly);
  const matches = active
    ? candidates.filter((water) => matchesFishingMethods(water, filters, conditional))
    : candidates;
  if (active && (matches.length || conditional.size)) return { matches, conditional };
  const closure = sharedWaterClosure(rules, candidates, methodDay);
  if (closure && candidates[0].trout && !boatOnly && troutTechniques.has(method)) {
    // Closed waters normally have no RIS table. Never reinstate a local prohibition or an invalid row.
    const closed = candidates.filter((water) => !Object.hasOwn(water.methodRules ?? {}, methodDay));
    return { matches: closed, conditional, closure };
  }
  return { matches, conditional, closure };
}

/** Show the same reviewed closure and authority in the atlas and the offline water detail. */
export function closureHtml({ period, source }) {
  return (
    esc(t('methods.closed_all')) +
    '<br><strong>' +
    esc(period.map(seasonalDay).join(' – ')) +
    '</strong> ' +
    link(source.url, source.title)
  );
}

/** Refresh dated decisions at an hourly boundary and after Android resumes; detach with the view. */
export function watchFishingDay(view, render) {
  let timer;
  /** Re-evaluate the exact calendar day without making a network request. */
  function refresh() {
    window.clearTimeout(timer);
    if (!view.active()) return;
    render();
    timer = window.setTimeout(refresh, 3600000 - (Date.now() % 3600000));
  }
  /** A background WebView may skip its midnight timer. */
  function resume() {
    if (!document.hidden) refresh();
  }
  document.addEventListener('visibilitychange', resume);
  const dispose = view.dispose;
  view.dispose = () => {
    window.clearTimeout(timer);
    document.removeEventListener('visibilitychange', resume);
    dispose();
  };
  refresh();
}

/** Present published decisions and their full local, bait and gear qualifications offline. */
export function attachFishingMethods(host, water, view, nationalRules = null) {
  if (!water.methodRules && !(nationalRules && water.country === 'CZ' && typeof water.trout === 'boolean'))
    return;
  watchFishingDay(view, () => {
    const day = view.route?.methodDay || today(water.zone || 'Europe/Prague');
    const rules = methodRulesForDay(water, day);
    const entries = Object.entries(rules);
    const closure = !entries.length && sharedWaterClosure(nationalRules, [water], day);
    host.hidden = !entries.length && !closure;
    if (closure) {
      replaceMarkup(
        host,
        `<h2>${esc(t('methods.title'))} · ${esc(displayDay(day))}</h2><p class="field-warning">${closureHtml(closure)}</p>`,
      );
      return;
    }
    replaceMarkup(
      host,
      host.hidden
        ? ''
        : `<h2>${esc(t('methods.title'))} · ${esc(displayDay(day))}</h2>` +
            entries
              .map(
                ([key, rule]) =>
                  `<details><summary>${esc(t('methods.' + key))} · ${esc(t('methods.' + rule.status))}</summary>` +
                  (rule.description ? `<p>${esc(rule.description)}</p>` : '') +
                  ['note', 'rods', 'gear', 'bait']
                    .filter((field) => rule[field] !== undefined)
                    .map((field) => `<p>${esc(t('methods.' + field))}: ${esc(rule[field])}</p>`)
                    .join('') +
                  '</details>',
              )
              .join('') +
            `<p class="meta">${esc(t('methods.source_note'))}</p>` +
            (water.source ? link(water.source, t('methods.source')) : ''),
    );
  });
}
