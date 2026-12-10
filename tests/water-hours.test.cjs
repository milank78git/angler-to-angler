const test = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { setImmediate: nextTurn } = require('node:timers/promises');
const day = '2026-03-29';
const period = { platny: true, datumOd: day, datumDo: day, jeZakazano: false, hodOd: '04:00', hodDo: '24:00' };

test('only the hours published for the particular RIS water and Prague day appear', async (t) => {
  const { window } = new JSDOM('<main id="screen"></main>', { pretendToBeVisual: true });
  Object.assign(globalThis, { window, document: window.document, Device: { localeTag: () => 'cs' } });
  const read = (file) => JSON.parse(readFileSync(join(__dirname, '../app/src/main/assets', file)));
  globalThis.fetch = async (file) => ({ ok: true, json: () => read(file) });
  const { loadDictionary } = await import('../app/src/main/assets/i18n.js');
  const { createWaterDirectory } = await import('../app/src/main/assets/water-directory.js');
  const { attachFishingHours, risHours } = await import('../app/src/main/assets/water-hours.js');
  await loadDictionary();
  t.after(() => window.close());

  await t.test('preserves all intervals and qualifications and respects closures and validity boundaries', () => {
    const data = (rows, extra) => ({ denniDobaLovu: rows, ...extra });
    const first = { ...period, hodDo: '09:00' };
    const second = { ...period, hodOd: '17:00', poznamka: 'Main channel only' };
    assert.equal(risHours(data([first, second, first]), day), '04:00–09:00, 17:00–24:00 (Main channel only)');
    assert.equal(risHours(data([period]), '2026-03-28'), '');
    assert.equal(risHours(data([period]), '2026-03-30'), '');
    for (const invalid of [{ hodOd: '24:00' }, { hodDo: '24:01' }, { hodOd: ['05:30'] }, { jeZakazano: true },
      { datumOd: '2026-02-31' }, { platny: null }]) {
      assert.equal(risHours(data([first, { ...period, ...invalid }]), day), '');
    }
    for (const conditions of [null, {}, data([]), data([period], { kratkodobeHajeni: [{ platny: true }] }),
      data([period], { podminkaLovu: [{ platny: true, jeZakazano: true, druhPodminkyLovu: { id: 8 } }] })]) {
      assert.equal(risHours(conditions, day), '');
    }
    assert.equal(risHours(data([period], { kratkodobeHajeni: [{ platny: false }] }), day), '04:00–24:00');
  });

  await t.test('discards late replies, retries after reconnect and changes dates at Prague midnight', async (t) => {
    t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.parse('2026-03-28T22:59:59Z') });
    const atlas = createWaterDirectory(read('catalog.json'), read('czech-waters.json'));
    const requests = [];
    globalThis.fetch = (url, opts) => new Promise((resolve, reject) => {
      requests.push({ query: new URL(url, 'https://journal.invalid/').searchParams, opts, resolve, reject });
    });
    let view;
    const mount = (water) => {
      view?.dispose();
      const host = document.createElement('p');
      host.hidden = true;
      const next = { active: () => view === next, dispose() {} };
      view = next;
      attachFishingHours(host, water, view);
      return host;
    };
    t.after(() => view.dispose());
    const reply = (index, rows) => requests[index].resolve({ ok: true, json: () => ({ denniDobaLovu: rows }) });
    const pilot = mount(atlas.byId.get('401001'));
    assert.equal(requests[0].query.get('sid'), '4615401');
    assert.equal(requests[0].query.get('day'), '2026-03-28');
    const water = mount(atlas.byKey.get('CZ:CRS:4615396'));
    assert.equal(requests[1].query.get('sid'), '4615396');
    assert.equal(requests[0].opts.signal.aborted, true);
    const previous = { ...period, datumOd: '2026-03-28', datumDo: '2026-03-28', hodDo: '18:00' };
    reply(0, [previous]);
    reply(1, [previous]);
    await nextTurn();
    assert.equal(pilot.textContent, '');
    assert.equal(water.hidden, false);
    assert.ok(water.textContent.includes(read('strings-cs.json')['waters.fishing_hours']));
    assert.match(water.textContent, /04:00–18:00/);
    t.mock.timers.tick(1000);
    assert.equal(requests[2].query.get('day'), day);
    assert.equal(water.textContent, '');
    assert.equal(water.hidden, true);
    requests[2].reject(new Error('offline'));
    await nextTurn();
    assert.equal(water.hidden, true);
    window.dispatchEvent(new window.Event('online'));
    reply(3, [period]);
    await nextTurn();
    assert.match(water.textContent, /04:00–24:00/);
    mount(atlas.byId.get('401009'));
    assert.equal(requests[4].query.get('sid'), '4615408');
    const unsupported = mount(atlas.byKey.get('CZ:MRS:1'));
    assert.equal(requests.length, 5);
    assert.equal(unsupported.hidden, true);
    assert.equal(unsupported.textContent, '');
    mount({ country: 'SK', provider: 'CRS', key: 'CZ:401001' });
    window.dispatchEvent(new window.Event('online'));
    assert.equal(requests.length, 5);
  });
});
