import { json } from 'node:stream/consumers';
import { fixture, register, restore, roundTrip } from './stack.mjs';
import { chromium, webkit } from 'playwright';
import assert from 'node:assert/strict';
import { createServer as tls } from 'node:https';
import { createServer } from 'node:http';
import { execFileSync } from 'node:child_process';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { once } from 'node:events';

const root = await mkdtemp(join(tmpdir(), 'angler-browser-'));
const user = '12345678-1234-4123-a123-123456789012';
const android = process.argv.includes('--android');
const [email, password] = android
  ? await json(process.stdin)
  : ['angler@example.invalid', 'synthetic-field-journal'];
const remote = android || process.argv.includes('--stack') ? await fixture(email, password, android) : null;
const staging = await mkdtemp(join(tmpdir(), 'angler-tls-'));
execFileSync(
  'openssl',
  [
    'req',
    '-x509',
    '-newkey',
    'rsa:2048',
    '-nodes',
    '-days',
    '1',
    '-subj',
    '/CN=127.0.0.1',
    '-addext',
    'subjectAltName=IP:127.0.0.1',
    '-keyout',
    join(staging, 'key'),
    '-out',
    join(staging, 'cert'),
  ],
  { stdio: 'ignore' },
);
const calls = [];
const java = await readFile('app/src/main/java/app/anglers/journal/FishingActivity.java', 'utf8');
const deviceMethods = Array.from(
  java.matchAll(/@JavascriptInterface\s+public\s+\w+\s+(\w+)\(/g),
  (match) => match[1],
);
assert.ok(deviceMethods.length >= 40);
const profile = { id: user, ageBand: 'adult', current: true, name: 'Trout' };
const session = {
  user: { id: user, email, email_confirmed_at: '2026-01-01' },
  access_token: 'access-fixture',
  refresh_token: 'refresh-fixture',
  expires_in: 3600,
};
let disconnected = false;
const api = tls(
  { key: await readFile(join(staging, 'key')), cert: await readFile(join(staging, 'cert')) },
  async (req, res) => {
    if (disconnected) return req.socket.destroy();
    const path = req.url.split('?')[0].split('/').pop();
    const headers = {
      'access-control-allow-origin': url.slice(0, -1),
      'access-control-allow-headers': 'apikey,authorization,content-type',
      'access-control-allow-methods': 'GET,POST,PUT,OPTIONS',
      'Content-Type': 'application/json',
    };
    if (req.method === 'OPTIONS') {
      res.writeHead(204, headers);
      res.end();
      return;
    }
    calls.push(path);
    if (remote) return remote(req, res, headers);
    const values = {
      settings: { external: {} },
      token: session,
      angler_registration_profile: profile,
      angler_journal_sync: { enabled: false },
      angler_my_details: { reminder: 'off' },
      angler_groups: { ageBand: 'adult', groups: [{ owner: true, id: user, name: 'River', memberCount: 1 }] },
      angler_group_members: { items: [], ownerName: 'Trout' },
    };
    res.writeHead(200, headers);
    res.end(JSON.stringify(values[path] ?? {}));
  },
);
api.listen(0, '127.0.0.1');
await once(api, 'listening');
const origin = 'https://127.0.0.1:' + api.address().port;
const server = createServer(async (req, res) => {
  if (disconnected) return req.socket.destroy();
  const path = new URL(req.url, 'http://localhost').pathname.slice(1) || 'index.html';
  const mime = {
    '.html': 'text/html',
    '.js': 'text/javascript',
    '.mjs': 'text/javascript',
    '.css': 'text/css',
    '.json': 'application/json',
    '.webmanifest': 'application/manifest+json',
    '.wasm': 'application/wasm',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.webp': 'image/webp',
  };
  try {
    if (!/^[a-zA-Z0-9._/-]+$/.test(path) || path.includes('..')) throw Error();
    const data = await readFile(join(root, path));
    res.writeHead(200, { 'Content-Type': mime[extname(path)] || 'text/plain', 'Cache-Control': 'no-cache' });
    res.end(data);
  } catch {
    res.writeHead(404);
    res.end();
  }
});
execFileSync('python3', ['scripts/build-pwa.py', root], {
  env: {
    ...process.env,
    ANGLER_ACCOUNT_CONFIG_FILE: '',
    ANGLER_ACCOUNT_CONFIG: JSON.stringify({
      url: origin,
      publishableKey: 'sb_publishable_synthetic',
      deploymentCs: 'Test',
      deploymentEn: 'Test',
    }),
  },
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const url = 'http://localhost:' + server.address().port + '/';
try {
  for (const engine of [chromium, webkit]) {
    profile.id = session.user.id = user;
    profile.ageBand = 'adult';
    if (process.env.ENGINE && process.env.ENGINE !== engine.name()) continue;
    const browser = await engine.launch(
      engine === chromium && process.env.CHROME ? { executablePath: process.env.CHROME } : {},
    );
    const context = await browser.newContext({
      ignoreHTTPSErrors: true,
      locale: 'cs-CZ',
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
      geolocation: { latitude: 49.9, longitude: 14.5, accuracy: 10 },
      permissions: ['geolocation'],
    });
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    const errors = [];
    calls.length = 0;
    page.on('pageerror', (err) => errors.push(err.message));
    page.on(
      'requestfailed',
      (r) => !disconnected && console.log('failed', r.url().split('?')[0], r.failure()?.errorText),
    );
    page.on('console', (msg) => {
      if (msg.type() === 'error' && !disconnected) console.log(msg.text().slice(0, 200));
    });
    try {
      const virtualKey = engine === chromium && !remote;
      if (virtualKey) {
        const cdp = await context.newCDPSession(page);
        await cdp.send('WebAuthn.enable');
        await cdp.send('WebAuthn.addVirtualAuthenticator', {
          options: {
            protocol: 'ctap2',
            ctap2Version: 'ctap2_1',
            transport: 'internal',
            hasResidentKey: true,
            hasUserVerification: true,
            isUserVerified: true,
            hasPrf: true,
          },
        });
      }
      await page.goto(url);
      await page.waitForSelector('input[type=email]');
      if (!remote) {
        const locales = JSON.parse(await readFile(join(root, 'ui-locales.json'), 'utf8'));
        const labels = JSON.parse(await readFile(join(root, 'web-strings.json'), 'utf8'));
        assert.deepEqual(Object.keys(labels).sort(), [...locales].sort());
        await page.waitForFunction(() => navigator.serviceWorker.controller !== null, undefined, {
          timeout: 45000,
        });
        for (const language of [...locales.filter((l) => l !== 'cs'), 'cs']) {
          await page.evaluate((code) => localStorage.setItem('angler.language', code), language);
          await page.reload({ waitUntil: 'domcontentloaded' });
          await page.waitForSelector('input[type=email]');
          assert.equal(await page.getAttribute('html', 'lang'), language);
          assert.equal(await page.locator('#access .hint').first().textContent(), labels[language].install);
          const webCopy = await page.evaluate(async (keys) => {
            const { t } = await import('./panel.js');
            return Object.fromEntries(keys.map((k) => [k, t(k)]));
          }, Object.keys(labels.en));
          assert.deepEqual(webCopy, labels[language]);
        }
        console.log(engine.name(), 'passed all', locales.length, 'installed language packs');
      }
      if (process.env.PWA_SCREENSHOTS)
        await page.screenshot({ path: join(tmpdir(), engine.name() + '-login.png') });
      await page.fill('input[type=email]', email);
      await page.fill('input[type=password]', password);
      await page.click('[data-action="common.sign_in"]');
      if (android) {
        await roundTrip(page);
        assert.deepEqual(errors, []);
        continue;
      }
      if (remote) await register(page);
      await page.waitForSelector('#atlas-settings');
      await page.waitForFunction(() => navigator.serviceWorker.controller !== null, undefined, {
        timeout: 45000,
      });
      assert.ok(calls.includes('angler_registration_profile'));
      assert.deepEqual(
        await page.evaluate(
          (names) => names.filter((k) => typeof window.Device[k] !== 'function'),
          deviceMethods,
        ),
        [],
      );
      const handoff = await page.evaluate(async () => {
        let share, map;
        Object.defineProperty(navigator, 'share', {
          configurable: true,
          value: async (data) => {
            share = data;
          },
        });
        Object.defineProperty(navigator, 'canShare', { configurable: true, value: () => true });
        window.open = (url) => {
          map = url;
        };
        window.Device.shareCatch('Public caption', btoa('selected image'));
        window.Device.driveToParking(49.9, 14.5);
        return [share.text, share.files[0].name, await share.files[0].text(), map];
      });
      assert.deepEqual(handoff, [
        'Public caption',
        'catch.jpg',
        'selected image',
        'https://maps.apple.com/?daddr=49.9,14.5',
      ]);
      assert.equal(
        await page.evaluate(() => JSON.stringify(localStorage).includes('refresh-fixture')),
        false,
      );
      if (process.env.PWA_SCREENSHOTS)
        await page.screenshot({ path: join(tmpdir(), engine.name() + '-atlas.png') });
      await page.click('#atlas-settings');
      assert.equal(await page.locator('#access option').count(), 25);
      if (virtualKey) {
        await page.click('[data-action="enrol"]');
        await page.fill('input[type=password]', password);
        await page.click('[data-action="enrol"]');
        await page.waitForSelector('[data-action="alerts"]');
        assert.equal(await page.locator('[data-action="enrol"]').count(), 0);
      }
      await page.click('[data-action="alerts"]');
      await page.waitForSelector('#access input[name="alerts.community"]');
      await page.click('[data-action="common.back"]');
      await page.click('[data-action="common.fishing_groups"]');
      if (remote) {
        await page.click('[data-action="groups.create_a_group"]');
        await page.fill('input[name="groups.group_name_2_60_characters"]', 'River');
        await page.click('[data-action="groups.create_a_group"]');
      }
      await page.click('#access button.primary:has-text("River")');
      assert.ok(await page.locator('[data-action="public_cards.revoke_link"]').isVisible());
      await page.click('[data-action="groups.member_list"]');
      await page.getByText('Trout', { exact: false }).first().waitFor();
      await page.keyboard.press('Escape');
      const codec = await page.evaluate(async () => {
        const { encodeWebp } = await import('./media.js');
        const image = new ImageData(12, 12);
        image.data.fill(255);
        const result = await encodeWebp(image);
        return await result.slice(8, 16).text();
      });
      assert.equal(codec, 'WEBPVP8 ');
      // WebKit's protocol-level offline switch also disables SW navigation. Disconnect both test origins instead.
      disconnected = true;
      if (engine === chromium) await context.setOffline(true);
      await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.fill('input[type=password]', 'incorrect');
      await page.click('[data-action="account.open_journal"]');
      await page.waitForSelector('#access [role=alert]');
      assert.equal(await page.locator('#tabtrips').count(), 0);
      if (virtualKey) await page.click('[data-action="platform"]');
      else {
        await page.fill('input[type=password]', password);
        await page.click('[data-action="account.open_journal"]');
      }
      await page.waitForSelector('#atlas-settings');
      await page.click('#tabtrips');
      await page.click('#tabwaters');
      await page.evaluate(() => localStorage.setItem('atlas.topographic', 'off'));
      await page.fill('#search', '401 009');
      await page.waitForSelector('[data-water="401009"]');
      await page.click('#map-toggle');
      await page.waitForSelector('#atlas-world svg');
      await page.click('#map-toggle');
      await page.click('[data-water="401009"]');
      await page.waitForSelector('#atlas-map');
      await page.click('#tabrules');
      await page.waitForSelector('#rule-water-search');
      await page.click('#tabtrips');
      await page.click('#add-trip');
      await page.fill('#water-search', 'Offline pond');
      await page.click('#use-water-name');
      await page.fill('#notes', 'Private notes');
      await page.click('#form .savebar button');
      await page.click('#add');
      await page.fill('#catch-search', 'Kapr');
      await page.locator('#catch-suggestions [role=option]').first().click();
      await page.fill('#catch-length', '54');
      if (engine === chromium && !remote) {
        await page.evaluate(() => {
          const canvas = document.createElement('canvas');
          const context = canvas.getContext('2d');
          const stream = canvas.captureStream(10);
          const timer = setInterval(() => context.fillRect(0, 0, 100, 100), 50);
          navigator.mediaDevices.getUserMedia = async () => stream;
          window.released = () => {
            if (stream.active) return false;
            clearInterval(timer);
            return true;
          };
        });
        await page.click('label[for="camera-photo"]');
        await page.click('[data-action="camera"]');
        await page.waitForFunction(() => window.released() && !document.querySelector('#access').open);
        assert.equal(
          await page.evaluate(() => document.querySelector('#camera-photo').files[0].type),
          'image/jpeg',
        );
      }
      await page.setInputFiles('#photo', join(root, 'fish-192.png'));
      await page.click('#position-fields summary');
      await page.click('#gps');
      await page.waitForFunction(() => document.querySelector('#lat').value !== '');
      await page.click('#form .savebar button');
      await page.waitForSelector('#catch-list img');
      await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.fill('input[type=password]', password);
      await page.click('[data-action="account.open_journal"]');
      await page.click('#tabtrips');
      await page.click('[data-trip]');
      await page.waitForSelector('#add');
      assert.match(await page.innerText('#screen'), /Offline pond/);
      const result = await page.evaluate(async () => {
        const { Journal } = await import('./journal.js');
        const trips = await Journal.listTrips();
        const catches = await Journal.catches(trips[0].id);
        const photo = await Journal.photo(catches[0].id);
        if (catches[0].capture) throw Error('Gallery inherited a live camera fix');
        return [trips.length, catches.length, catches[0].lengthMm, photo.type, catches[0].position.lat];
      });
      assert.deepEqual(result, [1, 1, 540, 'image/jpeg', 49.9]);
      disconnected = false;
      if (engine === chromium) await context.setOffline(false);
      await page.evaluate(() => window.dispatchEvent(new Event('online')));
      if (remote) await restore(page, browser, url, email, password);
      else {
        await page.click('#tabwaters');
        await page.click('#atlas-settings');
        await page.click('[data-action="lock"]');
        await page.waitForSelector('body.locked');
        await page.fill('input[type=password]', password);
        await page.click('[data-action="account.open_journal"]');
        await page.waitForSelector('body:not(.locked)');
        await page.click('#atlas-settings');
        await page.click('[data-action="account.sign_out_on_this_phone"]');
        await page.waitForSelector('input[type=email]');
        assert.equal(await page.evaluate(() => localStorage.getItem('angler.pwa.v1')), null);
        const initial = calls.filter((name) => name === 'angler_journal_sync').length;
        profile.ageBand = 'child';
        profile.id = session.user.id = '12345678-1234-4123-a123-123456789013';
        await page.fill('input[type=email]', email);
        await page.fill('input[type=password]', password);
        await page.click('[data-action="common.sign_in"]');
        await page.waitForSelector('#atlas-settings');
        assert.equal(await page.locator('#home-market').isVisible(), false);
        await page.click('#tabtrips');
        await page.waitForSelector('#add-trip');
        assert.equal(await page.locator('[data-trip]').count(), 0);
        assert.equal(calls.filter((name) => name === 'angler_journal_sync').length, initial);
        const cached = await page.evaluate(async () =>
          Promise.all(
            (await caches.keys()).map(async (key) =>
              (await (await caches.open(key)).keys()).map((r) => new URL(r.url).pathname),
            ),
          ),
        );
        assert.ok(cached.flat().includes('/strings-cs.json'));
        assert.equal(
          cached.flat().some((p) => /^\/(auth|rest|api)\//.test(p)),
          false,
        );
      }
      assert.deepEqual(errors, []);
      console.log(
        engine.name(),
        'passed login, membership, WebP, offline cold starts, lock, atlas, GPS, catch and photo persistence',
      );
    } catch (e) {
      if (android) throw e;
      console.error(engine.name(), errors, calls, (await page.locator('body').innerText()).slice(0, 850));
      await page.screenshot({ path: join(tmpdir(), engine.name() + '-failure.png') });
      throw e;
    } finally {
      await browser.close();
    }
  }
} finally {
  server.close();
  api.close();
  await rm(staging, { recursive: true, force: true });
  await rm(root, { recursive: true, force: true });
}
