import { today } from './domain.js';
import { displayDay, esc, link, t } from './ui.js';
import { replaceMarkup } from './markup.js';

export const fishingMethods = ['spinning', 'fly', 'float', 'bottom', 'trolling', 'net'];
const keys = [...fishingMethods, 'boat', 'ice', 'bait_delivery'];
const qualifications = ['note', 'gear', 'bait'];
const textFields = [...qualifications, 'description'];

/** Use only exact downloaded days; an absent decision never means permission or prohibition. */
export function methodRulesForDay(water, day = today(water.zone || 'Europe/Prague')) {
  const table = water.methodRules?.[day];
  if (!table || typeof table !== 'object' || Array.isArray(table)) return {};
  return Object.fromEntries(
    keys.flatMap((key) => {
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

/** Boat and technique selections are conjunctive; qualified permissions require an explicit opt-in.
 * @param {object} water
 * @param {{method?: string, boatOnly?: boolean, methodDay?: string, includeConditional?: boolean}} filters
 */
export function matchesFishingMethods(water, { method, boatOnly, methodDay, includeConditional }) {
  const selected = [method, boatOnly && 'boat'].filter(Boolean);
  if (!selected.length) return true;
  const rules = methodRulesForDay(water, methodDay);
  return selected.every(
    (key) => rules[key]?.status === 'allowed' || (includeConditional && rules[key]?.status === 'conditional'),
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
export function attachFishingMethods(host, water, view) {
  if (!water.methodRules) return;
  watchFishingDay(view, () => {
    const day = view.route?.methodDay || today(water.zone || 'Europe/Prague');
    const rules = methodRulesForDay(water, day);
    host.hidden = !Object.keys(rules).length;
    replaceMarkup(
      host,
      host.hidden
        ? ''
        : `<h2>${esc(t('methods.title'))} · ${esc(displayDay(day))}</h2>` +
            Object.entries(rules)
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
