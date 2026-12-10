const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { setImmediate: nextTurn } = require('node:timers/promises');
const { JSDOM } = require('jsdom');
const { IDBFactory, IDBKeyRange } = require('fake-indexeddb');

test('one water lookup selects explicit identities throughout journal, rules and marketplace flows', async (t) => {
  const assets = path.resolve(__dirname, '../app/src/main/assets');
  const json = (name) => JSON.parse(fs.readFileSync(path.join(assets, name), 'utf8'));
  const dom = new JSDOM(fs.readFileSync(path.join(assets, 'index.html'), 'utf8'), {
    url: 'https://journal.test/',
  });
  const { window } = dom;
  let current;
  // Retire screen listeners before restoring the globals used by their cleanup handlers.
  t.after(() => current?.dispose?.());
  const requests = [];
  window.Device = {
    localeTag: () => 'en',
    watching: () => false,
    profileRequest(id, operation, body) {
      const args = JSON.parse(body);
      requests.push({ operation, args });
      assert.ok(['market_discover', 'market_publish'].includes(operation), operation);
      const result =
        operation === 'market_discover'
          ? { items: [], stats: { offers: 0, authors: 0, sales: 0, ratings: 0 }, balance: 100 }
          : {};
      queueMicrotask(() => window.profileReply(id, 200, result));
    },
  };
  for (const [key, value] of Object.entries({
    window,
    document: window.document,
    localStorage: window.localStorage,
    Device: window.Device,
    Option: window.Option,
    Event: window.Event,
    Element: window.Element,
    FormData: window.FormData,
    indexedDB: new IDBFactory(),
    IDBKeyRange,
    fetch: async (file) => ({ ok: true, json: async () => json(file) }),
  })) {
    const before = globalThis[key];
    globalThis[key] = value;
    t.after(() => {
      if (before === undefined) delete globalThis[key];
      else globalThis[key] = before;
    });
  }
  window.HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  window.HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  window.HTMLElement.prototype.scrollIntoView = function () {};
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  t.after(() => window.close());
  const { loadDictionary } = await import('../app/src/main/assets/i18n.js');
  await loadDictionary();
  const { replaceMarkup } = await import('../app/src/main/assets/markup.js');
  const { waterPicker, bindWaterPicker, dismissWaterPicker } = await import(
    '../app/src/main/assets/water-picker.js'
  );
  const { tripForm } = await import('../app/src/main/assets/trips.js');
  const { rulesScreen } = await import('../app/src/main/assets/seasons.js');
  const { marketShelf, marketEditor } = await import('../legacy/commerce/market.js');
  const { Journal } = await import('../app/src/main/assets/journal.js');
  const pack = json('catalog.json');
  const river = {
    id: 'river-a',
    key: 'CZ:river-a',
    name: '\u0158eka \u010cern\u00e1',
    number: '421 200',
    country: 'CZ',
    zone: 'Europe/Prague',
  };
  const sameName = { ...river, id: 'river-b', key: 'CZ:river-b', number: '421 201' };
  const foreign = {
    id: 'DE:fixture:17',
    key: 'DE:fixture:17',
    name: 'German river 17',
    number: '17',
    country: 'DE',
    zone: 'Europe/Berlin',
    source: 'https://example.test/water/17',
  };
  const foreignOther = {
    ...foreign,
    id: 'DE:fixture:18',
    key: 'DE:fixture:18',
    name: 'German river 18',
    number: '18',
  };
  const filler = Array.from({ length: 65 }, (_, i) => ({
    ...river,
    id: 'filler-' + i,
    key: 'CZ:filler-' + i,
    name: 'Lake ' + i,
    number: String(500000 + i),
  }));
  function directory(waters = [river, sameName, ...filler, foreign, foreignOther]) {
    return {
      waters,
      byId: new Map(waters.map((water) => [water.id, water])),
      byKey: new Map(waters.map((water) => [water.key, water])),
      countries: {},
    };
  }
  const by = (id) => document.getElementById(id);
  const visible = (node) => !node.closest('[hidden]') && node.getAttribute('aria-hidden') !== 'true';
  const rows = (id = 'water') => [...by(id + '-suggestions').querySelectorAll('[role="option"]')];
  const waterRows = (id = 'water') => rows(id).filter((row) => row.dataset.key);
  function view(route = {}) {
    if (current) {
      current.retire();
      current.dispose?.();
    }
    let active = true;
    current = {
      route,
      active: () => active,
      retire: () => {
        active = false;
      },
      dispose() {},
      dirty: false,
      saving: false,
    };
    return current;
  }
  function mount({ id = 'water', selected, waters, country, onSearch } = {}) {
    const activeView = view();
    replaceMarkup(
      by('screen'),
      '<form id="picker-form">' +
        waterPicker(id, 'Fishing water', 'No water') +
        '<button id="submit-picker">Save</button></form><button id="outside">Outside</button>',
    );
    const selectedWater = bindWaterPicker(id, activeView, directory(waters), selected, country, onSearch);
    return { view: activeView, selectedWater, input: by(id + '-search'), value: by(id) };
  }
  function type(text, id = 'water') {
    const input = by(id + '-search');
    input.focus();
    input.value = text;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return input;
  }
  function choose(key, id = 'water') {
    const row = rows(id).find((item) => item.dataset.key === key);
    assert.ok(row, 'Expected a suggestion for ' + key);
    row.dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    row.click();
  }
  function key(value, extra = {}, id = 'water') {
    const event = new window.KeyboardEvent('keydown', {
      key: value,
      bubbles: true,
      cancelable: true,
      ...extra,
    });
    by(id + '-search').dispatchEvent(event);
    return event;
  }
  const noNavigation = { back() {}, open() {}, show() {}, journalAfterWrite() {} };
  async function until(check) {
    const end = Date.now() + 3000;
    while (!check()) {
      assert.ok(Date.now() < end, 'The expected asynchronous action did not finish');
      await nextTurn();
    }
  }

  await t.test('every shared lookup has one labelled visible input and no second selection field', () => {
    for (const id of ['water', 'rule-water', 'market-water', 'offer-water']) {
      const { input, value } = mount({ id });
      assert.equal(input.getAttribute('role'), 'combobox');
      assert.equal(input.getAttribute('aria-controls'), id + '-suggestions');
      assert.equal(input.getAttribute('aria-expanded'), 'false');
      assert.equal(document.querySelector('label[for="' + input.id + '"]').textContent, 'Fishing water');
      assert.equal(visible(value), false, 'The redundant native select remains visible');
      assert.equal([...by('picker-form').querySelectorAll('input,select')].filter(visible).length, 1);
    }
  });

  await t.test('focusing an empty lookup offers waters and the explicit empty choice', () => {
    const { input } = mount();
    input.focus();
    assert.equal(input.getAttribute('aria-expanded'), 'true');
    assert.ok(waterRows().length > 0);
    assert.ok(rows().some((row) => row.dataset.key === '' && row.textContent === 'No water'));
  });

  await t.test('accent-insensitive name search keeps duplicate identities distinguishable', () => {
    mount();
    type('REKA cerna');
    assert.deepEqual(
      waterRows().map((row) => row.dataset.key),
      [river.key, sameName.key],
    );
    assert.ok(waterRows()[0].textContent.includes('421 200'));
    assert.ok(waterRows()[1].textContent.includes('421 201'));
    assert.equal(by('water').value, '');
  });

  await t.test('an unspaced water number can be chosen directly with a pointer', () => {
    const { input, selectedWater } = mount();
    const changes = [];
    by('water').addEventListener('change', () => changes.push(by('water').value));
    type('421200');
    assert.deepEqual(
      waterRows().map((row) => row.dataset.key),
      [river.key],
    );
    choose(river.key);
    assert.equal(by('water').value, river.key);
    assert.equal(selectedWater(), river);
    assert.equal(input.value, '\u0158eka \u010cern\u00e1 · 421 200 · CZ');
    assert.equal(input.getAttribute('aria-expanded'), 'false');
    assert.equal(input.validationMessage, '');
    assert.equal(document.activeElement, input);
    assert.deepEqual(changes, [river.key]);
  });

  await t.test('keyboard navigation commits the highlighted exact identity', () => {
    const { input } = mount();
    type('reka');
    key('ArrowDown');
    const first = document.getElementById(input.getAttribute('aria-activedescendant'));
    assert.ok(first && first.getAttribute('aria-selected') === 'true');
    key('ArrowDown');
    const active = document.getElementById(input.getAttribute('aria-activedescendant'));
    const selectedKey = active.dataset.key;
    assert.equal(key('Enter').defaultPrevented, true);
    assert.equal(by('water').value, selectedKey);
    assert.equal(input.getAttribute('aria-expanded'), 'false');
    assert.equal(input.hasAttribute('aria-activedescendant'), false);
  });

  await t.test('Enter with an ambiguous query does not pick a water or submit the form', () => {
    mount();
    type('reka');
    assert.equal(key('Enter').defaultPrevented, true);
    assert.equal(by('water').value, '');
    assert.ok(by('water-search').validationMessage);
  });

  await t.test('composition Enter does not prematurely commit a suggestion', () => {
    mount();
    type('421200');
    key('Enter', { isComposing: true });
    assert.equal(by('water').value, '');
  });

  await t.test('Escape closes the suggestions without submitting the form', () => {
    const { input, selectedWater } = mount({ selected: river.key });
    type('German');
    assert.equal(input.getAttribute('aria-expanded'), 'true');
    assert.equal(by('water').value, '');
    assert.equal(key('Escape').defaultPrevented, true);
    assert.equal(input.getAttribute('aria-expanded'), 'false');
    assert.equal(by('water').value, river.key);
    assert.equal(input.value, '\u0158eka \u010cern\u00e1 · 421 200 · CZ');
    assert.equal(input.validationMessage, '');
    assert.equal(selectedWater(), river);
    assert.equal(document.activeElement, input);
  });

  await t.test('leaving the lookup closes its suggestion list', () => {
    const { input } = mount();
    type('reka');
    by('outside').focus();
    assert.equal(input.getAttribute('aria-expanded'), 'false');
    assert.equal(input.hasAttribute('aria-activedescendant'), false);
  });

  await t.test('Android Back cancels the open lookup once and disposal retires its popup', () => {
    const { input, view: activeView } = mount({ selected: river.key });
    type('German');
    assert.equal(dismissWaterPicker(), true);
    assert.equal(input.getAttribute('aria-expanded'), 'false');
    assert.equal(by('water').value, river.key);
    assert.equal(input.value, '\u0158eka \u010cern\u00e1 · 421 200 · CZ');
    assert.equal(dismissWaterPicker(), false);
    input.focus();
    input.click();
    assert.equal(input.getAttribute('aria-expanded'), 'true');
    activeView.dispose();
    assert.equal(dismissWaterPicker(), false);
  });

  await t.test('a prefilled imported water beyond the first page stays visible in the input', () => {
    const { input, selectedWater } = mount({ selected: foreign.key });
    assert.equal(by('water').value, foreign.key);
    assert.equal(selectedWater(), foreign);
    assert.equal(input.value, 'German river 17 · 17 · DE');
    assert.equal(input.checkValidity(), true);
  });

  await t.test('a retained historical key is not replaced with a similarly named current water', () => {
    const { input } = mount({ selected: 'CZ:retired-water' });
    assert.equal(by('water').value, 'CZ:retired-water');
    assert.equal(input.value, 'CZ:retired-water');
    assert.equal(input.checkValidity(), true);
  });

  await t.test('typing a replacement invalidates the previous committed water', () => {
    const { selectedWater } = mount({ selected: river.key });
    type('German');
    assert.equal(by('water').value, '');
    assert.equal(selectedWater(), undefined);
    assert.ok(by('water-search').validationMessage);
    assert.equal(by('picker-form').checkValidity(), false);
  });

  await t.test('an explicit empty choice clears a prefilled water', () => {
    const { input, selectedWater } = mount({ selected: river.key });
    input.focus();
    choose('');
    assert.equal(by('water').value, '');
    assert.equal(input.value, '');
    assert.equal(selectedWater(), undefined);
    assert.equal(input.checkValidity(), true);
  });

  await t.test('deleting a pending query clears the water instead of restoring an earlier choice', () => {
    const { input, selectedWater } = mount({ selected: river.key });
    const changes = [];
    by('water').addEventListener('change', () => changes.push(by('water').value));
    type('German');
    type('');
    assert.equal(by('water').value, '');
    assert.equal(input.value, '');
    assert.equal(selectedWater(), undefined);
    assert.equal(input.validationMessage, '');
    assert.deepEqual(changes, ['']);
  });

  await t.test('paging suggestions exposes further waters without changing the selection', () => {
    mount();
    type('Lake');
    const before = waterRows().length;
    assert.ok(before > 0 && before < filler.length);
    assert.equal(by('water-more').hidden, false);
    by('water-more').click();
    assert.equal(waterRows().length, filler.length);
    assert.equal(by('water').value, '');
  });

  await t.test('no matches show a status instead of retaining the old selection', () => {
    mount({ selected: river.key });
    type('There is no water called this');
    assert.equal(waterRows().length, 0);
    assert.equal(by('water-empty').hidden, false);
    assert.equal(by('water-empty').getAttribute('role'), 'status');
    assert.equal(by('water').value, '');
  });

  await t.test('refreshing the directory while typing preserves the query and unconfirmed state', () => {
    const { view: activeView, input } = mount({ selected: river.key });
    type('German');
    activeView.refreshWaters(directory([river, foreign]));
    assert.equal(input.value, 'German');
    assert.equal(by('water').value, '');
    assert.deepEqual(
      waterRows().map((row) => row.dataset.key),
      [foreign.key],
    );
    assert.ok(input.validationMessage);
  });

  await t.test('refreshing a selected water keeps its identity and updates its displayed name', () => {
    const { view: activeView, input, selectedWater } = mount({ selected: river.key });
    const updated = { ...river, name: 'Updated river name' };
    activeView.refreshWaters(directory([updated]));
    assert.equal(by('water').value, river.key);
    assert.equal(selectedWater(), updated);
    assert.ok(input.value.startsWith(updated.name));
    activeView.refreshWaters(directory([]));
    assert.equal(by('water').value, river.key);
    assert.equal(selectedWater(), updated);
    assert.ok(input.value.startsWith(updated.name));
  });

  await t.test('a private trip can use its typed name and save without a catalogue selection', async () => {
    const activeView = view({ page: 'newTrip' });
    let written;
    await tripForm({
      view: activeView,
      nav: {
        ...noNavigation,
        journalAfterWrite(id) {
          written = id;
        },
      },
      pack,
      waterDirectory: directory(),
    });
    assert.equal(by('custom').hidden, true, 'A new trip must not start with a second location field');
    assert.equal(by('water-search').required, true);
    assert.equal(by('form').checkValidity(), false);
    type('My private pond');
    assert.equal(by('use-water-name').hidden, false);
    assert.equal(by('form').checkValidity(), false);
    by('use-water-name').click();
    assert.equal(by('water-name').value, 'My private pond');
    assert.equal(by('custom').hidden, false);
    assert.equal(by('water-search').required, false);
    assert.equal(by('water-name').required, true);
    assert.equal(by('water-search').checkValidity(), true);
    by('day').value = '2025-06-17';
    by('form').requestSubmit();
    await until(() => written);
    const saved = await Journal.trip(written);
    assert.equal(saved.waterName, 'My private pond');
    assert.equal(saved.waterId, null);
    assert.equal(saved.country, null);
  });

  await t.test('editing notes after a water is retired keeps the original trip identity and zone', async () => {
    const original = { id:'retired-water-trip', country:'GB', waterId:'GB:DAERA:historic',
      waterName:'Former pilot water', waterNumber:'17', zone:'Europe/London', packId:null,
      day:'2025-06-16', notes:'First entry', created:1 };
    await Journal.saveTrip(original);
    let written;
    await tripForm({
      view: view({ page:'newTrip', id:original.id }), pack, waterDirectory:directory(),
      nav:{ ...noNavigation, journalAfterWrite(id) { written = id; } },
    });
    by('notes').value = 'Updated notes';
    by('form').requestSubmit();
    await until(() => written);
    const saved = await Journal.trip(original.id);
    for (const key of ['country','waterId','waterName','waterNumber','zone','day'])
      assert.equal(saved[key], original[key], key);
    assert.equal(saved.notes, 'Updated notes');
  });

  await t.test(
    'editing a trip cannot save an unconfirmed query under its previous water identity',
    async () => {
      const original = {
        id: 'existing-water-trip',
        waterId: river.id,
        country: river.country,
        waterName: river.name,
        day: '2025-06-17',
        notes: '',
        created: 1,
      };
      await Journal.saveTrip(original);
      let writes = 0;
      const activeView = view({ page: 'newTrip', id: original.id });
      await tripForm({
        view: activeView,
        nav: {
          ...noNavigation,
          journalAfterWrite() {
            writes++;
          },
        },
        pack,
        waterDirectory: directory(),
      });
      assert.equal(by('water-search').value, '\u0158eka \u010cern\u00e1 · 421 200 · CZ');
      assert.equal(by('use-water-name').hidden, true);
      type('German');
      by('form').requestSubmit();
      await nextTurn();
      assert.equal(writes, 0);
      assert.equal((await Journal.trip(original.id)).waterId, river.id);
      choose(foreign.key);
      assert.equal(by('use-water-name').hidden, true);
      assert.equal(by('custom').hidden, true);
      by('form').requestSubmit();
      await until(() => writes);
      assert.equal((await Journal.trip(original.id)).waterId, foreign.id);
    },
  );

  await t.test('seasons opens without a water and waits for a species before showing local rules', async () => {
    const local = { ...river, id: pack.waters[0].id, name: 'Berounka 1', key: 'CZ:401001' };
    const waterDirectory = directory([local]);
    const activeView = view({ page: 'rules', day: pack.revision });
    await rulesScreen({ view: activeView, nav: noNavigation, pack, waterDirectory, hints: {} });
    assert.equal(by('rule-water-search').value, '');
    assert.equal(by('rule-water').value, '');
    assert.equal(by('status').textContent, '');
    assert.equal(by('watch').textContent, '');

    choose(local.key, 'rule-water');
    await until(() => by('lookup-species'));
    assert.equal(by('lookup-species').value, '');
    assert.equal(by('status').textContent, '');
    assert.equal(by('watch').textContent, '');
    assert.equal(by('rule-sources').hidden, true);

    const species = by('lookup-species');
    species.value = pack.species.barbel.latin;
    species.dispatchEvent(new Event('change'));
    assert.ok(by('status').textContent);
    assert.equal(by('rule-sources').hidden, false);

    species.value = '';
    species.dispatchEvent(new Event('change'));
    assert.equal(by('status').textContent, '');
    assert.equal(by('watch').textContent, '');
    assert.equal(by('rule-sources').hidden, true);

    await rulesScreen({
      view: view({ page: 'waterRules', id: local.id, latin: pack.species.barbel.latin, day: pack.revision }),
      nav: noNavigation,
      pack,
      waterDirectory,
      hints: {},
    });
    assert.equal(by('rule-water').value, local.key);
    assert.equal(by('lookup-species').value, pack.species.barbel.latin);
    assert.ok(by('status').textContent);
  });

  await t.test('a water opens the full Czech catalogue and gives priority to the exact local date and section', async () => {
    const { createWaterDirectory } = await import('../app/src/main/assets/water-directory.js');
    const day = '2026-12-10', carp = 'Cyprinus carpio', salmon = 'Salmo salar';
    const rows = [pack.waters[0].id, pack.waters[1].id, 'CRS:7'].map(id => ({
      id: 'CZ:' + id, provider: 'CRS', number: id, slug: id, name: id, trout: false,
    }));
    const waterDirectory = createWaterDirectory(pack, {
      waters: rows,
      speciesRules: { asOf: day, tables: [
        { [carp]: { closed: false, minCm: 47, maxCm: 68 }, [salmon]: { closed: true } },
        { [carp]: { closed: true } },
      ], byWater: { [rows[0].id]: { [day]: 0 }, [rows[2].id]: { [day]: 1 } } },
    });
    const countryList = json('europe-fish.json').species.filter(f => f.countries.includes('CZ')).map(f => f.latin);
    const change = (id, value) => {
      by(id).value = value;
      by(id).dispatchEvent(new Event('change'));
    };
    for (const [site, expected] of [[pack.waters[0].id, 'outside'], [rows[2].id, 'closed']]) {
      await rulesScreen({ view: view({ page: 'waterRules', id: site, day }), nav: noNavigation, pack, waterDirectory, hints: {} });
      const offered = Array.from(by('lookup-species').options, o => o.value);
      assert.ok(countryList.every(name => offered.includes(name)));
      assert.equal(new Set(offered).size, offered.length);
      change('lookup-species', carp);
      assert.ok(by('status').querySelector('.result.' + expected));
      assert.ok(by('rule-sources').querySelector('a'));
      if (site === pack.waters[0].id) {
        assert.match(by('status').textContent, /47 cm.*68 cm/);
        change('lookup-species', salmon);
        assert.ok(by('status').querySelector('.result.closed'));
        change('lookup-species', carp);
        change('section', 'restricted');
        assert.ok(by('status').querySelector('.result.prohibited'));
        assert.doesNotMatch(by('status').textContent, /47 cm/);
        change('section', 'other');
        assert.ok(by('status').querySelector('.result.unknown'));
        change('section', 'main');
      }
      change('rule-date', '2026-12-11');
      assert.match(by('lookup-size').textContent, /40 cm/);
      assert.doesNotMatch(by('status').textContent, /47 cm|68 cm/);
      assert.equal(by('watch-toggle'), null);
    }
    await rulesScreen({ view: view({ page: 'waterRules', id: pack.waters[1].id, latin: carp, day }), nav: noNavigation, pack, waterDirectory, hints: {} });
    assert.equal(by('lookup-species').value, carp);
    assert.match(by('lookup-size').textContent, /40 cm/);
  });

  await t.test(
    'rule lookup previews a unique match and clears stale rules for ambiguous searches',
    async () => {
      const activeView = view({ page: 'seasons', country: 'DE' });
      await rulesScreen({
        view: activeView,
        nav: noNavigation,
        pack,
        waterDirectory: directory(),
        hints: {},
      });
      type('German river 17', 'rule-water');
      await nextTurn();
      assert.equal(activeView.route.id, foreign.id);
      assert.ok(by('status').textContent);
      const restored = view({ ...activeView.route });
      await rulesScreen({ view: restored, nav: noNavigation, pack, waterDirectory: directory(), hints: {} });
      assert.equal(by('rule-water-search').value, 'German river 17');
      assert.equal(restored.route.id, foreign.id);
      type('German', 'rule-water');
      await nextTurn();
      assert.equal(restored.route.id, null);
      assert.equal(by('status').textContent, '');
      assert.deepEqual(
        waterRows('rule-water').map((row) => row.dataset.key),
        [foreign.key, foreignOther.key],
      );
      choose(foreignOther.key, 'rule-water');
      await nextTurn();
      assert.equal(restored.route.id, foreignOther.id);
      assert.equal(document.activeElement, by('rule-water-search'));
      const selectedAgain = view({ ...restored.route });
      await rulesScreen({
        view: selectedAgain,
        nav: noNavigation,
        pack,
        waterDirectory: directory(),
        hints: {},
      });
      assert.equal(by('rule-water').value, foreignOther.key);
      assert.equal(selectedAgain.route.id, foreignOther.id);
      assert.equal(by('rule-water-search').value, 'German river 18 · 18 · DE');
    },
  );

  await t.test('native Back from the rule pagination button does not reopen the lookup', async () => {
    const activeView = view({ page: 'seasons', country: 'CZ' });
    await rulesScreen({ view: activeView, nav: noNavigation, pack, waterDirectory: directory(), hints: {} });
    type('Lake', 'rule-water');
    assert.equal(by('rule-water-more').hidden, false);
    by('rule-water-more').focus();
    assert.equal(document.activeElement, by('rule-water-more'));
    assert.equal(dismissWaterPicker(), true);
    assert.equal(by('rule-water-search').getAttribute('aria-expanded'), 'false');
    assert.equal(visible(by('rule-water-suggestions')), false);
    assert.equal(activeView.route.waterQuery, '');
    assert.equal(dismissWaterPicker(), false);
  });

  await t.test(
    'market browsing reloads once for a committed water and can return to all waters',
    async () => {
      requests.length = 0;
      const activeView = view({ page: 'marketShelf', water: river.key, cursor: 'old-page' });
      let rendering;
      const context = {
        view: activeView,
        waterDirectory: directory(),
        nav: {
          ...noNavigation,
          show() {
            rendering = marketShelf(context);
          },
        },
      };
      await marketShelf(context);
      assert.equal(by('market-water-search').value, '\u0158eka \u010cern\u00e1 · 421 200 · CZ');
      type('German', 'market-water');
      assert.equal(requests.length, 1, 'Typing must not reload the page and remove input focus');
      choose(foreign.key, 'market-water');
      await rendering;
      assert.equal(activeView.route.water, foreign.key);
      assert.equal(activeView.route.cursor, null);
      assert.equal(by('market-water-search').value, 'German river 17 · 17 · DE');
      assert.equal(requests.length, 2);
      assert.equal(requests[1].args.water_key, foreign.key);
      by('market-water-search').focus();
      choose('', 'market-water');
      await rendering;
      assert.equal(activeView.route.water, null);
      assert.equal(by('market-water-search').value, '');
      assert.equal(requests[2].args.water_key, null);
    },
  );

  await t.test(
    'an offer cannot preview an unconfirmed query and publishes the directly selected water',
    async () => {
      requests.length = 0;
      const activeView = view({ page: 'marketEditor', water: river.key, day: '2025-06-17' });
      await marketEditor({ view: activeView, nav: noNavigation, waterDirectory: directory() });
      assert.equal(by('offer-water-search').value, '\u0158eka \u010cern\u00e1 · 421 200 · CZ');
      for (const [id, value] of [
        ['title', 'Evening fishing'],
        ['species', 'Esox lucius'],
        ['technique', 'Fish the outer edge of the reeds.'],
      ])
        by('offer-' + id).value = value;
      type('German', 'offer-water');
      by('market-form').requestSubmit();
      assert.equal(by('confirmation').open, false);
      assert.equal(requests.length, 0);
      choose(foreign.key, 'offer-water');
      assert.equal(by('offer-day').value, '2025-06-17');
      by('market-form').requestSubmit();
      assert.equal(by('confirmation').open, true);
      assert.ok(by('confirmation-message').textContent.includes(foreign.name));
      assert.equal(by('confirmation-message').textContent.includes(river.name), false);
      by('confirmation-accept').click();
      await until(() => requests.length);
      assert.equal(requests[0].operation, 'market_publish');
      assert.equal(requests[0].args.draft.water, foreign.key);
      assert.equal(requests[0].args.draft.day, '2025-06-17');
      assert.equal(requests[0].args.draft.timeZone, foreign.zone);
    },
  );
});
