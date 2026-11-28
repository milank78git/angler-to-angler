const test = require('node:test');
const { execFileSync } = require('node:child_process');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');

test('Android credit packs accept localized Play prices and recover earlier product receipts', t => {
  const classes = mkdtempSync(join(tmpdir(), 'angler-play-products-'));
  t.after(() => rmSync(classes, { recursive: true, force: true }));
  execFileSync('java', ['-m', 'jdk.compiler/com.sun.tools.javac.Main', '-d', classes,
    'app/src/play/java/app/anglers/journal/PlayProducts.java', 'tests/PlayProductsTest.java']);
  execFileSync('java', ['-cp', classes, 'app.anglers.journal.PlayProductsTest']);
});
