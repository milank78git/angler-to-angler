const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const { IDBFactory, IDBKeyRange } = require('fake-indexeddb');

test('catch autocomplete commits explicit identities through the visible species field', async (t) => {
  const assets = path.resolve(__dirname, '../app/src/main/assets');
  const json = (name) => JSON.parse(fs.readFileSync(path.join(assets, name), 'utf8'));
  const dom = new JSDOM(fs.readFileSync(path.join(assets, 'index.html'), 'utf8'), {
    url: 'https://journal.test/',
  });
  const { window } = dom;
  let current;
  t.after(() => current?.dispose?.());
  window.Device = { localeTag: () => 'cs', watching: () => false };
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
  window.HTMLElement.prototype.scrollIntoView = function () {};
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  t.after(() => window.close());

  const { loadDictionary, label } = await import('../app/src/main/assets/i18n.js');
  await loadDictionary();
  const { replaceMarkup } = await import('../app/src/main/assets/markup.js');
  const { fold } = await import('../app/src/main/assets/domain.js');
  const { fishDirectory, fishOption } = await import('../app/src/main/assets/fish-catalogue.js');
  const { catchSpeciesFields, bindCatchSpecies, dismissCatchSpecies } = await import(
    '../app/src/main/assets/catch-species.js'
  );
  const { catchForm } = await import('../app/src/main/assets/catch-form.js');
  const { Journal } = await import('../app/src/main/assets/journal.js');
  const pack = json('catalog.json');
  const directory = await fishDirectory();
  const trip = { id: 'autocomplete-trip', waterId: pack.waters[0].id, country: 'CZ', day: '2026-11-30' };
  const by = (id) => document.getElementById(id);
  const rows = () => [...by('catch-suggestions').querySelectorAll('[role="option"]')];
  const catalogueRows = () => rows().filter((row) => row.dataset.key !== 'manual');
  const visible = (node) => !node.closest('[hidden]') && node.getAttribute('aria-hidden') !== 'true';

  function mount({ source = directory, country = 'CZ', original = null } = {}) {
    current?.dispose?.();
    replaceMarkup(
      by('screen'),
      '<form id="picker-form">' +
        catchSpeciesFields() +
        '<details id="catch-rules" hidden><summary>Rules</summary><div id="catch-rule-body"></div></details>' +
        '<button id="save-picker">Save</button></form><button id="outside">Outside</button>',
    );
    current = bindCatchSpecies(pack, { ...trip, country }, source, original);
    return current;
  }

  function type(query) {
    const input = by('catch-search');
    input.focus();
    input.value = query;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return input;
  }

  function choose(key) {
    const row = rows().find((option) => option.dataset.key === key);
    assert.ok(row, 'Expected a visible suggestion for ' + key);
    assert.equal(visible(row), true);
    row.dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    row.click();
    return by('catch-search');
  }

  function key(value, extra = {}) {
    const event = new window.KeyboardEvent('keydown', {
      key: value,
      bubbles: true,
      cancelable: true,
      ...extra,
    });
    by('catch-search').dispatchEvent(event);
    return event;
  }

  function scope(country) {
    by('catch-country-scope').value = country;
    by('catch-country-scope').dispatchEvent(new Event('change', { bubbles: true }));
  }

  await t.test('one labelled input replaces the separate search, species selector and custom-name field', () => {
    mount();
    const input = by('catch-search');
    assert.equal(input.getAttribute('role'), 'combobox');
    assert.equal(input.getAttribute('aria-controls'), 'catch-suggestions');
    assert.equal(document.querySelector('label[for="catch-search"]').textContent, label('common.fish_species'));
    assert.equal(input.required, true);
    assert.equal(visible(by('fish')), false);
    assert.equal(by('fish').required, false, 'A hidden selection must not own native required validation');
    assert.equal(by('fish-name'), null);
    assert.equal(by('custom-fish'), null);
    assert.equal(
      [...by('picker-form').querySelectorAll('input,select')].filter(
        (node) => visible(node) && node.id !== 'catch-country-scope',
      ).length,
      1,
    );
    input.focus();
    assert.equal(input.getAttribute('aria-expanded'), 'false');
    assert.equal(by('catch-popup').hidden, true, 'An empty field must not list the entire catalogue');
    assert.equal(by('picker-form').checkValidity(), false);
  });

  await t.test('local names without accents, Latin names and English aliases find the same species', () => {
    mount();
    for (const query of ['stika', 'ESOX LUCIUS', 'Northern pike']) {
      type(query);
      assert.ok(catalogueRows().some((row) => row.dataset.key === 'Esox lucius'), query);
      assert.equal(by('fish').value, '', 'Typing a unique match must not silently commit it');
    }
    const changes = [];
    by('fish').addEventListener('change', () => changes.push(by('fish').value));
    const input = choose('Esox lucius');
    assert.equal(input.value, fishOption(directory.names.get('Esox lucius')));
    assert.equal(input.getAttribute('aria-expanded'), 'false');
    assert.equal(by('catch-popup').hidden, true);
    assert.equal(document.activeElement, input);
    assert.equal(input.validationMessage, '');
    assert.equal(by('picker-form').checkValidity(), true);
    assert.deepEqual(current.record(), { speciesId: 'pike', speciesName: label(pack.species.pike.message) });
    assert.deepEqual(changes, ['Esox lucius']);
  });

  await t.test('editing a confirmed name immediately clears its saved identity and species rules', () => {
    mount();
    current.setWater({ ...pack.waters[0], country: 'CZ', trout: false });
    type('stika');
    choose('Esox lucius');
    assert.equal(by('catch-rules').hidden, false);
    type('okoun');
    assert.equal(by('fish').value, '');
    assert.equal(by('catch-rules').hidden, true);
    assert.deepEqual(current.record(), { speciesId: null, speciesName: '' });
    assert.equal(by('picker-form').checkValidity(), false);
    choose('Perca fluviatilis');
    assert.deepEqual(current.record(), {
      speciesId: 'Perca fluviatilis',
      speciesName: directory.names.get('Perca fluviatilis').label,
    });
  });

  await t.test('trip country controls suggestions independently of the last browsed catalogue country', () => {
    localStorage.setItem('fish.country', 'IE');
    mount();
    assert.equal(by('catch-country-scope').value, 'CZ');
    type('Alepocephalus agassizii');
    assert.equal(catalogueRows().length, 0);
    scope('');
    assert.ok(catalogueRows().some((row) => row.dataset.key === 'Alepocephalus agassizii'));
    choose('Alepocephalus agassizii');
    assert.equal(current.record().speciesId, 'Alepocephalus agassizii');
    scope('CZ');
    assert.equal(by('fish').value, '');
    assert.deepEqual(current.record(), { speciesId: null, speciesName: '' });
    assert.equal(by('picker-form').checkValidity(), false);
  });

  await t.test('all 27 EU countries filter real catalogue occurrences through the catch selector', () => {
    localStorage.setItem('fish.country', 'IE');
    mount();
    const countries = 'AT BE BG CY CZ DE DK EE ES FI FR GR HR HU IE IT LT LU LV MT NL PL PT RO SE SI SK'.split(' ');
    const options = [...by('catch-country-scope').options];
    assert.deepEqual(options.map((option) => option.value).sort(), ['', ...countries].sort());
    const names = new Intl.DisplayNames(['cs'], { type: 'region' });
    for (const country of countries) {
      assert.equal(options.find((option) => option.value === country).text, names.of(country));
      scope(country);
      assert.equal(by('catch-country-scope').value, country);
      const present = directory.species.find((fish) => fish.countries.includes(country));
      const absent = directory.species.find((fish) => !fish.countries.includes(country));
      assert.ok(present && absent, 'Expected both occurrence cases for ' + country);
      type(present.latin);
      assert.ok(catalogueRows().some((row) => row.dataset.key === present.latin), country + ' includes ' + present.latin);
      type(absent.latin);
      assert.ok(!catalogueRows().some((row) => row.dataset.key === absent.latin), country + ' excludes ' + absent.latin);
    }
    type('Alepocephalus agassizii');
    scope('IE');
    choose('Alepocephalus agassizii');
    scope('ES');
    assert.equal(current.record().speciesId, 'Alepocephalus agassizii');
    scope('CZ');
    assert.equal(by('catch-search').value, '');
    assert.equal(by('fish').value, '');
    assert.equal(by('picker-form').checkValidity(), false);
    assert.equal(localStorage.getItem('fish.country'), 'IE', 'Catch filtering must not overwrite catalogue preferences');
  });

  await t.test('water country supplies the default while same-water refreshes preserve the chosen filter', () => {
    mount({ country: null });
    assert.equal(by('catch-country-scope').value, '');
    const water = { id: 'austrian-water', name: 'Austrian water', country: 'AT' };
    current.setWater(water);
    assert.equal(by('catch-country-scope').value, 'AT');
    scope('PL');
    current.setWater({ ...water, name: 'Updated water name' });
    assert.equal(by('catch-country-scope').value, 'PL');
    current.setWater({ id: 'czech-water', country: 'CZ' });
    assert.equal(by('catch-country-scope').value, 'CZ');
    for (const country of [null, 'US']) {
      mount({ country });
      assert.equal(by('catch-country-scope').value, '');
      scope('AT');
      type('Esox lucius');
      choose('Esox lucius');
      assert.equal(current.record().speciesId, 'pike');
    }
  });

  await t.test('country changes leave saved historical and manual identities editable', () => {
    for (const original of [
      { speciesId: 'Alepocephalus agassizii', speciesName: 'Saved species from another country' },
      { speciesId: null, speciesName: 'Local name' },
    ]) {
      mount({ original });
      for (const country of ['AT', 'PL', 'MT', '', 'CZ']) {
        scope(country);
        assert.equal(by('catch-country-scope').value, country);
        assert.deepEqual(current.record(), original);
        assert.equal(by('picker-form').checkValidity(), true);
      }
    }
  });

  await t.test('searching Czech species cannot assign Czech rules to a foreign or missing water', () => {
    mount({ country: 'AT' });
    assert.equal(by('catch-country-scope').value, 'AT');
    current.setWater({
      ...pack.waters[0],
      name: 'Austrian test water',
      country: 'AT',
      trout: false,
      source: 'https://example.test/at-rules',
      speciesRules: { [trip.day]: { 'Esox lucius': { closed: false, minCm: 73 } } },
    });
    type('Esox lucius');
    choose('Esox lucius');
    by('catch-rules').open = true;
    by('catch-rules').dispatchEvent(new Event('toggle'));
    const waterRules = by('catch-rule-body').textContent;
    assert.match(waterRules, /Austrian test water/);
    assert.match(waterRules, /73 cm/);
    assert.doesNotMatch(waterRules, /50 cm|60 cm/);
    for (const country of ['CZ', 'ES', '']) {
      scope(country);
      assert.equal(by('catch-country-scope').value, country);
      assert.equal(by('catch-rule-body').textContent, waterRules);
    }
    current.setWater(undefined);
    scope('CZ');
    assert.equal(by('catch-rules').hidden, true);
    assert.equal(by('catch-rule-body').textContent, '');
    assert.equal(by('catch-season-warning').hidden, true);
  });

  await t.test('arrows and Enter commit a highlighted choice while composition events leave it pending', () => {
    mount();
    type('stika');
    assert.equal(key('ArrowDown').defaultPrevented, true);
    const activeId = by('catch-search').getAttribute('aria-activedescendant');
    assert.equal(by(activeId).dataset.key, 'Esox lucius');
    assert.equal(by(activeId).getAttribute('aria-selected'), 'true');
    assert.equal(key('Enter', { isComposing: true }).defaultPrevented, false);
    assert.equal(by('fish').value, '');
    assert.equal(key('Enter').defaultPrevented, true);
    assert.equal(current.record().speciesId, 'pike');
    type('okoun');
    assert.equal(by('catch-search').hasAttribute('aria-activedescendant'), false);
    key('ArrowDown');
    key('Enter');
    assert.equal(current.record().speciesId, 'Perca fluviatilis');
  });

  await t.test('Enter accepts a unique catalogue result but never silently creates a custom species', () => {
    mount();
    type('Esox lucius');
    assert.equal(key('Enter').defaultPrevented, true);
    assert.equal(current.record().speciesId, 'pike');
    type('Unidentified fish with no catalogue match');
    assert.equal(catalogueRows().length, 0);
    assert.equal(key('Enter').defaultPrevented, true);
    assert.deepEqual(current.record(), { speciesId: null, speciesName: '' });
    key('ArrowDown');
    key('Enter');
    assert.deepEqual(current.record(), {
      speciesId: null,
      speciesName: 'Unidentified fish with no catalogue match',
    });
  });

  await t.test('Escape and native Back cancel an unfinished search but clearing removes the selection', () => {
    mount();
    type('stika');
    choose('Esox lucius');
    const previous = by('catch-search').value;
    type('okoun');
    assert.equal(key('Escape').defaultPrevented, true);
    assert.equal(by('catch-search').value, previous);
    assert.equal(current.record().speciesId, 'pike');
    type('kapr');
    assert.equal(dismissCatchSpecies(), true);
    assert.equal(by('catch-search').value, previous);
    assert.equal(current.record().speciesId, 'pike');
    assert.equal(dismissCatchSpecies(), false);
    type('');
    key('Escape');
    assert.equal(by('catch-search').value, '');
    assert.deepEqual(current.record(), { speciesId: null, speciesName: '' });
  });

  await t.test('outside taps close suggestions without saving or discarding an unconfirmed query', () => {
    mount();
    type('unknown river fish');
    by('outside').dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true }));
    assert.equal(by('catch-popup').hidden, true);
    assert.equal(by('catch-search').getAttribute('aria-expanded'), 'false');
    assert.equal(by('catch-search').value, 'unknown river fish');
    assert.deepEqual(current.record(), { speciesId: null, speciesName: '' });
    assert.equal(by('picker-form').checkValidity(), false);
  });

  await t.test('manual names use the same field and require an explicit safe-text suggestion', () => {
    mount();
    const name = '<img src=x onerror=alert(1)> unidentified fish';
    type('  ' + name + '  ');
    const manual = rows().find((row) => row.dataset.key === 'manual');
    assert.ok(manual.textContent.includes(name));
    assert.equal(manual.querySelector('img'), null);
    assert.deepEqual(current.record(), { speciesId: null, speciesName: '' });
    choose('manual');
    assert.equal(by('catch-search').value, name);
    assert.deepEqual(current.record(), { speciesId: null, speciesName: name });
    assert.equal(by('picker-form').checkValidity(), true);
    type('Replacement custom species');
    choose('manual');
    assert.deepEqual(current.record(), { speciesId: null, speciesName: 'Replacement custom species' });
  });

  await t.test('manual choices enforce the existing 100-character limit without truncating a name', () => {
    mount();
    type('x'.repeat(101));
    assert.equal(rows().some((row) => row.dataset.key === 'manual'), false);
    assert.equal(by('picker-form').checkValidity(), false);
    assert.deepEqual(current.record(), { speciesId: null, speciesName: '' });
    type('x'.repeat(100));
    choose('manual');
    assert.deepEqual(current.record(), { speciesId: null, speciesName: 'x'.repeat(100) });
    assert.equal(by('picker-form').checkValidity(), true);
  });

  await t.test('unchanged pilot, scientific, manual and retired entries retain their original record identity', () => {
    for (const original of [
      { speciesId: 'pike', speciesName: 'Original pilot name' },
      { speciesId: 'Perca fluviatilis', speciesName: 'Original translated perch' },
      { speciesId: null, speciesName: 'Esox lucius' },
      { speciesId: 'retired-catalogue-id', speciesName: 'Historical unknown species' },
      { speciesId: 'Alepocephalus agassizii', speciesName: 'Historical species outside the trip country' },
    ]) {
      mount({ original });
      assert.deepEqual(current.record(), original);
      assert.ok(by('catch-search').value);
      assert.equal(by('picker-form').checkValidity(), true);
      type('pending replacement');
      key('Escape');
      assert.deepEqual(current.record(), original);
      scope('');
      scope('CZ');
      assert.deepEqual(current.record(), original);
    }
  });

  await t.test('replacing a stored custom name does not restore its original text', () => {
    mount({ original: { speciesId: null, speciesName: 'First custom name' } });
    type('Second custom name');
    choose('manual');
    assert.deepEqual(current.record(), { speciesId: null, speciesName: 'Second custom name' });
  });

  await t.test('catalogue failure keeps local pilot species searchable and avoids offering them abroad', () => {
    mount({ source: null });
    type('stika');
    assert.ok(catalogueRows().some((row) => row.dataset.key === 'Esox lucius'));
    choose('Esox lucius');
    assert.equal(current.record().speciesId, 'pike');
    mount({ source: null, country: 'DE' });
    type('stika');
    assert.equal(catalogueRows().length, 0);
    choose('manual');
    assert.deepEqual(current.record(), { speciesId: null, speciesName: 'stika' });
    mount({ source: null, original: { speciesId: 'Perca fluviatilis', speciesName: 'Saved perch' } });
    assert.deepEqual(current.record(), { speciesId: 'Perca fluviatilis', speciesName: 'Saved perch' });
  });

  await t.test('matching results remain bounded and further suggestions are reachable through More', () => {
    const species = Array.from({ length: 65 }, (_, index) => ({
      latin: 'Testus species' + index,
      label: 'Shared fish ' + String(index).padStart(2, '0'),
      search: fold('Shared fish ' + index + ' Testus species' + index),
      countries: ['CZ'],
    }));
    mount({ source: { ...directory, species, names: new Map(species.map((fish) => [fish.latin, fish])) } });
    type('Shared fish');
    assert.ok(catalogueRows().length > 0 && catalogueRows().length < species.length);
    assert.equal(by('catch-more').hidden, false);
    by('catch-more').click();
    assert.equal(catalogueRows().length, species.length);
    assert.equal(by('catch-more').hidden, true);
    choose(species.at(-1).latin);
    assert.deepEqual(current.record(), { speciesId: species.at(-1).latin, speciesName: species.at(-1).label });
  });

  await t.test('open rules refresh for the selected species and water while the query remains uncommitted', () => {
    mount();
    current.setWater({ ...pack.waters[0], country: 'CZ', trout: false });
    type('stika');
    choose('Esox lucius');
    by('catch-rules').open = true;
    by('catch-rules').dispatchEvent(new Event('toggle'));
    assert.match(by('catch-rule-body').textContent, /60 cm/);
    assert.match(by('catch-rule-body').textContent, /50 cm/);
    type('Oncorhynchus mykiss');
    current.setWater({ ...pack.waters[0], id: 'new-trout-water', country: 'CZ', trout: true });
    assert.equal(by('catch-rules').hidden, true);
    choose('Oncorhynchus mykiss');
    assert.equal(by('catch-rules').hidden, false);
    assert.match(by('catch-rule-body').textContent, /25 cm/);
    assert.doesNotMatch(by('catch-rule-body').textContent, /60 cm|50 cm/);
  });

  await t.test('disposal closes the active popup and leaves no stale Back dismissal', () => {
    mount();
    type('stika');
    current.dispose();
    assert.equal(by('catch-popup').hidden, true);
    assert.equal(dismissCatchSpecies(), false);
    mount();
    type('okoun');
    assert.equal(dismissCatchSpecies(), true);
    assert.equal(dismissCatchSpecies(), false);
  });

  await t.test('a closed barbel and a short measurement are advisory throughout entry, save and edit', async () => {
    const { createWaterDirectory } = await import('../app/src/main/assets/water-directory.js');
    const waterDirectory = createWaterDirectory(pack, json('czech-waters.json'));
    const outing = { ...trip, id: 'advisory-trip', day: '2026-12-10', waterId: '401001' };
    await Journal.saveTrip(outing);
    const written = [];
    async function open(catchId) {
      current?.dispose?.();
      current = { active: () => true, route: { id: outing.id, catchId } };
      await catchForm({ view: current, nav: { journalAfterWrite: (id) => written.push(id) }, pack, waterDirectory });
    }
    const length = (value) => {
      by('catch-length').value = value;
      by('catch-length').dispatchEvent(new Event('input', { bubbles: true }));
    };
    await open();
    type('Barbus barbus');
    choose('Barbus barbus');
    assert.equal(by('catch-rules').open, false);
    assert.ok(visible(by('catch-season-warning')));
    assert.equal(by('catch-season-warning').textContent, label('seasons.closed_season'));
    assert.equal(by('catch-size-warning').hidden, true);
    for (const value of ['39,9', '40', '', '10']) {
      by('catch-length').focus();
      length(value);
      assert.equal(document.activeElement, by('catch-length'));
      assert.ok(visible(by('catch-season-warning')));
      assert.equal(visible(by('catch-size-warning')), ['39,9', '10'].includes(value));
    }
    assert.match(by('catch-size-warning').textContent, /10 cm.*40 cm/);
    assert.equal(by('catch-length').hasAttribute('aria-invalid'), false);
    assert.equal(by('form').checkValidity(), true);
    by('catch-rules').open = true;
    by('catch-rules').dispatchEvent(new Event('toggle'));
    const waterRules = by('catch-rule-body').textContent;
    const sizeWarning = by('catch-size-warning').textContent;
    for (const country of ['AT', 'PL', '', 'AT']) {
      scope(country);
      assert.equal(by('catch-country-scope').value, country);
      assert.equal(by('fish').value, 'Barbus barbus');
      assert.equal(by('catch-rule-body').textContent, waterRules, 'Rules must still describe the Czech water');
      assert.equal(by('catch-season-warning').textContent, label('seasons.closed_season'));
      assert.equal(by('catch-size-warning').textContent, sizeWarning);
      current.refreshWaters(waterDirectory);
      assert.equal(by('catch-country-scope').value, country, 'Atlas refresh must preserve an explicit search scope');
      assert.equal(by('catch-rule-body').textContent, waterRules);
    }
    await by('form').onsubmit(new Event('submit', { cancelable: true }));
    assert.deepEqual(written, [outing.id]);
    assert.deepEqual(await Journal.trip(outing.id), outing, 'A search scope must never change the saved trip country or water');
    const [saved] = await Journal.catches(outing.id);
    assert.equal(saved.speciesId, 'barbel');
    assert.equal(saved.lengthMm, 100);
    await open(saved.id);
    assert.equal(by('catch-country-scope').value, 'CZ');
    assert.ok(visible(by('catch-season-warning')) && visible(by('catch-size-warning')));

    // Updating or withdrawing a dated water rule must also update a draft already on screen.
    const site = waterDirectory.byId.get(outing.waterId);
    const datedWater = { ...pack.waters[0], risSince: outing.day, datedRules: {
      barbel: [{ from: outing.day, until: outing.day, closed: false, minCm: 45, maxCm: 80 }],
    } };
    const updated = { ...pack, waters: [datedWater] };
    const refresh = (editionPack, entries) => current.refreshWaters({
      byId: new Map([[site.id, site]]),
      ruleEdition: { pack: editionPack, rules: { ...directory.rules, entries } },
    });
    refresh(updated, []);
    assert.equal(by('catch-season-warning').hidden, true);
    assert.match(by('catch-size-warning').textContent, /45 cm/);
    length('80');
    assert.equal(by('catch-size-warning').hidden, true);
    length('80,1');
    assert.match(by('catch-size-warning').textContent, /80,1 cm.*80 cm/);
    const strict = { country: 'CZ', scope: 'czall', species: ['Barbus barbus'], source: 'cz11', overCm: 50 };
    refresh({ ...pack, waters: [] }, [strict]);
    length('50');
    assert.match(by('catch-size-warning').textContent, /50 cm/);
    length('50,1');
    assert.equal(by('catch-size-warning').hidden, true);
    refresh({ ...pack, waters: [] }, [{ ...strict, validUntil: '2026-12-09' }]);
    length('10');
    assert.equal(by('catch-size-warning').hidden, true);

    current.refreshWaters({
      byId: new Map([[site.id, { ...site, speciesRules: {
        [outing.day]: { 'Barbus barbus': { closed: true, minCm: 57 } },
      } }]]),
      ruleEdition: { pack: { ...pack, waters: [] }, rules: { ...directory.rules, entries: [] } },
    });
    assert.ok(visible(by('catch-season-warning')));
    assert.match(by('catch-size-warning').textContent, /57 cm/);
    current.refreshWaters(waterDirectory);
    type('Barbus barbus');
    assert.equal(by('catch-season-warning').hidden, true);
    assert.equal(by('catch-size-warning').hidden, true);
    choose('manual');
    assert.equal(by('catch-season-warning').hidden, true);
    assert.equal(by('catch-size-warning').hidden, true);
    type('Barbus barbus');
    choose('Barbus barbus');
    current.refreshWaters({ byId: new Map() });
    assert.equal(by('catch-season-warning').hidden, true);
    assert.equal(by('catch-size-warning').hidden, true);
  });

  await t.test('the real form rejects uncommitted names and creates and edits the exact chosen journal record', async () => {
    current?.dispose?.();
    await Journal.saveTrip(trip);
    const written = [];
    async function open(catchId) {
      current?.dispose?.();
      current = { active: () => true, route: { id: trip.id, ...(catchId ? { catchId } : {}) } };
      await catchForm({
        view: current,
        nav: { journalAfterWrite: (id) => written.push(id) },
        pack,
        waterDirectory: { byId: new Map() },
      });
    }
    const submit = () => by('form').onsubmit(new Event('submit', { cancelable: true }));
    await open();
    type('okoun');
    by('catch-length').value = '64,5';
    await submit();
    assert.equal(written.length, 0);
    assert.deepEqual(await Journal.catches(trip.id), []);
    choose('Perca fluviatilis');
    await submit();
    assert.deepEqual(written, [trip.id]);
    let [record] = await Journal.catches(trip.id);
    assert.equal(record.speciesId, 'Perca fluviatilis');
    assert.equal(record.speciesName, directory.names.get('Perca fluviatilis').label);
    assert.equal(record.lengthMm, 645);
    const originalId = record.id;
    await open(originalId);
    by('bait').value = 'Preserve the saved species while editing bait';
    await submit();
    [record] = await Journal.catches(trip.id);
    assert.equal(record.id, originalId);
    assert.equal(record.speciesId, 'Perca fluviatilis');
    assert.equal(record.speciesName, directory.names.get('Perca fluviatilis').label);
    await open(originalId);
    type('stika');
    choose('Esox lucius');
    await submit();
    const saved = await Journal.catches(trip.id);
    assert.equal(saved.length, 1);
    assert.equal(saved[0].id, originalId);
    assert.equal(saved[0].speciesId, 'pike');
    assert.equal(saved[0].lengthMm, 645);
    assert.equal(written.length, 3);
  });
});
