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
      assert.equal(by('water-method-browse').hidden, true);
      assert.equal(by('water-method-more').textContent, cs['methods.include_conditional'] + ' · 2');
      change('water-boat', true);
      assert.equal(by('water-method-more').textContent, cs['methods.include_conditional'] + ' · 1');
      by('search').value = 'blocked';
      by('search').dispatchEvent(new window.Event('input'));
      assert.equal(by('water-method-more').hidden, true);
      assert.equal(by('water-method-message').textContent, cs['methods.empty']);
      assert.equal(by('water-method-browse').hidden, false);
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
  await t.test('a winter fly search immediately shows the closed waters without clearing the filters', async () => {
    const day = '2026-12-12';
    const cs = json('strings-cs.json');
    const rules = json('europe-rules.json');
    const source = rules.sources.cz13;
    // Pin the reviewed window independently of future dictionary and atlas updates.
    Object.assign(source, { checked: '2026-11-24', reviewBy: '2027-02-01' });
    const winter = {
      asOf: day,
      waters: [...waters, { ...waters[1], id: 'CZ:second', name: 'Another water', provider: 'MRS' }],
      methodRules: {
        asOf: day, tables: [{ fly: { status: 'conditional', gear: 'One rod' } }],
        byWater: { 'CZ:pilot': { [day]: 0 } },
      },
    };
    const current = createWaterDirectory(pack, winter, {}, directory.sources, { CZ: {} }, {}, rules);
    const route = { country: 'CZ', filtersOpen: true };
    const screen = { route, active: () => true, dispose() {} };
    const search = (value) => {
      by('search').value = value;
      by('search').dispatchEvent(new window.Event('input'));
    };
    try {
      await listWaters({ view: screen, pack, nav: { open: (...args) => opened.push(args) }, waterDirectory: current });
      change('water-type', 'trout');
      change('water-method', 'fly');
      change('water-method-day', day);
      const message = by('water-method-message');
      const browse = by('water-method-browse');
      assert.deepEqual(ids(), ['CZ:restricted', 'CZ:second']);
      assert.equal(by('found').textContent, cs['waters.waters'] + ' · 2');
      assert.equal(by('water-method').value, 'fly');
      assert.equal(by('water-method-conditional').checked, true);
      assert.equal(by('waters').querySelectorAll('.water-closure').length, 2);
      assert.ok(!by('waters').textContent.includes(cs['methods.check_conditions']));
      assert.ok(!by('waters').textContent.includes(cs['methods.conditional']));
      assert.ok(message.textContent.includes(cs['methods.closed_all']));
      assert.equal(message.querySelector('a').href, source.url);
      assert.equal(by('water-method-settings').hidden, true);
      assert.equal(browse.hidden, true);
      const winterView = { route: { methodDay: day }, active: () => true, dispose() {} };
      try {
        attachFishingMethods(host, current.byId.get('CZ:second'), winterView, rules);
        assert.ok(host.textContent.includes(cs['methods.closed_all']));
        assert.equal(host.querySelector('a').href, source.url);
        winterView.route.methodDay = '2026-11-30';
        document.dispatchEvent(new window.Event('visibilitychange'));
        assert.equal(host.hidden, true);
        assert.equal(host.textContent, '');
      } finally {
        winterView.dispose();
      }
      change('water-type', 'nontrout');
      assert.deepEqual(ids(), ['pilot']);
      assert.equal(by('waters').querySelector('.water-closure'), null);
      assert.equal(message.hidden, true);
      assert.equal(browse.hidden, true);
      change('water-type', 'trout');
      change('water-method-day', '2026-11-30');
      assert.equal(message.textContent, cs['methods.no_day_data']);
      assert.deepEqual(ids(), []);
      change('water-method-day', day);
      source.reviewBy = '2026-12-11';
      document.dispatchEvent(new window.Event('visibilitychange'));
      assert.equal(message.textContent, cs['methods.no_local_data']);
      assert.deepEqual(ids(), []);
      assert.equal(message.querySelector('a'), null);
      source.reviewBy = '2027-02-01';
      search('does not exist');
      assert.equal(browse.hidden, true);
      assert.equal(message.hidden, true);
      assert.ok(by('waters').textContent.includes(cs['waters.no_matching_water']));
      search('restricted');
      change('water-method-conditional', false);
      by('map-toggle').click();
      await yieldTurn();
      assert.deepEqual(markers(), ['restricted']);
      change('water-boat', true);
      await yieldTurn();
      assert.deepEqual(markers(), []);
      assert.match(browse.textContent, /1$/);
      change('water-boat', false);
      await yieldTurn();
      assert.deepEqual(markers(), ['restricted']);
      assert.equal(by('water-method').value, 'fly');
      assert.equal(by('water-boat').checked, false);
      assert.equal(by('water-method-conditional').checked, false);
      assert.equal(by('water-type').value, 'trout');
      assert.equal(by('water-country').value, 'CZ');
      assert.equal(by('water-method-day').value, day);
      assert.equal(by('search').value, 'restricted');
      assert.equal(browse.hidden, true);
      assert.ok(message.textContent.includes(cs['methods.closed_all']));
      by('map-toggle').click();
      assert.deepEqual(ids(), ['CZ:restricted']);
      assert.ok(!by('waters').textContent.includes(cs['methods.conditional']));
      by('waters').querySelector('[data-water]').click();
      assert.deepEqual(opened.at(-1), ['water', { id: 'CZ:restricted', methodDay: day }]);
      change('water-method', 'net');
      assert.deepEqual(ids(), []);
      browse.click();
      assert.equal(by('water-method').value, '');
      assert.deepEqual(ids(), ['CZ:restricted']);
    } finally {
      screen.dispose();
    }
  });
  assert.equal(requests, 0);
});

test('a closure needs a shared water class, a valid source and an inclusive, current all-species season', async () => {
  const { sharedWaterClosure } = await import('../app/src/main/assets/fish-rules.js');
  const trout = { country: 'CZ', trout: true };
  const source = { checked: '2026-11-01', reviewBy: '2027-04-30' };
  const rule = { country: 'CZ', scope: 'cztrout', source: 'national', species: [], allFreshwater: true,
    closed: ['12-01', '04-15'] };
  const rules = { sources: { national: source }, entries: [rule] };
  const check = (day, sites = [trout]) => sharedWaterClosure(rules, sites, day);
  for (const day of ['2026-12-01', '2026-12-31', '2027-01-01', '2027-04-15'])
    assert.deepEqual(check(day), { source, period: rule.closed });
  for (const day of ['2026-11-30', '2027-04-16', '2026-01-01', '2027-12-12', '2026-12-32'])
    assert.equal(check(day), undefined);
  const day = '2026-12-12';
  for (const other of [{ country: 'CZ' }, { country: 'CZ', trout: false }, { country: 'SK', trout: true }]) {
    assert.equal(check(day, [trout, other]), undefined);
    assert.equal(check(day, [other]), undefined);
  }
  for (const change of [{ allFreshwater: false }, { validUntil: '2026-12-11' }, { validFrom: '2026-12-13' },
    { source: 'missing' }, { closed: ['12-01', '04-31'] }]) {
    rules.entries = [{ ...rule, ...change }];
    assert.equal(check(day), undefined);
  }
});

test('closed-season browsing cannot grant permission or bypass local method and boat restrictions', async () => {
  const { filterWatersByMethod, matchesFishingMethods } = await import('../app/src/main/assets/water-methods.js');
  const day = '2026-12-12';
  const rules = {
    sources: { national: { checked: '2026-12-01', reviewBy: '2027-01-31' } },
    entries: [{ country: 'CZ', scope: 'cztrout', source: 'national', species: [],
      allFreshwater: true, closed: ['12-01', '04-15'] }],
  };
  const closed = { country: 'CZ', trout: true };
  const dated = fly => ({ ...closed, methodRules: { [day]: { fly } } });
  const prohibited = dated({ status: 'prohibited' });
  const invalid = dated({ status: 'conditional' });
  const special = dated({ status: 'conditional', gear: 'Local exception' });
  const options = { method: 'fly', methodDay: day, includeConditional: true };
  const select = (waters, changes = {}) => filterWatersByMethod(waters, { ...options, ...changes }, rules);
  for (const method of ['fly', 'float', 'bottom', 'spinning']) {
    assert.equal(matchesFishingMethods(closed, { ...options, method }), false);
    const result = select([closed], { method });
    assert.deepEqual(result.matches, [closed]);
    assert.ok(result.closure);
    assert.equal(result.conditional.size, 0);
    assert.deepEqual(select([closed], { method, boatOnly: true }).matches, []);
  }
  for (const method of ['net', 'trolling']) assert.deepEqual(select([closed], { method }).matches, []);
  assert.deepEqual(select([prohibited, invalid, closed]).matches, [closed]);
  assert.deepEqual(select([closed, { country: 'CZ', trout: false }]).matches, []);
  const local = select([closed, special]);
  assert.deepEqual(local.matches, [special]);
  assert.equal(local.closure, undefined);
  const strict = select([closed, special], { includeConditional: false });
  assert.deepEqual(strict.matches, []);
  assert.ok(strict.conditional.has(special));
  assert.equal(strict.closure, undefined);
});
