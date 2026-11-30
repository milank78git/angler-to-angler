const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { JSDOM, VirtualConsole } = require('jsdom');

const root = path.resolve(__dirname, '..');
const baseUrl = 'https://example.test/angler-to-angler/invite/';
const code = '10000000-0000-4000-8000-000000000001';
const nextCode = '20000000-0000-4000-8000-000000000002';
const pilot = 'app.anglers.journal';
let folder;
const pages = new Map();

test.before(() => {
  folder = fs.mkdtempSync(path.join(os.tmpdir(), 'angler-invite-pages-'));
  for (const preview of [false, true]) {
    const output = path.join(folder, preview ? 'preview' : 'pilot');
    execFileSync('python3', [path.join(root, 'scripts/build-account-pages.py'), output,
      ...(preview ? ['--preview'] : [])]);
    pages.set(preview, fs.readFileSync(path.join(output, 'invite/index.html'), 'utf8'));
  }
});

test.after(() => {
  if (folder) fs.rmSync(folder, { recursive: true, force: true });
});

function openPage(t, options = {}) {
  const errors = [];
  const copied = [];
  const requests = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on('jsdomError', error => errors.push(error.message));
  const dom = new JSDOM(pages.get(options.preview || false), {
    url: options.url ?? baseUrl + '#' + code,
    runScripts: 'dangerously',
    virtualConsole,
    beforeParse(window) {
      Object.defineProperty(window.navigator, 'userAgent', {
        value: options.device ?? 'Mozilla/5.0 (Linux; Android 14) Chrome/130.0 Mobile Safari/537.36'
      });
      Object.defineProperty(window.navigator, 'language', { value: options.language ?? 'cs-CZ' });
      if (options.clipboard !== 'missing') {
        Object.defineProperty(window.navigator, 'clipboard', {
          value: { async writeText(value) {
            copied.push(value);
            if (options.clipboard === 'denied') throw new Error('Clipboard permission denied');
            if (typeof options.clipboard === 'function') return options.clipboard(value);
          } }
        });
      }
      window.fetch = (...args) => {
        requests.push(['fetch', ...args]);
        throw new Error('An invitation landing page must not make network requests');
      };
      window.XMLHttpRequest = function () {
        requests.push(['XMLHttpRequest']);
        throw new Error('An invitation landing page must not make network requests');
      };
      Object.defineProperty(window.navigator, 'sendBeacon', {
        value: (...args) => { requests.push(['beacon', ...args]); return false; }
      });
    }
  });
  t.after(() => {
    dom.window.close();
    assert.deepEqual(errors, [], 'The generated page must execute without browser errors');
    assert.deepEqual(requests, [], 'Opening or copying an invitation must not join or contact a server');
  });
  const visible = [...dom.window.document.querySelectorAll('section[lang]')].filter(section => !section.hidden);
  assert.equal(visible.length, 1, 'Exactly one localized section must be visible');
  const section = visible[0];
  return {
    window: dom.window,
    document: dom.window.document,
    section,
    valid: section.querySelector('[data-invite-valid]'),
    invalid: section.querySelector('[data-invite-invalid]'),
    launch: section.querySelector('[data-open-app]'),
    code: section.querySelector('[data-invite-code]'),
    copy: section.querySelector('[data-copy-code]'),
    status: section.querySelector('[data-copy-status]'),
    copied,
    requests
  };
}

const settle = () => new Promise(resolve => setImmediate(resolve));

async function changeHash(page, hash) {
  const changed = new Promise(resolve => page.window.addEventListener('hashchange', resolve, { once: true }));
  page.window.location.hash = hash;
  await changed;
}

function assertValid(page, expectedCode = code) {
  assert.equal(page.valid.hidden, false);
  assert.equal(page.invalid.hidden, true);
  assert.equal(page.code.textContent, expectedCode);
  assert.equal(page.copy.closest('[hidden]'), null, 'Manual copying must remain available');
}

function assertInvalid(page) {
  assert.equal(page.valid.hidden, true);
  assert.equal(page.invalid.hidden, false);
  assert.ok(page.invalid.textContent.trim(), 'Missing and malformed links need visible instructions');
  for (const section of page.document.querySelectorAll('section[lang]')) {
    assert.equal(section.querySelector('[data-invite-code]').textContent, '');
    assert.equal(section.querySelector('[data-open-app]').hasAttribute('href'), false);
    assert.equal(section.querySelector('[data-copy-status]').textContent, '');
  }
}

test('a generated invitation keeps a usable URL when refreshed or copied from the address bar', t => {
  const page = openPage(t);
  assertValid(page);
  assert.equal(page.window.location.href, baseUrl + '#' + code);
  const reopened = openPage(t, { url: page.window.location.href });
  assertValid(reopened);
  assert.equal(reopened.launch.hidden, false);
});

test('Android launches only the bundled pilot or preview package and never joins automatically', t => {
  for (const preview of [false, true]) {
    const url = baseUrl + '?package=untrusted.app&scheme=https&redirect=https%3A%2F%2Funtrusted.test#' + code;
    const page = openPage(t, { preview, url });
    assertValid(page);
    const pkg = pilot + (preview ? '.preview' : '');
    assert.equal(page.launch.hidden, false);
    assert.equal(page.launch.href,
      'intent://group/join?code=' + code + '#Intent;scheme=' + pkg + ';package=' + pkg + ';end');
    assert.equal(page.window.location.hash, '#' + code);
    assert.deepEqual(page.copied, []);
    assert.deepEqual(page.requests, []);
  }
});

test('Czech and fallback English pages expose manual instructions on desktop', t => {
  for (const [language, expected] of [['cs-CZ', 'cs'], ['de-DE', 'en']]) {
    const page = openPage(t, { device: 'Desktop', language });
    assertValid(page);
    assert.equal(page.section.lang, expected);
    assert.equal(page.document.documentElement.lang, expected);
    assert.equal(page.launch.hidden, true);
    const instructions = [...page.valid.querySelectorAll('p')].filter(element =>
      !element.querySelector('[data-invite-code]') && !element.matches('[data-copy-status]'));
    assert.ok(instructions.some(element => element.textContent.trim()), 'Manual joining needs visible instructions');
    assert.equal(page.status.getAttribute('aria-live'), 'polite');
  }
});

test('missing, malformed and injected fragments display an error without a launch target', t => {
  for (const fragment of ['', '#', '#not-an-invitation', '#' + code + ';package=untrusted.app',
    '#' + code + '&code=' + nextCode, '#code=' + code, '#' + code + '%0A']) {
    const page = openPage(t, { url: baseUrl + fragment });
    assertInvalid(page);
  }
});

test('copy reports success only after copying the displayed invitation code', async t => {
  const page = openPage(t);
  assert.equal(page.status.textContent, '');
  assert.ok(page.copy.dataset.copied);
  page.copy.click();
  await settle();
  assert.deepEqual(page.copied, [code]);
  assert.equal(page.status.textContent, page.copy.dataset.copied);
  assertValid(page);
});

test('denied or unavailable clipboard selects the code and explains manual copying', async t => {
  for (const clipboard of ['denied', 'missing']) {
    await t.test(clipboard, async child => {
      const page = openPage(child, { clipboard });
      assert.ok(page.copy.dataset.copyFailed);
      page.copy.click();
      await settle();
      assert.equal(page.status.textContent, page.copy.dataset.copyFailed);
      assert.notEqual(page.status.textContent, page.copy.dataset.copied);
      assert.equal(page.window.getSelection().toString(), code);
      assertValid(page);
    });
  }
});

test('same-tab hash changes replace the code and remove stale copy feedback and launch targets', async t => {
  const page = openPage(t);
  page.copy.click();
  await settle();
  assert.ok(page.status.textContent);
  await changeHash(page, '#' + nextCode);
  assertValid(page, nextCode);
  assert.equal(page.status.textContent, '');
  assert.equal(page.launch.href,
    'intent://group/join?code=' + nextCode + '#Intent;scheme=' + pilot + ';package=' + pilot + ';end');
  page.copy.click();
  await settle();
  assert.deepEqual(page.copied, [code, nextCode]);
  await changeHash(page, '#invalid');
  assertInvalid(page);
  await changeHash(page, '#' + code);
  assertValid(page);
  assert.equal(page.status.textContent, '');
  await changeHash(page, '');
  assertInvalid(page);
});

test('a clipboard prompt finishing after an invitation changes cannot report stale success or failure', async t => {
  for (const outcome of ['success', 'failure']) {
    await t.test(outcome, async child => {
      let finish;
      const permission = new Promise((resolve, reject) => {
        finish = outcome === 'success' ? resolve : () => reject(new Error('Clipboard permission denied'));
      });
      const page = openPage(child, { clipboard: () => permission });
      page.copy.click();
      assert.deepEqual(page.copied, [code]);
      await changeHash(page, '#' + nextCode);
      finish();
      await settle();
      assertValid(page, nextCode);
      assert.equal(page.status.textContent, '');
      assert.equal(page.window.getSelection().toString(), '');
    });
  }
});
