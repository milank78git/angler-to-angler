const test = require('node:test');
const { execFileSync } = require('node:child_process');
const { mkdtempSync, readdirSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');

test('native location requests handle Android callbacks, permissions and cancellation', async (t) => {
  const classes = mkdtempSync(join(tmpdir(), 'angler-position-'));
  const fixtures = 'tests/fixtures/position';
  try {
    // Compile the actual request implementation. These doubles represent Android services only;
    // real device/provider behaviour is covered separately by Android builds and phone testing.
    execFileSync('java', [
      '-m', 'jdk.compiler/com.sun.tools.javac.Main', '-d', classes,
      ...readdirSync(fixtures, { recursive: true }).filter((name) => name.endsWith('.java'))
        .map((name) => join(fixtures, name)),
      'app/src/main/java/app/anglers/journal/PositionRequest.java',
      'tests/PositionRequestTest.java',
    ]);
    for (const scenario of [
      'recentDeliveredFix', 'legacyDeliveredFix', 'api30Providers', 'cachedNewest',
      'invalidFixes', 'cacheAgeAtDelivery', 'timeout', 'locationDisabled',
      'permissionDenied', 'permissionGranted', 'providerFallback', 'noProviders',
      'cancelledThenRetried', 'superseded', 'preciseCapture', 'preciseDuringPermission',
      'standardFreshness',
    ]) {
      await t.test(scenario, () => {
        execFileSync('java', ['-cp', classes, 'app.anglers.journal.PositionRequestTest', scenario],
          { stdio: 'pipe' });
      });
    }
  } finally {
    rmSync(classes, { recursive: true, force: true });
  }
});
