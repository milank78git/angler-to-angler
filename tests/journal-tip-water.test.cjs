const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { setImmediate: nextTurn } = require('node:timers/promises');
const { JSDOM } = require('jsdom');
const { IDBFactory, IDBKeyRange } = require('fake-indexeddb');

test('journal tips retain the selected water through the real editor and publication preview', async (t) => {
  const assets = path.resolve(__dirname, '../app/src/main/assets');
  const json = (name) => JSON.parse(fs.readFileSync(path.join(assets, name), 'utf8'));
  const dom = new JSDOM(fs.readFileSync(path.join(assets, 'index.html'), 'utf8'), {
    url: 'https://journal.test/',
  });
  const { window } = dom;
  const calls = [];
  let savedOffer;
  window.Device = {
    localeTag: () => 'en',
    profileRequest(id, operation, body) {
      const args = JSON.parse(body);
      calls.push({ operation, args });
      assert.ok(['market_detail', 'market_publish'].includes(operation), operation);
      queueMicrotask(() => window.profileReply(id, 200, operation === 'market_detail' ? savedOffer : {}));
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
  // Only native dialog presentation and timers are adapted; renderers, navigation and IDB are real.
  window.HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  window.HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  t.after(() => window.close());
  const { loadDictionary } = await import('../app/src/main/assets/i18n.js');
  await loadDictionary();
  const { Journal } = await import('../app/src/main/assets/journal.js');
  const { tripScreen } = await import('../app/src/main/assets/trips.js');
  const { marketEditor } = await import('../app/src/main/assets/market.js');
  const { Navigation } = await import('../app/src/main/assets/navigation.js');
  const pack = json('catalog.json');
  const pilot = { ...pack.waters[0], key: 'CZ:' + pack.waters[0].id, country: 'CZ', zone: 'Europe/Prague' };
  const imported = {
    id: 'DE:fixture:42',
    key: 'DE:fixture:42',
    country: 'DE',
    zone: 'Europe/Berlin',
    name: 'Imported lake',
    number: '42',
  };
  const other = {
    id: 'FR:fixture:19',
    key: 'FR:fixture:19',
    country: 'FR',
    zone: 'Europe/Paris',
    name: 'Another river',
    number: '19',
  };
  const waters = [
    pilot,
    other,
    ...Array.from({ length: 61 }, (_, i) => ({
      id: 'filler-' + i,
      key: 'CZ:filler-' + i,
      country: 'CZ',
      zone: 'Europe/Prague',
      name: 'Other water ' + i,
    })),
    imported,
  ];
  const waterDirectory = {
    waters,
    byId: new Map(waters.map((w) => [w.id, w])),
    byKey: new Map(waters.map((w) => [w.key, w])),
  };
  const by = (id) => document.getElementById(id);
  const day = '2024-06-17';
  let rendering = Promise.resolve();
  const nav = new Navigation(
    (view) => {
      const renderer = { trip: tripScreen, marketEditor }[view.route.page];
      assert.ok(renderer, 'Unexpected destination: ' + view.route.page);
      rendering = renderer({ view, nav, pack, waterDirectory });
      return rendering;
    },
    async () => true,
  );
  nav.area = 'trips';

  async function openTrip(trip) {
    await Journal.saveTrip(trip);
    nav.stacks.set('trips', [{ page: 'trips' }]);
    nav.open('trip', { id: trip.id });
    await rendering;
    assert.equal(document.querySelector('#screen h1').textContent, trip.waterName);
    by('offer-technique').click();
    await rendering;
    assert.equal(nav.current.route.page, 'marketEditor');
    assert.equal(by('offer-day').value, trip.day);
    assert.equal(by('offer-title').value, '');
    assert.equal(by('offer-technique').value, '');
    assert.equal(by('offer-species').value, '');
    assert.equal(by('offer-water').disabled, false);
  }

  function tripAt(water, id = water.id) {
    return {
      id: 'trip-' + id,
      waterId: water.id,
      country: water.country,
      waterName: water.name,
      zone: water.zone,
      day,
      notes: 'Private trip notes',
      created: 1,
    };
  }

  for (const [name, water] of [
    ['pilot short ID', pilot],
    ['qualified imported ID beyond the first picker page', imported],
  ]) {
    await t.test(name + ' selects the exact catalogue water', async () => {
      const trip = tripAt(water);
      await Journal.saveTrip(trip);
      await Journal.saveCatch({
        id: 'catch-' + trip.id,
        tripId: trip.id,
        created: 1,
        speciesId: 'pike',
        bait: 'Private bait',
        technique: 'Private catch technique',
        position: { lat: 49.12345, lon: 14.54321, kind: 'strike' },
      });
      calls.length = 0;
      await openTrip(trip);
      assert.equal(by('offer-water').value, water.key);
      assert.ok(by('offer-water').selectedOptions[0].textContent.includes(water.name));
      assert.equal(
        document.querySelector('#screen h1').textContent,
        json('strings-en.json')['common.offer_a_technique'],
      );
      assert.equal(by('screen').textContent.includes('Private'), false);
      assert.equal(JSON.stringify(nav.current.route).includes('49.12345'), false);
      assert.deepEqual(calls, [], 'Opening a new offer must not publish or read journal content remotely');
    });
  }

  for (const [name, fields] of [
    ['private water with the same name as a catalogue water', { waterId: null, country: null }],
    ['water removed from the directory', { waterId: 'missing-water', country: 'CZ' }],
    ['unrelated water ID from another country', { waterId: pilot.id, country: 'DE' }],
  ]) {
    await t.test(name + ' stays optional without guessing an identity', async () => {
      await openTrip({ ...tripAt(pilot, name), ...fields });
      assert.equal(by('offer-water').value, '');
      assert.equal(by('offer-water').required, false);
    });
  }

  for (const mode of ['retain', 'change', 'omit']) {
    await t.test(mode + ' the prefilled water in the reviewed publication', async () => {
      const trip = tripAt(pilot, mode);
      calls.length = 0;
      await openTrip(trip);
      assert.equal(by('offer-water').value, pilot.key);
      const water = mode === 'change' ? other : mode === 'omit' ? null : pilot;
      if (mode !== 'retain') {
        by('offer-water').value = water?.key || '';
        by('offer-water').dispatchEvent(new Event('change', { bubbles: true }));
      }
      for (const [id, value] of [
        ['title', 'The evening drift'],
        ['species', 'Esox lucius'],
        ['technique', 'Work the bank slowly at dusk.'],
      ]) {
        by('offer-' + id).value = value;
        by('offer-' + id).dispatchEvent(new Event('input', { bubbles: true }));
      }
      by('market-form').requestSubmit();
      assert.equal(by('confirmation').open, true);
      const preview = by('confirmation-message').textContent;
      assert.equal(preview.includes(pilot.name), mode === 'retain');
      assert.equal(preview.includes(other.name), mode === 'change');
      assert.equal(calls.length, 0, 'The preview must not publish before confirmation');
      by('confirmation-cancel').click();
      await nextTurn();
      assert.equal(by('offer-water').value, water?.key || '');
      assert.equal(by('offer-day').value, day);
      assert.equal(calls.length, 0);
      by('market-form').requestSubmit();
      by('confirmation-accept').click();
      await nextTurn();
      await rendering;
      assert.equal(calls.length, 1);
      assert.equal(calls[0].operation, 'market_publish');
      assert.deepEqual(calls[0].args.draft, {
        title: 'The evening drift',
        species: 'Esox lucius',
        day,
        timeZone: water?.zone || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
        access: 'shore',
        water: water?.key || null,
        price: 10,
        limit: null,
        technique: 'Work the bank slowly at dusk.',
      });
      assert.equal(nav.current.route.page, 'trip');
      assert.equal(
        (await Journal.trip(trip.id)).waterId,
        pilot.id,
        'Changing the offer must not change the diary trip',
      );
    });
  }

  await t.test('generic creation stays empty and editing retains the saved offer water and day', async () => {
    nav.stacks.set('trips', [{ page: 'trips' }]);
    nav.open('marketEditor');
    await rendering;
    assert.equal(by('offer-water').value, '');
    savedOffer = {
      id: 'saved-offer',
      mine: true,
      water: imported.key,
      day: '2023-05-06',
      title: 'Saved title',
      species: 'Esox lucius',
      technique: 'Saved fishing tip text',
      access: 'boat',
      price: 12,
      sold: 0,
      revision: 2,
    };
    nav.open('marketEditor', { id: savedOffer.id, water: pilot.key, day });
    await rendering;
    assert.equal(by('offer-water').value, imported.key);
    assert.equal(by('offer-day').value, savedOffer.day);
    assert.equal(by('offer-technique').value, savedOffer.technique);
  });
});
