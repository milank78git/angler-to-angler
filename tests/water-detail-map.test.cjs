const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const { IDBFactory, IDBKeyRange } = require('fake-indexeddb');
const { setTimeout: delay } = require('node:timers/promises');

test('water details use the published extent and keep the map usable when terrain is unavailable', async (t) => {
  const assets = path.join(__dirname, '../app/src/main/assets');
  const read = (file) => fs.readFileSync(path.join(assets, file), 'utf8');
  const { window } = new JSDOM(read('index.html'), { url: 'https://journal.test/' });
  const targets = [];
  const Device = {
    subjectId: () => 'detail-test',
    groupSharingOnly: () => true,
    localeTag: () => 'en',
    navigate: (...coords) => targets.push(coords),
    findWater: (name) => targets.push(name),
  };
  Object.assign(globalThis, {
    window,
    Device,
    document: window.document,
    Event: window.Event,
    Image: window.Image,
    localStorage: window.localStorage,
    indexedDB: new IDBFactory(),
    IDBKeyRange,
    ResizeObserver: class {
      observe() {}
      disconnect() {}
    },
    cancelAnimationFrame() {},
    fetch: async (name) => ({ ok: true, json: () => JSON.parse(read(name)) }),
  });
  window.Device = Device;
  const { loadDictionary } = await import('../app/src/main/assets/i18n.js');
  const { waterScreen } = await import('../app/src/main/assets/waters.js');
  await loadDictionary();
  const by = (id) => document.getElementById(id);
  const pin = (kind) => document.querySelector('#map-markers .' + kind);
  const tile = () => document.querySelector('#map-tiles image');
  const pilot = { ...JSON.parse(read('catalog.json')).waters[1], id: 'test-section', name: 'Test section' };
  const course = [pilot.bounds[0], pilot.danger, pilot.bounds[1]];
  const pack = { id: 'test', country: 'CZ', label: { message: 'atlas.title' }, waters: [pilot] };
  let view;
  async function mount(record, geography = async () => ({})) {
    view?.dispose();
    const site = { key: 'CZ:' + record.id, country: 'CZ', area: 'Test region', ...record };
    const next = { route: { id: site.id }, active: () => view === next, dispose() {} };
    view = next;
    waterScreen({
      view,
      pack,
      rivers: { [pilot.id]: [course] },
      nav: { back() {}, open() {} },
      waterDirectory: { byId: new Map([[site.id, site]]), geography, waters: [site] },
    });
    for (let i = 0; i < 80 && (!by('atlas-map-open') || by('water-photo-file').disabled); i++) await delay(5);
    assert.ok(by('atlas-map-open'));
    return site;
  }
  t.after(() => {
    view?.dispose();
    window.close();
  });

  await t.test(
    'pilot landmarks remain inside the fitted view and navigate to the published access',
    async () => {
      localStorage.setItem('atlas.topographic', 'off');
      await mount({ ...pilot, mapped: true }, async () => {
        throw Error('unavailable edition');
      });
      const pins = [...document.querySelectorAll('#map-markers g')];
      assert.deepEqual(
        pins.map((el) => el.textContent),
        ['1', '2', '!', 'A'],
      );
      assert.equal(document.querySelectorAll('#atlas-map .legend li').length, 4);
      assert.ok(document.querySelector('#map-shapes path').getAttribute('d').includes('L'));
      assert.ok(by('atlas-map').textContent.includes('ODbL'));
      for (const mark of pins) {
        const [x, y] = mark.getAttribute('transform').slice(10, -1).split(' ').map(Number);
        assert.ok(x > 10 && x < 310 && y > 10 && y < 290, mark.textContent);
      }
      const original = pin('access').getAttribute('transform');
      by('zoom-in').click();
      assert.notEqual(pin('access').getAttribute('transform'), original);
      by('map-fit').click();
      assert.equal(pin('access').getAttribute('transform'), original);
      by('atlas-map-open').click();
      assert.deepEqual(targets.at(-1), [...pilot.access.pt].reverse());
      await delay(145);
      assert.equal(tile(), null);
    },
  );

  await t.test(
    'one published point aligns with its terrain tile and retry and offline mode preserve it',
    async () => {
      const [lon, lat] = [14.42, 50.08];
      await mount({ id: 'point', name: 'Access only', access: { pt: [lon, lat] } });
      const locator = document.querySelector('.water-map-context');
      assert.equal(locator.hidden, false);
      assert.equal(document.querySelector('#map-shapes path'), null);
      by('map-online').click();
      await delay(155);
      assert.equal(document.querySelectorAll('#water-photo img').length, 1);
      // XYZ z14 is the local point-only fit. Its published coordinate must land at the viewport centre.
      const n = 2 ** 14,
        px = (n * (lon + 180)) / 360;
      const py = (n * (1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI)) / 2;
      const suffix = '/14/' + Math.floor(px) + '/' + Math.floor(py) + '.png';
      const center = document.querySelector('#map-tiles image[href$="' + suffix + '"]');
      assert.ok(center);
      assert.ok(Math.abs(+center.getAttribute('x') + (px % 1) * 256 - 160) < 0.001);
      assert.ok(Math.abs(+center.getAttribute('y') + (py % 1) * 256 - 150) < 0.001);
      assert.equal(pin('access').getAttribute('transform'), 'translate(160 150)');
      assert.equal(locator.hidden, true);
      center.dispatchEvent(new Event('error'));
      assert.equal(by('map-tile-error').hidden, false);
      assert.equal(locator.hidden, false);
      assert.ok(pin('access'));
      by('map-retry').click();
      await delay(155);
      assert.ok(tile());
      assert.notEqual(document.querySelector('#map-tiles image[href$="' + suffix + '"]'), center);
      assert.equal(by('map-tile-error').hidden, true);
      by('map-online').click();
      assert.equal(tile(), null);
      assert.equal(document.querySelector('#water-photo img'), null);
      assert.equal(locator.hidden, false);
    },
  );

  await t.test(
    'multipart shapes retain islands at a wide fit and no location keeps name search',
    async () => {
      const ring = (x, y, size) => [
        [x, y],
        [x + size, y],
        [x + size, y + size],
        [x, y + size],
        [x, y],
      ];
      const polygons = [[ring(12, 48, 1), ring(12.2, 48.2, 0.2)], [ring(16, 51, 0.5)]];
      await mount({ id: 'lake', name: 'Lake group', mapped: true }, async () => ({ 'CZ:lake': polygons }));
      assert.ok(view.route.camera.level < 10);
      assert.equal(
        (document.querySelector('#map-shapes path').getAttribute('d').match(/Z/g) || []).length,
        3,
      );
      assert.ok(by('water-detail-map').classList.contains('water-area'));
      by('map-online').click();
      const oldTiles = by('map-tiles');
      await mount({ id: 'unknown', name: 'Unlocated' });
      await delay(155);
      assert.equal(oldTiles.childElementCount, 0);
      assert.equal(by('world-map'), null);
      by('atlas-map-open').click();
      assert.equal(targets.at(-1), 'Unlocated, Test region, CZ');
    },
  );
});
