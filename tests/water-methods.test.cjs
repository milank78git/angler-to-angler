const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { execFileSync } = require('node:child_process');
const path = require('node:path');
const { setImmediate: yieldTurn } = require('node:timers/promises');
const { JSDOM } = require('jsdom');
const { IDBFactory, IDBKeyRange } = require('fake-indexeddb');

// The fixtures were captured for this exact day, including equipment and bait restrictions.
function importMethods(fixture) {
  return JSON.parse(execFileSync('python3', ['-c',
    'import sys,json; from datetime import date; sys.path.insert(0,"scripts"); from water_hours import daily_methods; print(json.dumps(daily_methods(json.load(open(sys.argv[1])),date(2026,12,11))))',
    path.join(__dirname, 'fixtures/ris-conditions', fixture)], { cwd: path.join(__dirname, '..'), encoding: 'utf8' }));
}

// Exercise the real atlas controls, directory overlay and offline detail renderer together.
test('method filters share list/map decisions, preserve date and refresh safely offline', async (t) => {
  const assets = path.join(__dirname, '../app/src/main/assets');
  const json = (name) => JSON.parse(readFileSync(path.join(assets, name), 'utf8'));
  const { window } = new JSDOM(readFileSync(path.join(assets, 'index.html'), 'utf8'), {
    url: 'https://atlas.test/', pretendToBeVisual: true,
  });
  const device = { localeTag: () => 'cs', subjectId: () => 'methods-test', networkCountry: () => 'CZ' };
  Object.assign(globalThis, {
    window, document: window.document, Element: window.Element, Event: window.Event,
    CustomEvent: window.CustomEvent, localStorage: window.localStorage, Device: device,
    indexedDB: new IDBFactory(), IDBKeyRange,
    fetch: async (name) => ({ ok: true, json: async () => json(name) }),
    matchMedia: () => ({ matches: false }),
    ResizeObserver: class { observe() {} disconnect() {} },
    requestAnimationFrame: (fn) => { fn(); return 0; }, cancelAnimationFrame() {},
  });
  window.Device = device;
  localStorage.setItem('atlas.topographic', 'off');
  localStorage.setItem('atlas.country.methods-test', 'CZ');
  const { loadDictionary } = await import('../app/src/main/assets/i18n.js');
  await loadDictionary();
  const { listWaters } = await import('../app/src/main/assets/waters.js');
  const { createWaterDirectory, matchesWaterType } = await import('../app/src/main/assets/water-directory.js');
  const { attachFishingMethods, matchesFishingMethods } = await import('../app/src/main/assets/water-methods.js');
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.parse('2026-03-28T22:59:59Z') });
  const pack = { id: 'methods-test', country: 'CZ', zone: 'Europe/Prague', waters: [{ id: 'pilot', name: 'A pilot' }] };
  const waters = ['pilot', 'restricted', 'blocked', 'unknown', 'old'].map((id, i) => ({
    id: 'CZ:' + id, name: id === 'pilot' ? 'A pilot' : id, number: String(i), provider: 'CRS', slug: id,
    points: [[14.4 + i * 0.01, 50.1]],
    ...(id === 'unknown' ? {} : { trout: id === 'restricted' }),
  }));
  const note = '<img src=x onerror=alert(1)> Main channel only';
  const tables = [
    { boat: { status: 'allowed' }, spinning: { status: 'allowed', description: 'One rod; Artificial lure', rods: 1 } },
    { boat: { status: 'conditional', note }, spinning: { status: 'allowed' } },
    { boat: { status: 'prohibited' }, spinning: { status: 'allowed' } },
  ];
  const snapshot = {
    asOf: '2026-03-28', waters,
    methodRules: { asOf: '2026-03-28', tables, byWater: {
      'CZ:pilot': { '2026-03-28': 0, '2026-03-29': 2 },
      'CZ:restricted': { '2026-03-28': 1, '2026-03-29': 1 },
      'CZ:blocked': { '2026-03-28': 2, '2026-03-29': 2 },
      'CZ:old': { '2026-03-27': 0 },
    } },
  };
  const directory = createWaterDirectory(pack, snapshot, {}, { providers: {}, directories: {} }, { CZ: {} }, {});
  assert.equal(directory.byId.get('pilot').methodRules['2026-03-28'].boat.status, 'allowed');
  const legacy = createWaterDirectory(pack, { asOf: snapshot.asOf, waters });
  assert.equal(matchesFishingMethods(legacy.byId.get('pilot'), { boatOnly: true }), false);
  for (const bad of [null, [], { boat: { status: 'conditional' } }, { boat: { status: 'allowed', note } }]) {
    assert.equal(matchesFishingMethods({ methodRules: { '2026-03-28': bad } }, { boatOnly: true }), false);
  }
  const { parkingPoints } = await import('../app/src/main/assets/water-community.js');
  await parkingPoints();
  let requests = 0;
  globalThis.fetch = () => { requests++; throw Error('offline'); };
  let active = true;
  const opened = [];
  const view = { route: { country: 'CZ', filtersOpen: true }, active: () => active, dispose() {} };
  let detail;
  t.after(() => { active = false; detail?.dispose(); view.dispose(); window.close(); });
  await listWaters({ view, pack, nav: { open: (...args) => opened.push(args) }, waterDirectory: directory });
  const by = (id) => document.getElementById(id);
  const ids = () => [...by('waters').querySelectorAll('[data-water]')].map((e) => e.dataset.water).sort();
  const change = (id, value) => {
    const input = by(id);
    input[input.type === 'checkbox' ? 'checked' : 'value'] = value;
    input.dispatchEvent(new window.Event('change'));
  };
  assert.equal(ids().length, 5);
  assert.equal(matchesWaterType({}, 'nontrout'), false);
  assert.equal(matchesWaterType({ trout: 'false' }, 'nontrout'), false);
  change('water-type', 'trout');
  assert.deepEqual(ids(), ['CZ:restricted']);
  change('water-type', 'nontrout');
  assert.deepEqual(ids(), ['CZ:blocked', 'CZ:old', 'pilot']);
  change('water-type', '');
  change('water-boat', true);
  assert.deepEqual(ids(), ['CZ:restricted', 'pilot']);
  change('water-method-conditional', false);
  assert.deepEqual(ids(), ['pilot']);
  change('water-method', 'spinning');
  assert.deepEqual(ids(), ['pilot']);
  change('water-method-conditional', true);
  assert.deepEqual(ids(), ['CZ:restricted', 'pilot']);
  change('water-method', 'fly');
  assert.deepEqual(ids(), []);
  change('water-method', 'spinning');
  by('map-toggle').click();
  for (let i = 0; i < 4; i++) await yieldTurn();
  const markers = () => [...by('map-markers').querySelectorAll('[aria-label]')].map((e) => e.getAttribute('aria-label')).sort();
  assert.deepEqual(markers(), ['A pilot', 'restricted']);
  change('water-type', 'trout');
  for (let i = 0; i < 4; i++) await yieldTurn();
  assert.deepEqual(ids(), ['CZ:restricted']);
  assert.deepEqual(markers(), ['restricted']);
  change('water-type', 'nontrout');
  for (let i = 0; i < 4; i++) await yieldTurn();
  assert.deepEqual(ids(), ['pilot']);
  assert.deepEqual(markers(), ['A pilot']);
  change('water-type', '');
  // The unpinned date follows Prague midnight and does not retain yesterday's permission.
  t.mock.timers.tick(1000);
  for (let i = 0; i < 4; i++) await yieldTurn();
  assert.equal(by('water-method-day').value, '2026-03-29');
  assert.deepEqual(ids(), ['CZ:restricted']);
  assert.deepEqual(markers(), ['restricted']);
  change('water-method-day', '2026-03-28');
  by('map-toggle').click();
  by('waters').querySelector('[data-water="pilot"]').click();
  assert.deepEqual(opened.at(-1), ['water', { id: 'pilot', methodDay: '2026-03-28' }]);
  assert.deepEqual(ids(), ['CZ:restricted', 'pilot']);
  // Selected day is retained on resume; clearing it restores the current water-local day.
  t.mock.timers.setTime(Date.parse('2026-03-29T22:00:00Z'));
  document.dispatchEvent(new window.Event('visibilitychange'));
  assert.deepEqual(ids(), ['CZ:restricted', 'pilot']);
  change('water-method-day', '');
  assert.equal(by('water-method-day').value, '2026-03-30');
  assert.deepEqual(ids(), []);
  change('water-boat', false);
  change('water-method', '');
  assert.equal(ids().length, 5);
  const host = document.createElement('section');
  detail = { route: { methodDay: '2026-03-28' }, active: () => true, dispose() {} };
  attachFishingMethods(host, directory.byId.get('CZ:restricted'), detail);
  assert.equal(host.hidden, false);
  assert.ok(host.textContent.includes(note));
  assert.equal(host.querySelector('img'), null);
  assert.equal(host.querySelector('a').getAttribute('href'), 'https://www.rybsvaz.cz/karta-reviru/-/restricted');
  detail.dispose();
  detail = { route: { methodDay: '2026-03-28' }, active: () => true, dispose() {} };
  attachFishingMethods(host, directory.byId.get('pilot'), detail);
  assert.match(host.textContent, /One rod/);
  assert.match(host.textContent, /Artificial lure/);
  detail.route.methodDay = undefined;
  document.dispatchEvent(new window.Event('visibilitychange'));
  assert.equal(host.hidden, true);
  assert.equal(host.textContent, '');
  // Parse the publisher's actual response with the importer, then exercise the offline UI.
  for (const [fixture, key] of [['cidlina-7-2026-12-11.json', 'spinning'], ['kamilovsky-2026-12-11.json', 'net']]) {
    const table = importMethods(fixture);
    const water = { methodRules: { '2026-12-11': table } };
    const filter = { method: key, methodDay: '2026-12-11', includeConditional: false };
    assert.equal(matchesFishingMethods(water, filter), false);
    assert.equal(matchesFishingMethods(water, { ...filter, includeConditional: true }), true);
    detail.dispose();
    detail = { route: { methodDay: '2026-12-11' }, active: () => true, dispose() {} };
    attachFishingMethods(host, water, detail);
    if (key === 'spinning') assert.ok(host.textContent.includes(table[key].gear));
    else {
      assert.match(host.textContent, /1 m2/);
      assert.match(host.textContent, /nekombinuje/);
    }
    // Earlier method tables must not bypass an explicit strict filter by retaining the old label.
    table[key].status = 'allowed';
    assert.equal(matchesFishingMethods(water, filter), false);
    assert.equal(matchesFishingMethods(water, { ...filter, includeConditional: true }), true);
  }
  for (const field of ['note', 'gear', 'bait']) {
    const water = { methodRules: { '2026-12-11': { boat: { status: 'allowed', [field]: 'Section A only' } } } };
    const filter = { boatOnly: true, methodDay: '2026-12-11' };
    assert.equal(matchesFishingMethods(water, filter), false);
    assert.equal(matchesFishingMethods(water, { ...filter, includeConditional: true }), true);
    water.methodRules['2026-12-11'].boat[field] = 42;
    assert.equal(matchesFishingMethods(water, { ...filter, includeConditional: true }), false);
  }
  detail.dispose();
  detail = { route: { methodDay: '2026-12-11' }, active: () => true, dispose() {} };
  attachFishingMethods(host, { methodRules: { '2026-12-11': { net: { status: 'allowed', description: note } } } }, detail);
  assert.ok(host.textContent.includes(note));
  assert.equal(host.querySelector('img'), null);
  detail.dispose();
  view.dispose();
  active = false;
  await t.test('non-trout float fishing includes qualified permissions and explains missing days', async () => {
    const day = '2026-12-11';
    t.mock.timers.setTime(Date.parse(day + 'T09:00:00Z'));
    const cs = json('strings-cs.json');
    const { float } = importMethods('cidlina-7-2026-12-11.json');
    assert.equal(float.status, 'conditional');
    assert.ok(float.gear && float.bait);
    const methodRules = {
      asOf: day,
      tables: [
        { float, boat: { status: 'conditional', note } },
        { float: { status: 'prohibited', note }, boat: { status: 'allowed' } },
        { float, boat: { status: 'prohibited' } },
      ],
      byWater: {
        'CZ:pilot': { [day]: 0 }, 'CZ:restricted': { [day]: 0 },
        'CZ:blocked': { [day]: 1 }, 'CZ:old': { [day]: 2 },
      },
    };
    const current = createWaterDirectory(pack, { waters, asOf: day, methodRules }, {}, directory.sources, { CZ: {} }, {});
    let settings = 0;
    device.openWaterSettings = () => settings++;
    const route = { country: 'CZ', filtersOpen: true };
    let screen;
    async function render(waterDirectory) {
      screen?.dispose();
      screen = { route, active: () => true, dispose() {} };
      await listWaters({ view: screen, pack, nav: { open: (...args) => opened.push(args) }, waterDirectory });
    }
    try {
      await render(legacy);
      change('water-type', 'nontrout');
      change('water-method', 'float');
      assert.deepEqual(ids(), []);
      assert.equal(by('water-method-message').textContent, cs['methods.no_day_data']);
      assert.equal(by('water-method-settings').hidden, false);
      by('water-method-settings').click();
      assert.equal(settings, 1);

      await render(current);
      assert.equal(by('water-method-day').value, day);
      assert.equal(by('water-method-conditional').checked, true);
      assert.deepEqual(ids(), ['CZ:old', 'pilot']);
      assert.equal(by('water-method-settings').hidden, true);
      assert.equal(by('water-method-message').hidden, true);
      assert.ok(by('waters').textContent.includes(cs['methods.conditional']));
      assert.equal(by('water-method-more').hidden, true);
      change('water-method-conditional', false);
      await render(current);
      assert.equal(by('water-method-conditional').checked, false);
      assert.deepEqual(ids(), []);
      assert.equal(by('water-method-more').hidden, false);
      assert.equal(by('water-method-more').textContent, cs['methods.include_conditional'] + ' · 2');
      change('water-boat', true);
      assert.equal(by('water-method-more').textContent, cs['methods.include_conditional'] + ' · 1');
      by('search').value = 'blocked';
      by('search').dispatchEvent(new window.Event('input'));
      assert.equal(by('water-method-more').hidden, true);
      assert.equal(by('water-method-message').textContent, cs['methods.empty']);
      by('search').value = '';
      by('search').dispatchEvent(new window.Event('input'));
      by('map-toggle').click();
      await yieldTurn();
      assert.deepEqual(markers(), []);
      by('water-method-more').click();
      await yieldTurn();
      assert.equal(by('water-method-conditional').checked, true);
      assert.deepEqual(ids(), ['pilot']);
      assert.deepEqual(markers(), ['A pilot']);
      assert.equal(by('water-method-more').hidden, true);
      change('water-method-day', '2026-12-12');
      await yieldTurn();
      assert.deepEqual(markers(), []);
      assert.deepEqual(ids(), []);
      assert.equal(by('water-method-message').textContent, cs['methods.no_day_data']);
      assert.equal(by('water-method-settings').hidden, true);
      assert.equal(by('water-method-more').hidden, true);
    } finally {
      screen?.dispose();
    }
  });
  assert.equal(requests, 0);
});
