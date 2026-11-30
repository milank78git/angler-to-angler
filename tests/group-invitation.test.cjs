const test = require('node:test');
const { execFileSync } = require('node:child_process');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');

test('group invitations accept shared links and reject malformed or foreign destinations', () => {
  const classes = mkdtempSync(join(tmpdir(), 'angler-invitation-'));
  try {
    execFileSync('java', [
      '-m', 'jdk.compiler/com.sun.tools.javac.Main', '-d', classes,
      'app/src/main/java/app/anglers/journal/GroupInvitation.java',
      'tests/GroupInvitationTest.java',
    ]);
    execFileSync('java', ['-cp', classes, 'app.anglers.journal.GroupInvitationTest']);
  } finally {
    rmSync(classes, { recursive: true, force: true });
  }
});
