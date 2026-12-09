const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

test('catalogue rules use the fishing day in the list and the detail', async (t) => {
  const assets = path.join(__dirname, '../app/src/main/assets');
  const read = (file) => readFileSync(path.join(assets, file), 'utf8');
  const dom = new JSDOM(read('index.html'), { url: 'https://catalogue.test/' });
  const { window } = dom;
  const latin = 'Gadus morhua';
  const directory = { countries: ['FI'], species: [{ latin, countries: ['FI'], marine: true }] };
  Object.assign(globalThis, {
    window,
    document: window.document,
    localStorage: window.localStorage,
    Device: { localeTag: () => 'en' },
    fetch: async (name) => ({
      ok: true,
      json: async () => (name === 'europe-fish.json' ? directory : JSON.parse(read(name))),
    }),
  });
  const previousZone = process.env.TZ;
  t.after(() => {
    if (previousZone === undefined) delete process.env.TZ;
    else process.env.TZ = previousZone;
    window.close();
  });
  process.env.TZ = 'Europe/Helsinki';
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-31T22:30:00Z') });
  const { loadDictionary, label } = await import('../app/src/main/assets/i18n.js');
  const { fishCatalogue, fishDetail, setFishingRules } =
    await import('../app/src/main/assets/fish-catalogue.js');
  await loadDictionary();
  const site = { id: 'fi-water', country: 'FI', zone: 'Europe/Helsinki' };
  const waterDirectory = { byId: new Map([[site.id, site]]), waters: [site] };
  const rules = JSON.parse(read('europe-rules.json'));
  // Give the list a size hint with the same boundaries as the fixture's year-long closure.
  const entry = {
    country: 'FI',
    species: [latin],
    scope: 'bal26',
    source: 'fixture',
    validFrom: '2026-04-01',
    validUntil: '2026-12-31',
    closed: ['01-01', '12-31'],
    minCm: 42,
  };
  setFishingRules({
    ...rules,
    entries: [entry],
    sources: {
      fixture: {
        title: 'Test source',
        url: 'https://example.test/rule',
        checked: '2026-03-01',
        reviewBy: '2027-03-01',
      },
    },
  });
  const active = label('fish-catalogue.closed.season');
  const expired = label('fish_catalogue.outside_the_period_of_validity_check_the');
  const noSize = label('fish_rules.check_size');
  const by = (id) => document.getElementById(id);
  async function show(route, detail = false) {
    const view = { route: { latin, query: latin, country: 'FI', ...route }, active: () => true };
    const screen = detail ? fishDetail : fishCatalogue;
    await screen({ view, nav: {}, waterDirectory });
    try {
      return (
        detail
          ? by('species-restrictions').querySelector('article p')
          : by('fish-results').querySelector('small')
      ).textContent;
    } finally {
      view.dispose?.();
    }
  }

  await t.test('the catalogue drops expired size hints after local midnight', async () => {
    assert.equal(await show({}), noSize);
  });
  await t.test('the detail drops the closure after local midnight', async () => {
    assert.equal(await show({}, true), expired);
  });
  await t.test('a selected water uses its own midnight when the phone is abroad', async () => {
    process.env.TZ = 'America/New_York';
    try {
      assert.match(await show({}), /42 cm/);
      assert.ok((await show({}, true)).includes(active));
      assert.equal(await show({ siteId: site.id }), noSize);
      assert.equal(await show({ siteId: site.id }, true), expired);
    } finally {
      process.env.TZ = 'Europe/Helsinki';
    }
  });
  await t.test('an explicit fishing date takes precedence on both screens', async () => {
    assert.match(await show({ day: '2026-12-31' }), /42 cm/);
    assert.ok((await show({ day: '2026-12-31' }, true)).includes(active));
    assert.equal(await show({ day: '2027-01-02' }), noSize);
    assert.equal(await show({ day: '2027-01-02' }, true), label('dated_rules.unverified_date'));
  });
  await t.test('size and closure take effect exactly at the local start of the first day', async () => {
    t.mock.timers.setTime(Date.parse('2026-03-31T20:59:59Z'));
    assert.equal(await show({}), noSize);
    assert.equal(await show({}, true), expired);
    t.mock.timers.tick(1000);
    assert.match(await show({}), /42 cm/);
    assert.ok((await show({}, true)).includes(active));
  });
});
