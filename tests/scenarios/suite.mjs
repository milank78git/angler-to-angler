import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';

const assets = new URL('../../app/src/main/assets/', import.meta.url);
const json = (name) => JSON.parse(readFileSync(new URL(name, assets), 'utf8'));
const [locale, familyFilter, caseFilter] = process.argv.slice(2);
assert.ok(json('ui-locales.json').includes(locale), `Unknown packaged language: ${locale}`);
const dom = new JSDOM(readFileSync(new URL('index.html', assets), 'utf8'), { url: 'https://journal.test/' });
const { window } = dom;
Object.assign(globalThis, {
  window,
  document: window.document,
  Option: window.Option,
  Event: window.Event,
  Element: window.Element,
  Image: window.Image,
  FormData: window.FormData,
  localStorage: window.localStorage,
  ResizeObserver: class { observe() {} disconnect() {} },
  cancelAnimationFrame: () => {},
  Device: { localeTag: () => locale },
  indexedDB: new IDBFactory(),
  IDBKeyRange,
  fetch: async (file) => {
    try {
      const data = json(file);
      return { ok: true, json: async () => data };
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      return { ok: false };
    }
  },
});
window.Device = globalThis.Device;
// jsdom implements the DOM and form controls; only native dialog opening and closing need adapters.
window.HTMLDialogElement.prototype.showModal = function () {
  this.open = true;
};
window.HTMLDialogElement.prototype.close = function (value) {
  this.open = false;
  this.returnValue = value;
};
// The production loader reads its language on first import. A fresh process also isolates DOM and IDB state.
const i18n = await import('../../app/src/main/assets/i18n.js');
await i18n.loadDictionary();
assert.equal(i18n.contentLanguage, locale);
const dictionary = { ...json('strings-en.json'), ...json(`strings-${locale}.json`) };
// Consent and legal acknowledgements come from the most specific reviewed legal language, never a draft.
const { legal } = json('translation-status.json');
const legalLanguage =
  locale
    .split('-')
    .map((_, i, parts) => parts.slice(0, i + 1).join('-'))
    .filter((code) => legal.languages.includes(code))
    .pop() ?? 'en';
const legalDictionary = {
  ...json('strings-en.json'),
  ...(legalLanguage === 'en' ? {} : json(`strings-${legalLanguage}.json`)),
};
for (const key of legal.messages) dictionary[key] = legalDictionary[key];
function words(key) {
  assert.equal(typeof dictionary[key], 'string', `Missing reference message: ${key}`);
  return dictionary[key];
}
// WebView timers belong to the page. Closing the jsdom fixture must also retire native Node timers.
const timers = new Set();
const repeat = globalThis.setInterval;
const intervals = new Set();
globalThis.setInterval = (...args) => {
  const id = repeat(...args);
  intervals.add(id);
  return id;
};
const schedule = globalThis.setTimeout;
const cancel = globalThis.clearTimeout;
globalThis.setTimeout = (fn, delay, ...args) => {
  const handle = schedule(() => {
    timers.delete(handle);
    fn(...args);
  }, delay);
  timers.add(handle);
  return handle;
};
globalThis.clearTimeout = (handle) => {
  timers.delete(handle);
  cancel(handle);
};
const families = [
  'native-guide',
  'navigation',
  'bridge',
  'public-cards',
  'public-reader-lifecycle',
  'catch-entry',
  'field-guide',
  'field-rules',
  'online-screens',
  'journal-restore',
  'community-ratings',
  'community-writes',
  'atlas-actions',
  'member-actions',
  'photo-transfer',
  'private-messages',
  'share-preview',
  'app-journeys',
];
const counts = {},
  seen = new Set(),
  digest = createHash('sha256');
try {
  for (const family of families.filter((name) => !familyFilter || name === familyFilter)) {
    counts[family] = 0;
    const { run } = await import(`./${family}.mjs`);
    // Count only completed assertions. A case ID excludes the language and must identify a unique contract input.
    await run({
      locale,
      json,
      words,
      async check(id, verify) {
        if (caseFilter && id !== caseFilter) return;
        const key = `${family}/${id}`;
        assert.ok(!seen.has(key), `Duplicate scenario ${key}`);
        try {
          await verify();
        } catch (cause) {
          throw new Error(
            `Reproduce: node tests/scenarios/suite.mjs ${locale} ${family} ${JSON.stringify(id)}`,
            { cause },
          );
        }
        seen.add(key);
        digest.update(key + '\n');
        counts[family]++;
      },
    });
    assert.ok(counts[family], `No scenarios selected in ${family}`);
  }
  assert.ok(seen.size, 'No matching suite');
  console.log(JSON.stringify({ locale, counts, total: seen.size, digest: digest.digest('hex') }));
} finally {
  for (const id of intervals) clearInterval(id);
  globalThis.setInterval = repeat;
  for (const handle of timers) cancel(handle);
  globalThis.setTimeout = schedule;
  globalThis.clearTimeout = cancel;
  window.close();
}
