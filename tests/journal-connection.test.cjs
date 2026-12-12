const { test } = require('node:test');
const assert = require('node:assert/strict');

const pkg = 'app.anglers.journal';
const pause = async () => {};
const journal = { url: 'https://journal.invalid/index.html', webSocketDebuggerUrl: 'fixture' };
const response = (...items) => ({ ok: true, json: async () => items });

function device(pids) {
  const forwards = [], removed = [];
  function adb(action, arg, value) {
    if (action === 'shell') return pids.shift();
    if (arg === '--remove') return removed.push(value);
    forwards.push(value);
    return String(8000 + forwards.length);
  }
  return { adb, forwards, removed };
}

test('discovery recovers from a lost forward and a process change before journal startup', async () => {
  const { connectJournal } = await import('./field-integration/journal-connection.mjs');
  const deviceState = device(['7', '7', '8', '8']);
  const calls = [];
  const request = async url => {
    calls.push(url);
    if (calls.length === 1) throw Error('connection lost');
    if (calls.length === 2) return response({ url: 'about:blank' });
    return response(journal);
  };
  let opens = 0;
  const open = async url => {
    assert.equal(url, 'fixture');
    if (++opens === 1) throw Error('WebView restarted');
    return 'connected';
  };
  const attached = await connectJournal(pkg, deviceState.adb, { request, open, pause, attempts: 4 });
  assert.deepEqual(attached, { port: '8004', socket: 'connected' });
  assert.deepEqual(deviceState.removed, ['tcp:8001', 'tcp:8002', 'tcp:8003']);
  assert.ok(deviceState.forwards.at(-1).endsWith('_8'));
});

test('a different WebView target never satisfies readiness and is not exposed in logs', async () => {
  const { connectJournal } = await import('./field-integration/journal-connection.mjs');
  const { adb, removed } = device(['12', '12']);
  const request = async () => response({url: 'https://journal.invalid/other?private-value'});
  await assert.rejects(connectJournal(pkg, adb, {request, pause, attempts: 2}), error => {
    assert.match(error.message, /journal document/);
    assert.doesNotMatch(error.message, /private-value/);
    return true;
  });
  assert.deepEqual(removed, ['tcp:8001']);
});

test('unavailable WebView fails with a stage and no raw transport errors', async () => {
  const { connectJournal } = await import('./field-integration/journal-connection.mjs');
  const { adb, removed } = device(['23']);
  const request = async () => { throw Error('private data'); };
  await assert.rejects(connectJournal(pkg, adb, {request, pause, attempts: 1}), error => {
    assert.match(error.message, /WebView discovery/);
    assert.doesNotMatch(error.message, /private data/);
    return true;
  });
  assert.deepEqual(removed, ['tcp:8001']);
});
