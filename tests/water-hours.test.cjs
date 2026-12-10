const test = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const read = (file) => JSON.parse(readFileSync(join(__dirname, '../app/src/main/assets', file)));

test('water details use the installed edition offline and change at Prague midnight', async (t) => {
  const { window } = new JSDOM('<main id="screen"></main>', { pretendToBeVisual: true });
  Object.assign(globalThis, { window, document: window.document, Device: { localeTag: () => 'cs' } });
  globalThis.fetch = async (file) => ({ ok: true, json: () => read(file) });
  const { loadDictionary } = await import('../app/src/main/assets/i18n.js');
  const { createWaterDirectory } = await import('../app/src/main/assets/water-directory.js');
  const { attachFishingHours } = await import('../app/src/main/assets/water-hours.js');
  await loadDictionary();
  let requests = 0;
  globalThis.fetch = () => { requests++; throw Error('offline'); };
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.parse('2026-03-28T22:59:59Z') });
  const pack = read('catalog.json');
  const data = read('czech-waters.json');
  const calendar = {
    asOf: '2026-03-28',
    byWater: {
      'CZ:401001': {
        '2026-03-28': [['06:00', '18:00']],
        '2026-03-29': [['05:00', '10:00'], ['17:00', '24:00', 'Main channel only']],
      },
      'CZ:CRS:4615396': { '2026-03-29': [['00:00', '24:00']] },
    },
  };
  const directory = createWaterDirectory(pack, { ...data, fishingHours: calendar });
  let view;
  function show(site) {
    view?.dispose();
    const host = document.createElement('p');
    host.hidden = true;
    const next = { active: () => view === next, dispose() {} };
    view = next;
    attachFishingHours(host, site, view);
    return host;
  }
  t.after(() => { view.dispose(); window.close(); });
  const pilot = show(directory.byId.get('401001'));
  assert.equal(pilot.hidden, false);
  assert.ok(pilot.textContent.includes(read('strings-cs.json')['waters.fishing_hours']));
  assert.match(pilot.textContent, /06:00–18:00/);
  t.mock.timers.tick(1000);
  assert.match(pilot.textContent, /05:00–10:00, 17:00–24:00 \(Main channel only\)/);
  assert.doesNotMatch(pilot.textContent, /06:00/);
  const ordinary = directory.byKey.get('CZ:CRS:4615396');
  const row = show(ordinary);
  assert.match(row.textContent, /00:00–24:00/);
  // A resumed WebView can skip the midnight timer over the spring DST change.
  t.mock.timers.setTime(Date.parse('2026-03-29T22:00:00Z'));
  document.dispatchEvent(new window.Event('visibilitychange'));
  assert.equal(row.hidden, true);
  assert.equal(row.textContent, '');

  const { fishingHours, ...legacy } = data;
  for (const site of [
    createWaterDirectory(pack, legacy).byId.get('401001'),
    directory.byId.get('401009'),
    directory.byKey.get('CZ:MRS:1'),
    { ...ordinary, fishingHours: { '2026-03-30': [['04:00','24:00'],null] } },
    { ...ordinary, fishingHours: { '2026-03-30': [['17:00','29:99']] } },
  ]) {
    const hidden = show(site);
    assert.equal(hidden.hidden, true);
    assert.equal(hidden.textContent, '');
  }
  assert.equal(requests, 0);
});
