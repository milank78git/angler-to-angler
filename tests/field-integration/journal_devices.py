"""Drive two separately installed Android packages against a disposable Supabase project."""
import json
import os
import subprocess
import time
import registration as ui
from field_state import check_discussion, check_evidence, check_parking, provision_reviewer
from community_state import check_cancelled_publication, check_public_card, check_tip

FIRST = 'app.anglers.journal.preview'
SECOND = 'app.anglers.journal'


def sign_in(package, identity, fresh=False):
    if fresh:
        assert ui.shell('pm', 'clear', package).strip() == 'Success'
    else:
        ui.shell('am', 'force-stop', package)
    ui.shell('pm', 'grant', package, 'android.permission.POST_NOTIFICATIONS')
    ui.launch(package)
    # The sign-in screen may already contain an email after a cold restart.
    if fresh:
        ui.enter('account.email', identity[0], package=package)
    ui.enter('account.password', identity[1], package=package)
    ui.tap('common.sign_in', 'android.widget.Button', package=package)
    ui.wait_for_journal(package, fresh=fresh)


def notification(package, expected):
    deadline = time.monotonic() + 15
    while time.monotonic() < deadline:
        if (f'|{package}|4816|' in ui.shell('cmd', 'notification', 'list')) == expected:
            return
        time.sleep(.25)
    raise AssertionError('Licence notification did not match the renewed expiry')


def verify_installations(stage, owner, other):
    def run(package, action):
        subprocess.run(['node', 'tests/field-integration/journal-device.mjs',
                        package, action, str(stage)], check=True, timeout=150)
    ui.shell('pm', 'grant', FIRST, 'android.permission.POST_NOTIFICATIONS')
    run(FIRST, 'seed')
    notification(FIRST, True)
    # Upgrade the installed local-only journal in place, preserving IndexedDB and account settings.
    sign_in(SECOND, owner, fresh=True)
    run(SECOND, 'legacy')
    ui.adb('install', '-r', str(stage / 'client/build/standalone/angler-journal-debug.apk'))
    sign_in(SECOND, owner)
    run(SECOND, 'consent')
    for cut, recovery in [('crash-before-send', 'crash-recover-before'),
                          ('crash-after-commit', 'crash-recover-after')]:
        run(SECOND, cut)
        # Force-stop the WebView process without clearing application storage.
        sign_in(SECOND, owner)
        run(SECOND, recovery)
    sign_in(SECOND, other, fresh=True)
    run(SECOND, 'isolation')
    sign_in(SECOND, owner, fresh=True)
    run(SECOND, 'restore')
    notification(SECOND, True)
    run(SECOND, 'renew')
    notification(SECOND, False)
    # Share only the disposable identity, over stdin, while both real packages are still installed.
    if workspace := os.environ.get('ANGLER_WEB_INTEROP'):
        subprocess.run(['node', 'tests/pwa/browser.mjs', '--android'], cwd=workspace,
                       input=json.dumps(owner), text=True, timeout=120, check=True,
                       env={**os.environ, 'ENGINE': 'webkit'})
        run(SECOND, 'browser-return')
    sign_in(FIRST, owner)
    run(FIRST, 'resolve')
    notification(FIRST, False)
    print('Two independent Android installations verified offline save, retry, exact photo restore, '
          'upgrade consent, conflict resolution, account isolation and licence renewal.', flush=True)

    # Two distinct registered accounts drive the actual pilot UI, native bridge and disposable Supabase.
    run(FIRST, 'market-publish')
    check_tip(stage)
    sign_in(SECOND, other, fresh=True)
    run(SECOND, 'market-read-rate')
    check_tip(stage, rated=True)

    sign_in(FIRST, owner)
    run(FIRST, 'market-edit-and-withdraw')
    check_tip(stage, rated=True, revision=2, withdrawn=True)
    run(FIRST, 'card-draft')
    check_cancelled_publication(stage)
    run(FIRST, 'card-publish')
    check_public_card(stage, active=True)
    run(FIRST, 'card-cancel-revoke')
    check_public_card(stage, active=True)
    run(FIRST, 'card-revoke')
    check_public_card(stage, active=False)

    sign_in(SECOND, other)
    run(SECOND, 'market-reopen')
    check_tip(stage, rated=True, revision=2, withdrawn=True)
    print('Two-account free tip publication, reading, rating and withdrawal verified. '
          'Month-only publication, cancelled revocation and anonymous access after revocation verified.', flush=True)

    # The reviewer cannot grant itself privileges through the client. Use the independent operator fixture.
    provision_reviewer(stage)
    sign_in(FIRST, owner)
    run(FIRST, 'proof-create')
    check_evidence(stage, 'absent')
    run(FIRST, 'proof-submit')
    check_evidence(stage, 'pending')
    run(FIRST, 'water-create')
    check_parking(stage, owner=True, peer=False)
    check_discussion(stage)

    sign_in(SECOND, other)
    run(SECOND, 'proof-review')
    check_evidence(stage, 'measured')
    run(SECOND, 'water-peer')
    check_parking(stage, owner=True, peer=True, peer_note=False)
    check_discussion(stage, replied=True)
    run(SECOND, 'water-restore-note')
    check_parking(stage, owner=True, peer=True)

    sign_in(FIRST, owner)
    run(FIRST, 'proof-cleanup')
    check_evidence(stage, 'absent')
    run(FIRST, 'water-owner')
    check_parking(stage, owner=False, peer=True)
    check_discussion(stage, replied=True, marked=True)

    sign_in(SECOND, other)
    run(SECOND, 'water-reopen')
    print('Two-account journal edits, evidence review and withdrawal, discussion ownership and parking feedback verified.', flush=True)
