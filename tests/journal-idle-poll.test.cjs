const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { JSDOM } = require('jsdom');
const { IDBFactory, IDBKeyRange } = require('fake-indexeddb');

test('five idle polls skip manifests and local scans, while remote, photo-only and local edits still sync', async t => {
  const { window } = new JSDOM('<aside></aside>', { url: 'https://journal.test', pretendToBeVisual: true });
  Object.assign(globalThis, { window, document: window.document, localStorage: window.localStorage,
    Event: window.Event, indexedDB: new IDBFactory(), IDBKeyRange });
  t.after(() => window.close());
  const prefix = 'journal.sync.v1.owner.';
  for (const key of ['enabled', 'registered']) localStorage.setItem(prefix + key, '1');
  let revision = 0, media = 0, manifests = 0, polls = 0, photoLists = 0, saves = 0;
  let row, remoteBlock, heldReply, hold = false;
  window.Device = { subjectId: () => 'owner', profileRequest(id, method, raw) {
    assert.equal(method, 'journal_sync');
    const { op, args } = JSON.parse(raw);
    const reply = result => queueMicrotask(() => window.profileReply(id, 200, result));
    if (op === 'photo_list') {
      photoLists++;
      return reply({ revision: String(media), photos: [] });
    }
    if (op === 'get') return reply({ data: remoteBlock.toString('base64') });
    if (op === 'missing') return reply({ hashes: [] });
    if (op === 'save') {
      saves++;
      row = { key: args.key, revision: ++revision, parts: args.parts };
      return reply({ revision });
    }
    assert.equal(op, 'list');
    assert.equal(args.after, '', 'A known final page should not require an empty request');
    const meta = { listRevision: String(revision), floor: 0, photoFormat: 2, photoRevision: String(media) };
    if (args.ifRevision === meta.listRevision) {
      polls++;
      if (hold) { heldReply = () => reply({ ...meta, unchanged: true }); return; }
      return reply({ ...meta, unchanged: true });
    }
    manifests++;
    return reply({ ...meta, rows: row ? [row] : [], more: false });
  }};
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const { Journal } = await import('../app/src/main/assets/journal.js');
  const scan = t.mock.method(Journal, 'tripKeys');
  const { bindJournalSync } = await import('../app/src/main/assets/journal-sync.js');
  const panel = document.querySelector('aside');
  bindJournalSync(panel);
  async function until(predicate) {
    for (let i = 0; i < 3000 && !predicate(); i++) await new Promise(resolve => setImmediate(resolve));
    assert.ok(predicate(), 'Expected synchronization to settle, panel is ' + panel.dataset.state);
  }
  async function tick(ms) {
    t.mock.timers.tick(ms);
    await until(() => panel.dataset.state === 'done' && panel.querySelector('button'));
  }
  await tick(700);
  for (let i = 0; i < 5; i++) await tick(60000);
  assert.deepEqual([manifests, polls, scan.mock.callCount(), photoLists], [1, 5, 1, 1]);

  // A second device changes the cloud theme and then only a photo lease.
  remoteBlock = Buffer.from(JSON.stringify({version: 1, value: 'dark'}));
  row = { key: 'pref/ui.theme', revision: ++revision, parts: [createHash('sha256').update(remoteBlock).digest('hex')] };
  await tick(60000);
  assert.equal(localStorage.getItem('ui.theme'), 'dark');
  const scansAfterRestore = scan.mock.callCount(), photosAfterRestore = photoLists;
  media++;
  await tick(60000);
  assert.deepEqual([scan.mock.callCount(), photoLists], [scansAfterRestore, photosAfterRestore + 1]);

  // An old "unchanged" response must not acknowledge an edit made while it was in flight.
  hold = true;
  t.mock.timers.tick(60000);
  await until(() => !!heldReply);
  localStorage.setItem('ui.theme', 'light');
  window.dispatchEvent(new Event('journal-edited'));
  hold = false;
  heldReply();
  await until(() => panel.dataset.state === 'waiting');
  await tick(700);
  assert.equal(saves, 1);
  assert.equal(scan.mock.callCount(), scansAfterRestore + 1);
});
