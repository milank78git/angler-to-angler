# Installable browser journal

Use the installed icon for field work. Open the dedicated HTTPS site in Safari, use **Share → Add to Home Screen**, enable **Open as Web App** if offered and start the icon. Sign in online and wait for **Available offline** before disconnecting. Safari tabs and the installed app can have separate storage. If a confirmation opens in the other context, copy its one-time code back into the original sign-in screen. Never share that code.

## What runs where

| Area | Shared behavior and browser boundary |
| --- | --- |
| Journal and community | The browser build copies the Android WebView screens, 24 language packs, rules, fish, maps and journal modules. The web host supplies account and group dialogs. Browser-specific labels cover the same 24 languages. English is the fallback. Translations outside Czech and English still need native review. The build reads the RPC allowlist and account revision from Java. Android keeps its existing boot script, package, native bridge, signing and IndexedDB layout. |
| Account | Both clients use the same Supabase project, subject, register, consent and sync procedures. The browser has separate owner-scoped IndexedDB databases. WebKit writes photo bytes as ArrayBuffers and presents Blobs to shared code. Only synchronized records travel between devices. The app can export a private JSON snapshot with locally present photos. This is a readable export, not an import facility. |
| Local unlock | A password-derived wrapping key protects the AES-GCM session vault. A platform credential with user verification and the PRF extension can provide a second wrap. A browser without PRF keeps password unlock. Passwords and access tokens are excluded from the stored record. The seven-day offline grant requires the same account service and document revision. The app rechecks on online unlock and daily while active. It locks on cold start and after a minute in the background. Browser storage itself holds readable journal data. Use a secured, trusted device. |
| Offline data | A scoped service worker checks every public file digest. Authentication, RPCs, private photos and map tile services stay outside the shell cache. An update waits for open windows to close. The bundled atlas, vector shapes, search, rules and diary work without a network. Satellite and topographic tiles, navigation, account services and community feeds need connectivity. A signed atlas update requires a pinned public key. Website storage may be reclaimed. Sync or export before clearing it. |
| Device actions | Request a position or a camera only when needed. A live camera capture can attach a fresh rounded fix by choice. A gallery file cannot inherit that evidence. Navigation opens Apple Maps. Sharing uses the system sheet where supported, otherwise a text field and an optional JPEG download. |
| Reminders | The open app checks licence, photo and season dates and opted-in community signals. Calendar export is available without a server. Optional Web Push requires a supported installation, explicit permission and the scheduler below. A notification opens the app with generic text. The browser controls background execution. Reconnect and reopen to complete pending sync. |

## Build and preview

Use Node 22, Python 3, Cairo and an empty output directory. Set `ANGLER_ACCOUNT_CONFIG_FILE` to an external JSON file in the existing [public account format](accounts.md) or supply `ANGLER_ACCOUNT_CONFIG`. The client accepts only the HTTPS origin, publishable key and deployment notices. Never include administrative credentials. Set `ANGLER_ATLAS_PUBLIC_KEY` to the Android Base64 SPKI pin for signed updates. Without this pin the bundled atlas remains available.

```sh
npm ci --ignore-scripts
python3 -m venv .venv-pwa
.venv-pwa/bin/pip install CairoSVG==2.8.2
.venv-pwa/bin/python scripts/build-pwa.py build/pwa
.venv-pwa/bin/python -m http.server 8080 --bind 127.0.0.1 --directory build/pwa
```

Open `http://localhost:8080/` on the same machine. For an iPhone use a trusted HTTPS origin. Give the app its own origin at the site root with no unrelated scripts. Preserve MIME types, the headers in `web/pwa/_headers` and the exact asset bytes. Disable HTML rewriting. Allowlist the exact HTTPS root ending in a slash in Supabase Auth redirect URLs. Keep the existing Android entries. Check the deployment notices for browser storage, the host and any optional reminder processing before public use.

## Release and rollback

The **Browser journal** workflow runs mobile browser tests and a disposable Supabase restore on pull requests. With the public account variable configured it also packages the `angler-pwa` artifact and validates Wrangler without credentials. A pull request or push never deploys the site.

1. Choose a dedicated subdomain on a configured Horistum Cloudflare zone, for example `angler.horistum.com`. This is a proposed hostname. Set the repository variable `ANGLER_PWA_HOST` to the hostname without a scheme. Set the public account and atlas variables above.
2. Restrict the `pwa-production` GitHub environment to the main branch. Configure its `CLOUDFLARE_ACCOUNT_ID` variable and least-privilege `CLOUDFLARE_API_TOKEN` secret for the selected Worker and custom domain. Configure the optional scheduler first if needed.
3. After review and merge, dispatch **Browser journal** on `main`. Only this manual run can publish the tested assets to Cloudflare Workers Static Assets. A static HTTPS host serving the same artifact can also be used without the scheduler.
4. Verify the installed icon, login and offline readiness on the intended domain. Roll back by restoring the previous known-good Worker version with its assets. Close all windows, reopen online and wait for the service worker change. Do not clear the journal database.

## Optional closed-app reminders

Leave `ANGLER_WEB_PUSH_PUBLIC_KEY` unset to omit the server, D1 binding and permission prompt. To enable it, prepare a P-256 VAPID key pair in a secure environment. Set the public key variable to the 65-byte uncompressed point encoded as unpadded base64url. Store the matching private signing JWK only as the Cloudflare Worker secret `VAPID_PRIVATE_JWK`. The contact address is info@horistum.com. Create the static Worker first if it does not yet exist.

```sh
npx --yes wrangler@4.173.1 d1 create angler-reminders
npx --yes wrangler@4.173.1 d1 execute angler-reminders --remote --file deploy/pwa/schema.sql
npx --yes wrangler@4.173.1 secret put VAPID_PRIVATE_JWK --name angler-journal
```

Set `ANGLER_REMINDERS_DATABASE` to the D1 database UUID. Dispatch the workflow again with the public key configured. Keep the D1 database private. The Worker validates the caller through the existing profile policy and stores the subject ID, subscription endpoint, delivery timestamps, optional watch IDs, counters and expiry. It sends empty signed push messages. The device displays a generic local message. Subscriptions expire after 30 days without renewal. Each five-minute pass handles at most eight devices. Measure latency and provider quotas before expanding beyond a small pilot. Disable subscriptions and remove the cron and stored endpoints when retiring the service.

## Verification

Run the following on an isolated runner with the Python environment above active. Browser fixtures only use loopback origins. The integration step requires Docker and the Supabase CLI and creates a disposable account.

```sh
npm run check
node_modules/.bin/tsc -p web/pwa
npm test
node_modules/.bin/playwright install --with-deps chromium webkit
node tests/pwa/browser.mjs
bash tests/field-integration/start.sh
ENGINE=chromium node tests/pwa/browser.mjs --stack
```

The test compares every annotated Android bridge method with the running browser host, exercises a virtual platform authenticator and a synthetic camera in Chromium, and tests disconnected startup twice in each engine. Chromium also blocks the network through Playwright. WebKit disconnects both origins while leaving service worker navigation available. The integration case compares private metadata and every restored JPEG byte in a fresh browser context. The emulator job also signs WebKit into the Android fixture over loopback. WebKit reads the Android trip and JPEG and saves a new catch. The installed Android WebView verifies the return trip, coordinates, length and JPEG bytes before continuing the conflict test.

### Physical device acceptance before public release

Record device model, OS, commit, installed version, outcome and any differences for each check. Playwright WebKit is a browser engine test. Hardware acceptance remains separate.

- Install on an iPhone from Safari. Test confirmation and recovery from Mail, enabled social providers, a wrong password, a cancelled device prompt, successful Face ID or Touch ID when PRF is supported, the password fallback and lock after backgrounding.
- Wait for offline readiness, close the app, enable airplane mode and restart twice. Search a water by name and number, check its rules, filter the atlas, enter a private trip with multiple catches and edit a photo. Verify all edits after restart.
- Grant and deny camera and position separately. Check a camera capture with a fix and a gallery replacement without one. Check Maps and the receiving share sheet for the selected fields only.
- Reconnect, wait for completed sync and open the same account on Android. Compare trip IDs, dates, length, photo and location in both directions. Check conflict handling, deletion, old Android upgrade and owner isolation. Use disposable accounts only.
- Exercise adult group administration, guardian controls, a restricted child, tips, messages, catch review and weekly voting. Confirm the same access decisions across clients.
- Enable push on an installed iPhone and test a scheduled reminder and a community event with the app closed. Check generic lock-screen text, revocation, sign-out and calendar export. Also test a deployment without push.
- Install an update during an edit. Finish the edit, close all windows, reopen online, check the version, then start offline. Confirm that clearing storage is never necessary for an upgrade.
