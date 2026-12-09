const { test } = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

test('review eligibility includes the exact seventh day and is checked again after consent', async t => {
  const assets = join(__dirname, '../app/src/main/assets');
  const {window} = new JSDOM(readFileSync(join(assets, 'index.html'), 'utf8'), { url: 'https://journal.test' });
  Object.assign(globalThis, {window, document:window.document, localStorage:window.localStorage, Event:window.Event});
  t.after(() => window.close());
  t.mock.method(globalThis, 'fetch', async path => ({ok:true, json:async () => JSON.parse(readFileSync(join(assets,path)))}));
  window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  window.HTMLDialogElement.prototype.close = function () { this.open = false; };
  const ops = [];
  window.Device = { profileRequest(id, op) {
    ops.push(op);
    window.profileReply(id, 200, {items:[]});
  }};
  const { loadDictionary, label } = await import('../app/src/main/assets/i18n.js');
  await loadDictionary();
  const { addVerificationAction } = await import('../app/src/main/assets/verification.js');
  const { Journal } = await import('../app/src/main/assets/journal.js');
  const photo = t.mock.method(Journal, 'photo', () => assert.fail('Read expired evidence'));
  // Helsinki midnight on 10 December, still 9 December in Prague.
  const captured = Date.parse('2026-12-09T22:30:00Z'), deadline = captured + 7 * 86400000;
  let now = deadline;
  t.mock.method(Date, 'now', () => now);
  function render() {
    const row = document.createElement('article');
    addVerificationAction(row, {id:'fish', hasPhoto:true, capture:{captured}}, {zone:'Europe/Helsinki', day:'2026-12-10'},
      {active:() => true}, {open:() => assert.fail('Navigated with expired evidence')});
    return row;
  }
  now = deadline + 1;
  const expired = render();
  assert.equal(expired.querySelector('button'), null);
  assert.equal(expired.textContent, label('verification.submission_expired'));
  assert.deepEqual(ops, []);
  now = deadline;
  const row = render();
  const pending = row.querySelector('[data-verify-catch]').onclick();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(document.getElementById('confirmation').open, true);
  now++;
  document.getElementById('confirmation-accept').click();
  await pending;
  assert.equal(row.querySelector('button'), null);
  assert.equal(row.textContent, expired.textContent);
  assert.equal(photo.mock.callCount(), 0);
  assert.deepEqual(ops, ['evidence_list']);
});
