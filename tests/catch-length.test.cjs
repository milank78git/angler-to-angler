const test = require('node:test');
const assert = require('node:assert/strict');
const { IDBFactory } = require('fake-indexeddb');
const { catchLengthBounds, validateCatchLengthMm } = require('../app/src/main/assets/fish-length.js');
const { createJournal } = require('../app/src/main/assets/journal.js');

const grayling = 'Thymallus thymallus';

test('published maximum and conservative entry limit remain distinct from legal retention sizes', () => {
  assert.deepEqual(catchLengthBounds(grayling), { referenceCm: 60, limitCm: 120 });
  for (const species of [undefined, null, '', 'Unreviewed species', 'constructor', '__proto__'])
    assert.deepEqual(catchLengthBounds(species), { referenceCm: null, limitCm: 2500 });
  for (const [legacy, scientific] of [
    ['pike', 'Esox lucius'],
    ['zander', 'Sander lucioperca'],
    ['barbel', 'Barbus barbus'],
    ['roach', 'Rutilus rutilus'],
  ]) {
    assert.deepEqual(catchLengthBounds(legacy), catchLengthBounds(scientific));
  }
  assert.deepEqual(
    catchLengthBounds('zander'),
    { referenceCm: null, limitCm: 2500 },
    'An unreviewed measurement type must not become a guessed total-length limit',
  );
  assert.ok(catchLengthBounds('Silurus glanis').limitCm >= 300, 'A large catfish needs its own limit');
});

test('stored measurements must be optional or positive integer millimetres within their species limit', () => {
  for (const mm of [undefined, null, 1, 100, 600, 610, 1200])
    assert.doesNotThrow(() => validateCatchLengthMm(mm, grayling));
  for (const mm of [0, -1, 0.1, 1201, 155550, NaN, Infinity, -Infinity, '350', '', true, {}, []])
    assert.throws(() => validateCatchLengthMm(mm, grayling), /^Error: length$/);
  assert.doesNotThrow(() => validateCatchLengthMm(25000, null));
  assert.throws(() => validateCatchLengthMm(25001, null), /^Error: length$/);
});

test('direct journal writes cannot bypass length validation or replace a photo after a rejected edit', async () => {
  const journal = createJournal(new IDBFactory());
  const trip = { id: 'river', day: '2026-11-30' };
  const record = {
    id: 'grayling',
    tripId: trip.id,
    speciesId: grayling,
    speciesName: 'Grayling',
    lengthMm: 350,
  };
  await journal.saveTrip(trip);
  await journal.saveCatch(record, new Blob(['original photo']));
  const original = await journal.catchById(record.id);
  const fingerprint = await journal.fingerprint('trip/' + trip.id);

  for (const lengthMm of [155550, 1201, NaN, Infinity, '350', 0, -10]) {
    await assert.rejects(
      journal.saveCatch({ ...original, lengthMm }, new Blob(['replacement photo']), original),
      /^Error: length$/,
    );
    assert.deepEqual(await journal.catchById(record.id), original);
    assert.equal(await (await journal.photo(record.id)).text(), 'original photo');
    assert.deepEqual(await journal.fingerprint('trip/' + trip.id), fingerprint);
  }

  await assert.rejects(
    journal.saveCatch({ ...record, id: 'invalid-new', lengthMm: 155550 }, new Blob(['new photo'])),
    /^Error: length$/,
  );
  assert.equal(await journal.catchById('invalid-new'), undefined);
  assert.equal(await journal.photo('invalid-new'), undefined);

  await journal.saveCatch({ ...original, lengthMm: 610 }, undefined, original);
  assert.equal(
    (await journal.catchById(record.id)).lengthMm,
    610,
    'An unusual but permitted length remains recordable',
  );
  assert.equal(await (await journal.photo(record.id)).text(), 'original photo');
});

test('legacy journal restoration preserves old measurements until an explicit correction', async () => {
  const journal = createJournal(new IDBFactory());
  const trip = { id: 'restored-trip', day: '2026-11-29' };
  const record = {
    id: 'legacy-catch',
    tripId: trip.id,
    speciesId: grayling,
    speciesName: 'Grayling',
    lengthMm: 155550,
    hasPhoto: true,
  };
  const photo = new Blob(['restored photo']);
  await journal.restoreTrip(trip.id, { trip, catches: [{ record, photo }] });
  assert.deepEqual(await journal.catchById(record.id), record);
  assert.equal(await (await journal.photo(record.id)).text(), 'restored photo');
  await assert.rejects(
    journal.saveCatch({ ...record, bait: 'Updated notes' }, undefined, record),
    /^Error: length$/,
  );
  assert.deepEqual(await journal.catchById(record.id), record);
  await journal.saveCatch({ ...record, lengthMm: 355 }, undefined, record);
  assert.equal((await journal.catchById(record.id)).lengthMm, 355);
  assert.equal(await (await journal.photo(record.id)).text(), 'restored photo');
});
