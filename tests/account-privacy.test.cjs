const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const correction = JSON.parse(fs.readFileSync(path.join(root, 'data/account-notice-corrections.json'), 'utf8'));
const locales = ['cs', 'en'];

function fixture(t) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'angler-privacy-'));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  return folder;
}

function settings(legacy = false) {
  const value = { url: correction.origin, publishableKey: 'sb_publishable_fixture' };
  const notices = Object.fromEntries(locales.map(locale => [locale, correction.notices[locale].previous]));
  if (legacy) Object.assign(value, { deploymentCs: notices.cs, deploymentEn: notices.en });
  else value.deploymentNotices = notices;
  return value;
}

function packageConfig(folder, input) {
  const file = path.join(folder, 'input.json');
  const output = path.join(folder, 'assets', 'account-config.json');
  fs.writeFileSync(file, JSON.stringify(input));
  execFileSync('python3', [path.join(root, 'scripts/account-config.py'), output], {
    env: { ...process.env, ANGLER_ACCOUNT_CONFIG_FILE: file }, stdio: 'pipe'
  });
  return JSON.parse(fs.readFileSync(output, 'utf8'));
}

function privacyPage(folder, input) {
  const file = path.join(folder, 'page-input.json');
  fs.writeFileSync(file, JSON.stringify(input));
  const output = path.join(folder, 'pages');
  execFileSync('python3', [path.join(root, 'scripts/build-account-pages.py'), output, '--account-config', file]);
  return fs.readFileSync(path.join(output, 'privacy', 'index.html'), 'utf8');
}

test('current and legacy pilot settings package corrected notices while preserving working account settings', t => {
  const folder = fixture(t);
  for (const legacy of [false, true]) {
    const input = settings(legacy);
    const packaged = packageConfig(folder, input);
    assert.equal(packaged.url, input.url);
    assert.equal(packaged.publishableKey, input.publishableKey);
    assert.deepEqual(Object.keys(packaged).sort(), ['deploymentNotices', 'publishableKey', 'url']);
    for (const locale of locales) {
      const notice = packaged.deploymentNotices[locale];
      assert.equal(notice, correction.notices[locale].current);
      assert.ok(notice.trim());
      assert.ok(notice.includes('info@horistum.com'));
      assert.doesNotMatch(notice, /supabase|ybduerxxscdzjktbxchn|operator.only|operator test|projektového týmu/i);
    }
    assert.deepEqual(packageConfig(folder, packaged), packaged, 'Rebuilding a corrected configuration is stable');
  }
});

test('public privacy pages correct raw and packaged legacy notices without displaying backend details', t => {
  const folder = fixture(t);
  for (const legacy of [false, true]) {
    const input = settings(legacy);
    for (const config of [input, packageConfig(folder, input)]) {
      const page = privacyPage(folder, config);
      assert.doesNotMatch(page, /supabase|ybduerxxscdzjktbxchn|operator.only|operator test|projektového týmu/i);
      for (const locale of locales) assert.ok(page.includes(correction.notices[locale].current));
      assert.ok(page.includes('info@horistum.com'));
    }
  }
});

test('approved deployment disclosures and additional languages survive the pilot correction', t => {
  const folder = fixture(t);
  const input = settings();
  input.deploymentNotices.cs = 'Approved hosting & backup disclosure <2026>.';
  input.deploymentNotices.de = 'Approved German disclosure.';
  const packaged = packageConfig(folder, input);
  assert.equal(packaged.deploymentNotices.cs, input.deploymentNotices.cs);
  assert.equal(packaged.deploymentNotices.de, input.deploymentNotices.de);
  assert.equal(packaged.deploymentNotices.en, correction.notices.en.current);
  const page = privacyPage(folder, input);
  assert.ok(page.includes('Approved hosting &amp; backup disclosure &lt;2026&gt;.'));
  assert.ok(!page.includes(input.deploymentNotices.cs));

  const other = settings();
  other.url = 'https://another-deployment.example';
  assert.deepEqual(packageConfig(folder, other), other, 'Do not overwrite disclosures for another deployment');
});
