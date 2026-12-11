import assert from 'node:assert/strict';
import { catchForm } from '../../app/src/main/assets/catch-form.js';
import { Journal } from '../../app/src/main/assets/journal.js';

// Drive the installed submit handler through the localized form and examine the record committed to IndexedDB.
export async function run({ check, words, json, locale }) {
  const pack = json('catalog.json'),
    trip = { id: 'trip', waterId: 'water', country: 'CZ', day: '2028-02-29' };
  await Journal.saveTrip(trip);
  const view = { active: () => true, route: { id: trip.id } };
  let activeView = view;
  const written = [];
  await catchForm({
    view,
    nav: { journalAfterWrite: (id) => written.push(id) },
    pack,
    waterDirectory: { byId: new Map() },
  });
  const field = (id) => document.getElementById(id);
  const submit = () => field('form').onsubmit(new Event('submit', { cancelable: true }));
  assert.equal(document.querySelector('#screen h1').textContent, words('catch_form.new_catch'));
  // A returned camera image remains the current choice until Android finishes its evidence fix.
  window.dispatchEvent(new Event('camera-locating'));
  assert.equal(field('capture-state').textContent, words('atlas.locating'));
  for (const id of ['camera-photo', 'photo'])
    assert.equal(field(id).dispatchEvent(new Event('click', { cancelable: true })), false);
  await submit();
  assert.equal(written.length, 0);
  window.dispatchEvent(new Event('camera-ready'));
  assert.equal(field('camera-photo').dispatchEvent(new Event('click', { cancelable: true })), true);
  const lengths = [
    ['', null],
    ['0,05', 1],
    ['64.54', 645],
    ['+64,55', 646],
    ['100', 1000],
  ];
  const coordinates = [
    ['', '', null],
    ['0', '0', [0, 0]],
    ['-90', '-180', [-90, -180]],
    ['+90', '180', [90, 180]],
    ['-.75', '14,25', [-0.75, 14.25]],
  ];
  function choose(species, query = species === 'manual' ? '  Local name  ' : species) {
    field('catch-search').value = query;
    field('catch-search').dispatchEvent(new Event('input', { bubbles: true }));
    const suggestion = [...field('catch-suggestions').children].find(
      (option) => option.dataset.key === species,
    );
    assert.ok(suggestion, 'Missing species suggestion for ' + species);
    suggestion.click();
    assert.equal(field('catch-search').checkValidity(), true);
  }
  function enterLength(value) {
    field('catch-length').value = value;
    field('catch-length').dispatchEvent(new Event('input', { bubbles: true }));
  }
  function feedback(message, maximum = null) {
    const output = field('catch-length-feedback');
    assert.equal(output.hidden, false);
    assert.equal(field('catch-length').getAttribute('aria-describedby'), output.id);
    if (maximum == null) assert.equal(output.textContent, words(message));
    else {
      const [prefix, suffix] = words(message).split('{max}');
      assert.ok(output.textContent.startsWith(prefix));
      assert.ok(output.textContent.endsWith(suffix));
      const number = output.textContent.slice(prefix.length, output.textContent.length - suffix.length);
      assert.equal(number.replace(/\D/g, ''), String(maximum));
    }
  }
  try {
    await check('rules/live-species-and-water-closures', () => {
      const row = { country: 'CZ', scope: 'cztrout', source: 'fixture', species: ['Esox lucius'] };
      const rules = {
        sources: { fixture: { checked: '2028-01-01', reviewBy: trip.day } },
        entries: [
          { ...row, closed: ['02-29', '03-01'], minCm: 45 },
          { ...row, species: [], allFreshwater: true, closed: ['12-01', '02-29'] },
        ],
      };
      const site = { id: trip.waterId, country: trip.country, trout: true };
      view.refreshWaters({ byId: new Map([[site.id, site]]), ruleEdition: { pack, rules } });
      choose('Esox lucius');
      const season = field('catch-season-warning');
      const size = field('catch-size-warning');
      assert.equal(field('catch-rules').open, false);
      assert.equal(season.hidden, false);
      assert.ok(season.textContent.includes(words('seasons.closed_season')));
      assert.ok(season.textContent.includes(words('seasons.fishing_is_prohibited_in_this_section')));
      enterLength('10');
      assert.equal(size.hidden, false);
      assert.ok(size.textContent.includes(words('catch_form.outside_retention_size').replace('{length}', '10')));
      assert.ok(size.textContent.includes(words('fish_catalogue.minimum_size')));
      assert.match(size.textContent, /45 cm/);
      assert.equal(field('catch-length').getAttribute('aria-describedby'), size.id);
      const expectedSeason = season.textContent, expectedSize = size.textContent;
      for (const country of ['AT', 'PL', '', 'CZ']) {
        const scope = field('catch-country-scope');
        scope.value = country;
        scope.dispatchEvent(new Event('change', { bubbles: true }));
        assert.equal(scope.value, country);
        assert.equal(field('fish').value, 'Esox lucius');
        assert.equal(season.textContent, expectedSeason);
        assert.equal(size.textContent, expectedSize);
      }
      choose('Cyprinus carpio');
      assert.equal(season.textContent, words('seasons.fishing_is_prohibited_in_this_section'));
      assert.equal(size.hidden, true);
      enterLength('');
      view.refreshWaters({ byId: new Map() });
      assert.equal(season.hidden, true);
    });
    await check('search/localized-eu-country-options', () => {
      const scope = field('catch-country-scope');
      const codes = 'AT BE BG CY CZ DE DK EE ES FI FR GR HR HU IE IT LT LU LV MT NL PL PT RO SE SI SK'.split(' ');
      const options = [...scope.options];
      assert.deepEqual(options.map((option) => option.value).sort(), ['', ...codes].sort());
      assert.equal(scope.value, trip.country);
      assert.equal(options[0].text, words('fish_catalogue.all_of_europe'));
      const names = new Intl.DisplayNames([locale], { type: 'region' });
      for (const code of codes) assert.equal(options.find((option) => option.value === code).text, names.of(code));
      const labels = options.slice(1).map((option) => option.text);
      assert.deepEqual(labels, [...labels].sort((a, b) => a.localeCompare(b, locale)));
    });
    await check('search/packaged-common-name', async () => {
      const latin = 'Coryphaena hippurus';
      const name = locale === 'mt' ? 'Lampuki' : json(`fish-names-${locale}.json`)[latin] || latin;
      const scope = field('catch-country-scope');
      scope.value = '';
      scope.dispatchEvent(new Event('change'));
      choose(latin, name);
      assert.equal(field('fish').value, latin);
      if (locale === 'mt') assert.equal(field('catch-search').value, 'Lampuki · ' + latin);
      await submit();
      const [saved] = await Journal.catches(trip.id);
      assert.equal(saved.speciesId, latin);
      if (locale === 'mt') assert.equal(saved.speciesName, 'Lampuki');
      await Journal.removeCatch(trip.id, saved.id);
      scope.value = trip.country;
      scope.dispatchEvent(new Event('change'));
    });
    for (const species of ['manual', 'Esox lucius', 'Cyprinus carpio']) {
      for (const [length, mm] of lengths)
        for (const [lat, lon, point] of coordinates) {
          for (const kind of point ? ['stand', 'strike'] : ['stand']) {
            await check(`save/${species}/${JSON.stringify([length, lat, lon, kind])}`, async () => {
              choose(species);
              field('catch-length').value = length;
              field('lat').value = lat;
              field('lon').value = lon;
              field('kind').value = kind;
              const before = written.length;
              await submit();
              assert.deepEqual(written.slice(before), [trip.id]);
              const [record] = await Journal.catches(trip.id);
              assert.equal(record.tripId, trip.id);
              assert.equal(record.lengthMm, mm);
              assert.equal(
                record.speciesId,
                species === 'manual' ? null : species === 'Esox lucius' ? 'pike' : species,
              );
              if (species === 'manual') assert.equal(record.speciesName, 'Local name');
              if (point)
                assert.deepEqual(
                  [record.position.lat, record.position.lon, record.position.kind, record.position.source],
                  [...point, kind, 'manual'],
                );
              else assert.equal(record.position, null);
              assert.equal(record.hasPhoto, false);
              await Journal.removeCatch(trip.id, record.id);
            });
          }
        }
    }
    // Include failures in more than one field to assert which error and focus the angler receives first.
    for (const [length, lat, lon, invalid] of [
      ['0', '', '', 'catch-length'],
      ['2e2', '92', '181', 'catch-length'],
      ['2500.1', '0', '0', 'catch-length'],
      ['0.049', '0', '0', 'catch-length'],
      ['1', '', '12', 'lat'],
      ['1', '-90.1', '181', 'lat'],
      ['1', '0x10', '20', 'lat'],
      ['1', '0', '', 'lon'],
      ['1', '90', '180.1', 'lon'],
      ['1', '0', 'NaN', 'lon'],
    ])
      await check(`reject/${JSON.stringify([length, lat, lon])}`, async () => {
        choose('manual');
        field('catch-length').value = length;
        field('lat').value = lat;
        field('lon').value = lon;
        const before = written.length;
        await submit();
        assert.equal(document.activeElement, field(invalid));
        assert.deepEqual(
          [...field('form').querySelectorAll('[aria-invalid]')].map((el) => el.id),
          [invalid],
        );
        if (invalid === 'catch-length') {
          assert.equal(field('form-error').hidden, true);
          feedback(
            length === '2500.1' ? 'catch_form.length_too_large' : 'catch_form.length_invalid',
            length === '2500.1' ? 2500 : null,
          );
        } else {
          assert.equal(field(invalid).getAttribute('aria-describedby'), 'form-error');
          assert.equal(field('form-error').hidden, false);
          assert.equal(
            field('form-error').textContent,
            words('catch_form.check_both_coordinates_latitude_90_longitude_180'),
          );
        }
        assert.equal(written.length, before);
        assert.deepEqual(await Journal.catches(trip.id), []);
      });

    await check('length/manual-fallback-boundary', async () => {
      choose('manual');
      enterLength('2500');
      field('lat').value = field('lon').value = '';
      const before = written.length;
      await submit();
      assert.deepEqual(written.slice(before), [trip.id]);
      const [record] = await Journal.catches(trip.id);
      assert.equal(record.lengthMm, 25000);
      await Journal.removeCatch(trip.id, record.id);
    });

    await check('length/live-feedback-and-correction', async () => {
      choose('Thymallus thymallus');
      field('bait').focus();
      assert.equal(field('catch-length-feedback').getAttribute('role'), 'status');
      assert.equal(field('catch-length-feedback').getAttribute('aria-live'), 'polite');
      enterLength('15555');
      feedback('catch_form.length_too_large', 120);
      assert.equal(field('catch-length').getAttribute('aria-invalid'), 'true');
      assert.equal(document.activeElement, field('bait'), 'Live validation must not steal focus');
      enterLength('60');
      assert.equal(field('catch-length-feedback').hidden, true);
      assert.equal(field('catch-length').hasAttribute('aria-invalid'), false);
      enterLength('61');
      feedback('catch_form.length_unusual', 60);
      assert.equal(
        field('catch-length').hasAttribute('aria-invalid'),
        false,
        'A plausible exceptional fish is a warning',
      );
      enterLength('120');
      feedback('catch_form.length_unusual', 60);
      assert.equal(field('catch-length').hasAttribute('aria-invalid'), false);
      enterLength('120,1');
      feedback('catch_form.length_too_large', 120);
      assert.equal(field('catch-length').getAttribute('aria-invalid'), 'true');
      for (const value of ['', '35,5', '35.5', '10']) {
        enterLength(value);
        assert.equal(field('catch-length-feedback').hidden, true);
        assert.equal(field('catch-length').hasAttribute('aria-invalid'), false);
        assert.equal(field('catch-length').hasAttribute('aria-describedby'), false);
      }
    });

    await check('length/species-change-revalidates-the-current-measurement', async () => {
      choose('Silurus glanis');
      enterLength('200');
      assert.equal(field('catch-length').hasAttribute('aria-invalid'), false);
      choose('Thymallus thymallus');
      assert.equal(
        field('catch-length').value,
        '200',
        'Changing species must preserve the typed measurement',
      );
      feedback('catch_form.length_too_large', 120);
      assert.equal(field('catch-length').getAttribute('aria-invalid'), 'true');
      choose('Silurus glanis');
      assert.equal(field('catch-length').hasAttribute('aria-invalid'), false);
      assert.equal(field('catch-length-feedback').hidden, true);
      enterLength('');
    });

    for (const [length, stored] of [
      ['60', 600],
      ['61', 610],
      ['120', 1200],
      ['35,5', 355],
      ['', null],
    ])
      await check(`length/grayling-save/${JSON.stringify(length)}`, async () => {
        choose('Thymallus thymallus');
        enterLength(length);
        field('lat').value = field('lon').value = '';
        const before = written.length;
        await submit();
        assert.deepEqual(written.slice(before), [trip.id]);
        const [record] = await Journal.catches(trip.id);
        assert.equal(record.lengthMm, stored);
        assert.equal(record.speciesId, 'Thymallus thymallus');
        await Journal.removeCatch(trip.id, record.id);
      });

    for (const length of ['15555', '120.1', '120.001'])
      await check(`length/grayling-reject/${length}`, async () => {
        choose('Thymallus thymallus');
        // No input event: saving must validate even after a programmatic field change.
        field('catch-length').value = length;
        field('bait').value = 'Keep my draft';
        field('lat').value = field('lon').value = '';
        const before = written.length;
        await submit();
        feedback('catch_form.length_too_large', 120);
        assert.equal(document.activeElement, field('catch-length'));
        assert.equal(field('catch-length').value, length);
        assert.equal(field('bait').value, 'Keep my draft');
        assert.equal(written.length, before);
        assert.deepEqual(await Journal.catches(trip.id), []);
      });

    await check('length/edit-rejects-without-changing-the-catch-or-photo', async () => {
      const original = {
        id: 'editing-grayling',
        tripId: trip.id,
        speciesId: 'Thymallus thymallus',
        speciesName: 'Grayling',
        lengthMm: 350,
        bait: 'Original bait',
      };
      await Journal.saveCatch(original, new Blob(['keep this photo']));
      const saved = await Journal.catchById(original.id);
      activeView.dispose();
      activeView = { active: () => true, route: { id: trip.id, catchId: original.id } };
      await catchForm({
        view: activeView,
        nav: { journalAfterWrite: (id) => written.push(id) },
        pack,
        waterDirectory: { byId: new Map() },
      });
      assert.equal(field('catch-length').value, '35');
      assert.equal(field('catch-length-feedback').hidden, true);
      enterLength('15555');
      field('bait').value = 'Edited draft';
      const before = written.length;
      await submit();
      assert.equal(written.length, before);
      assert.deepEqual(await Journal.catchById(original.id), saved);
      assert.equal(await (await Journal.photo(original.id)).text(), 'keep this photo');
      assert.equal(field('bait').value, 'Edited draft');
      assert.equal(document.activeElement, field('catch-length'));
      enterLength('35,5');
      await submit();
      assert.deepEqual(written.slice(before), [trip.id]);
      assert.equal((await Journal.catchById(original.id)).lengthMm, 355);
      assert.equal((await Journal.catchById(original.id)).bait, 'Edited draft');
      assert.equal(await (await Journal.photo(original.id)).text(), 'keep this photo');
      await Journal.removeCatch(trip.id, original.id);
    });
  } finally {
    activeView.dispose();
  }
}
