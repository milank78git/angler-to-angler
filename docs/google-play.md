# Google Play distribution

The current Play bundle publishes community tips without a billing permission, checkout or wallet. The notes below document the retired implementation for maintainers. They do not describe an active service.

## Archived implementation

Tips are priced in **credits**. Google Play supplies the localized money price of
each credit pack at checkout: a British buyer can pay in GBP and a euro-area buyer
in EUR. A credit is not pegged to one koruna or any other fixed amount of money.
Author earnings are a separate balance, calculated from the actual net proceeds
of purchased credits after the Google Play earnings report is reconciled.

The Android package is `app.anglers.journal`. Digital credit packs use Google Play
Billing, not a separate Google Pay checkout. The workflow builds an **unsigned
AAB**; it does not sign it, upload it to Play Console or demonstrate a working
purchase. Automated receipt tests use synthetic Google responses.

## Isolated test environment and build

Use the dedicated Supabase project `angler-play-internal-test`, reference
`acyvvccylgcjudefvapg`, in the `angler-to-angler-test` organization, EU West
Ireland. Its issuer is `https://acyvvccylgcjudefvapg.supabase.co`. The existing
pilot project `ybduerxxscdzjktbxchn` must not be used for license-test finances.
The store remains off until its schema, identity configuration and Google
credentials have been checked. A deployed function without those credentials
fails closed; deployment alone does not enable purchases.

### Provisioning checkpoint — 2026-11-28

The isolated project has been created. The `play-purchase` function is deployed
as version 1 and rejects unauthenticated requests; GET returns 405 and POST
without a valid account returns 401. The store is still `off`, its financial
environment is unset, and it contains no accounts, purchased credit lots or payouts.

The first 42 Liquibase changesets are installed, through
`20261126060200_account_revision.sql`. Deployment stopped before
`20261126060300_journal_object_storage.sql`: automated approval review rejected
enabling the recurring private-journal transfer to the new Storage destination
without explicit authorization. No substitute or bypass was applied. Obtain
authorization for test-journal storage in this isolated project, then resume the
remaining changelog, including both new payment and document-revision migrations.
Do not enable the test store or distribute a connected AAB while this schema is incomplete.

Google credentials, real Play products, signing/upload, Auth setup and the actual
purchase acceptance matrix below remain unverified. This checkpoint is not a
successful checkout or payout-provider integration.

The first activation fixes the ledger's **test/live environment, merchant
settlement currency, minor-unit scale and payout minimum**. Switching the store
off later does not reset these choices. Use separate projects for test and live.
The application supports settlement in CZK, EUR, GBP or USD, currently with two
minor-unit digits. Choose the currency from the real merchant payments profile
and the payout minimum from the approved operating policy before activation.
These settings do not restrict the buyer's regional Play currency.

Configure these GitHub **Actions variables**, not secrets containing service keys:

| Variable | Internal-test value |
| --- | --- |
| `ANGLER_PLAY_TEST_PROJECT_REF` | `acyvvccylgcjudefvapg` |
| `ANGLER_PLAY_TEST_ACCOUNT_CONFIG` | Complete public account JSON for that exact issuer, with its `sb_publishable_...` key and operator-approved English/Czech deployment notices; see [accounts](accounts.md). |
| `ANGLER_PLAY_ACCOUNT_CONFIG` | Existing regular-build settings, used only when the internal-test option is off. |

Run **Google Play bundle → Run workflow → internal_test = true** against the
reviewed commit. The guard reuses `scripts/account-config.py`, rejects empty
configuration, secret/service-role keys, incomplete notices, the pilot issuer,
file overrides and a URL that differs from the declared test project. An absent
test configuration never falls back to regular-build settings. The resulting
artifact is `play-internal-test-unsigned-bundle`.

PR/main builds and manual runs with `internal_test = false` remain compilation
checks and retain the `play-release-bundle` artifact. An empty regular account
configuration is allowed for those checks and is not a usable purchase candidate.
Neither artifact name proves operational readiness.

## Prepare the test backend and Play Console

1. Apply the complete [Liquibase changelog](../db/README.md) to the isolated
   project, including `international_credits_and_payouts`. Check the installed
   changelog and `angler_commerce.settings` before changing the store mode.
   Do not copy pilot user records or live financial data into the test project.
2. Configure Supabase Auth separately: verified email, anonymous sign-in disabled,
   the actual deployment notices, email templates and custom SMTP for external
   testers. The workflow uses `ANGLER_ACCOUNT_PAGES=true`; allow the exact return
   URL `https://milank78git.github.io/angler-to-angler/account/`, including its final
   slash, in this project's redirect allowlist. Retain the app-scheme callback
   `app.anglers.journal://account/callback` where required. Test registration and
   password recovery against this issuer. Social providers and any shared-card
   reader also need their own test configuration; see [accounts](accounts.md).
3. Complete Play Console developer verification, merchant payments profile and
   the application listing under `app.anglers.journal`. Choose the Play App Signing
   and upload-key identities deliberately. A sideloaded pilot can update in place
   only when signing identities are compatible. Verify journal synchronization
   and restoration before any reinstall.
4. Create consumable one-time products **`credits_50`** and **`credits_100`**.
   Each must have exactly one ordinary buy option, quantity one, without rental,
   preorder or discount offers. Configure regional prices and availability in
   Play Console, including the intended UK and euro-area test markets. The client
   displays Google's `formattedPrice` and passes the matching offer token; it
   does not calculate exchange rates or impose a CZK price. Existing
   `credits_50_czk` and `credits_100_czk` receipts remain recoverable, but do not
   create or advertise those retired products for a new deployment.
5. Enable Android Publisher API and grant an application-scoped Google service
   account the order permissions needed for purchase verification, consumption
   and voided purchases. Store its JSON only as the test project's Edge secret
   `PLAY_SERVICE_ACCOUNT_JSON`. Set `PLAY_PURCHASE_MODE=test`. The function uses
   its own Supabase server environment; no server key belongs in the AAB or a
   public Actions variable.
6. Configure the authenticated real-time notification delivery below, then
   validate the isolated account configuration and build the internal candidate.
   Add both license testers and internal-track testers in Play Console. Use test
   payment instruments and the Play installation link for the acceptance matrix.

The CLI commands below were checked against Supabase CLI `2.101.0`. Keep the
project reference explicit. The private environment file supplies the Google
service account and notification settings; do not commit it or print it in CI.

```sh
npx --yes supabase@2.101.0 secrets set --project-ref acyvvccylgcjudefvapg --env-file /private/play-test.env
npx --yes supabase@2.101.0 functions deploy play-purchase --project-ref acyvvccylgcjudefvapg --no-verify-jwt
```

The platform JWT check is disabled only because this function implements both
authentication paths itself: the mobile path validates the bearer with Supabase
Auth, and `/notifications` validates Google's OIDC token, audience, issuer and
verified service-account email. Both purchase paths validate the Google purchase
record, account binding, product, quantity, billing region and test/live context
before making an idempotent grant and consuming the product.

### Notifications and refunds

Enable one-time-product real-time developer notifications in Play Console and
grant Google Play publication rights on the chosen Pub/Sub topic. Configure an
authenticated push subscription to:

```text
https://acyvvccylgcjudefvapg.supabase.co/functions/v1/play-purchase/notifications
```

Set `PLAY_PUSH_EMAIL` to the push service account's verified email,
`PLAY_PUSH_AUDIENCE` to the exact configured OIDC audience, and
`PLAY_PUSH_SUBSCRIPTION` to the full subscription resource name. Send the Console
test notification, then complete a pending license purchase with the app closed.
Malformed or ineligible authenticated notifications are acknowledged without
logging a purchase token; temporary Google/database failures request redelivery.

Inspect the subscription's `deadLetterPolicy` using
`gcloud pubsub subscriptions describe SUBSCRIPTION --format=json`, check the
Pub/Sub service agent and destination-subscription permissions, and demonstrate
forwarding after the retry limit. Review retries and dead letters during testing.
Run `python scripts/play/voids.py` daily with Google application default credentials,
the private test database connection and `PLAY_PURCHASE_MODE=test`. This polling
backup overlaps and paginates missed refunds; do not fabricate its watermark.

### First test activation

Use an operator database session connected to the **test project**. In `psql`,
choose the real merchant currency and an explicitly approved test payout minimum
in minor units. This first configuration must update exactly one inactive row:

```sql
\prompt 'Merchant settlement currency (CZK/EUR/GBP/USD): ' merchant_currency
\prompt 'Approved payout minimum in minor units: ' payout_minimum
update angler_commerce.settings
set settlement_currency = :'merchant_currency', currency_exponent = 2,
    payout_minimum_minor = :'payout_minimum'::bigint
where singleton and mode = 'off' and environment is null
returning mode, environment, settlement_currency, currency_exponent, payout_minimum_minor;
```

After the identity, Google credentials and notification checks are complete,
activate this isolated ledger once. No live activation is part of this runbook:

```sql
update angler_commerce.settings set mode = 'test'
where singleton and mode = 'off' and environment is null
returning mode, environment, settlement_currency, payout_minimum_minor;
```

A new eligible profile receives ten one-time promotional credits. They have zero
monetary value for the author, app and conservation beneficiary. Welcome-only
access works on unlimited offers and does not count as a commercial sale or
rating. A limited offer needs at least one purchased credit. Mixed purchases
allocate proceeds only from the purchased portion.

## Sign and install the internal candidate

Download `play-internal-test-unsigned-bundle` from the reviewed workflow run.
Check `base/assets/account-config.json` inside the AAB and confirm the test issuer.
Use the designated upload keystore, with interactive password prompts:

```sh
jarsigner -keystore /private/play-upload.jks -signedjar play-internal-test-signed.aab app-play-release.aab UPLOAD_KEY_ALIAS
jarsigner -verify -strict -verbose -certs -keystore /private/play-upload.jks play-internal-test-signed.aab
```

Confirm the upload certificate against the one registered in Play Console.
Upload the signed bundle to **Internal testing**, retain the increasing version
code generated by the workflow, add testers and distribute the opt-in/install
link. This is a manual store upload; the workflow has no Play Console credentials
or upload key. See Google's [bundle signing guidance](https://developer.android.com/build/building-cmdline)
and [license-testing instructions](https://developer.android.com/google/play/billing/test).

## Required real Google Play acceptance evidence

Use two distinct application accounts and the appropriate licensed Google test
accounts. Record the application version/commit, product, region, observed price,
Google order, anonymized account IDs and final ledger result. Keep tokens and
bank details out of logs and screenshots. **None of these rows is passed merely
because CI or the synthetic integration tests succeeded.**

| Scenario | Required result | Evidence/status |
| --- | --- | --- |
| Localized catalogue | Both packs display the current Play price; UK GBP and an enabled euro-area EUR checkout agree with the displayed price. Use Play Billing Lab country overrides where appropriate. | Not yet run |
| Approved purchase, both packs | Exactly 50 or 100 purchased credits reach the bound account, then the purchase is consumed once. | Not yet run |
| Declined or cancelled checkout | No purchased credits or earnings are created; retry remains possible. | Not yet run |
| Pending then completed | No grant while pending; completion grants once, including when the app was closed. | Not yet run |
| Pending then cancelled | No grant; the pending state clears after inventory refresh. | Not yet run |
| Offline, restart, lost response | The same paid receipt eventually delivers once without a second payment. | Not yet run |
| Two-account isolation and replay | Switching accounts never credits the wrong account; replay does not duplicate a lot. | Not yet run |
| Test/live separation | A receipt for the wrong financial environment is rejected without a grant. | Not yet run |
| Full refund before and after spending | Receipt/allocations are voided, balances reconcile and repeated refund delivery is harmless. | Not yet run |
| RTDN outage and recovery | App-closed fulfillment, retry, dead-letter forwarding and refund polling are observed. | Not yet run |

## Settlement, recipient profiles and payout operations

Use a private Python environment with `psycopg`, `google-auth` and `requests`.
Database access uses the operator's private libpq configuration, such as
`PGSERVICE`; select the intended test or live service before each operation.
No command below initiates a transfer at a bank or payout provider.

After activation, setting the storefront to `off` pauses new purchases, payout
requests and batch exports. It does not change the financial environment. Pending
verified purchases, refunds and statement reconciliation can still be resolved;
operators can record the actual paid/failed outcome of existing instructions or
reject unexported requests. Authors can still cancel an unexported reservation.

The importer reads the complete **English monthly earnings report**, using
`Amount (Merchant Currency)`. Buyer currencies can differ within that report.
The configured merchant currency must match every relevant row. Signed charges,
taxes and Google fees determine each order's actual net proceeds; no fixed VAT,
Google fee or credit exchange-rate assumption is used. Verify totals against the
actual remittance. Partial refunds, unsupported adjustments and unmatched orders
stop reconciliation and need operator review. Historical `*_halers` column names
now hold minor units of the explicit settlement currency, not necessarily CZK.

```sh
python scripts/play/settlement.py validate-earnings earnings.csv --currency MERCHANT_CURRENCY
python scripts/play/settlement.py import-earnings earnings.csv
```

`validate-earnings` is read-only and needs no database. Live import updates the
ledger atomically only after matching the report's exact product and order to a
server-verified purchase. Test imports require `--rehearsal`; license-test money
and fabricated statements must never enter a live ledger. Spent purchased-credit
proceeds are allocated **85% to the author, 10% to the app and 5% to nature** with
conserved minor-unit rounding. Purchased credits cannot be redeemed directly by
their buyer. A full refund reverses allocations; a late refund after a completed
payout creates negative carry to offset future earnings.

### Verify the recipient before reserving an author's earnings

The author selects a residence country in **Author earnings and payouts** and
requests verification. The app provides status and a support link carrying the
request ID. This is operator-assisted verification; it is not an integrated
bank-onboarding or automatic transfer API. Choose the actual payout provider and
supported destinations before offering live payouts. The provider handles identity
and banking information; store only its verified destination reference and a
masked label safe for the author to see.

```sh
python scripts/play/settlement.py recipient-queue --status pending
python scripts/play/settlement.py verify-recipient REQUEST_UUID VERIFIED_PROVIDER_REFERENCE 'Masked destination label'
python scripts/play/settlement.py reject-recipient REQUEST_UUID details_mismatch
python scripts/play/settlement.py suspend-recipient AUTHOR_UUID verification_required
```

Verify the person and the current request with the provider **before** running
`verify-recipient`; the command records that completed review. The app never
accepts a self-declared verified destination. Rejected/suspended authors can submit
a new request. A payout request reserves all currently available settled earnings
only after recipient verification and the configured minimum are satisfied. The
first payout also requires three currently published enrolled tips. One active
request is allowed; repeated taps cannot reserve funds again.

### Process requests and recover failures

```sh
python scripts/play/settlement.py payouts --status requested
python scripts/play/voids.py
python scripts/play/settlement.py payout-batch YYYY-MM-01
python scripts/play/settlement.py record-paid PAYOUT_UUID CONFIRMED_BANK_REFERENCE
python scripts/play/settlement.py reject-payout PAYOUT_UUID operator_rejected
python scripts/play/settlement.py record-failed PAYOUT_UUID transfer_failed --confirmed-unpaid
```

Export only a closed month. A refund polling watermark older than two days blocks
the export. The exporter rechecks the recipient and available funds and preserves
rejected requests in history. Live CSV contains only outstanding `exported` instructions, with the stable payout
UUID, verified destination, exact amount and explicit currency. Already-paid rows
remain visible in history but are excluded from actionable CSV. Re-export repeats
the same outstanding IDs. The operator and chosen provider must prevent duplicate
execution: a stable UUID in a generic CSV is not by itself an idempotent bank API.
Use that UUID as the provider's idempotency reference where supported and reconcile
any uncertain earlier submission before sending the same instruction again.

The author may cancel a **requested** payout before export; operators may reject
it in that state. Exported instructions cannot be cancelled from the app. Mark an
exported instruction failed only after the provider confirms it did not pay the
recipient; `--confirmed-unpaid` is required. Cancellation, rejection and confirmed
failure release the reservation, retain history, and allow a new request when
eligible. Do not mark an unknown transfer outcome failed just to retry it.
`record-paid` is repeatable with the same confirmation reference and rejects a
conflicting confirmation. The app shows requested, processing, paid, cancelled,
rejected and failed states.

### Rehearse the full flow without bank instructions

Use only the activated **test** ledger. Put `--rehearsal` before the subcommand.
A test profile reference and simulated payment reference must begin with `TEST:`.
Rehearsal ledger operations produce JSON marked `rehearsal: true` and `bankInstructions: false`,
including payout export; it never produces a bank CSV.

```sh
python scripts/play/settlement.py --rehearsal import-earnings test-earnings.csv
python scripts/play/settlement.py --rehearsal recipient-queue
python scripts/play/settlement.py --rehearsal verify-recipient REQUEST_UUID TEST:recipient-fixture 'Test destination'
python scripts/play/settlement.py --rehearsal payouts
python scripts/play/settlement.py --rehearsal payout-batch YYYY-MM-01
python scripts/play/settlement.py --rehearsal record-paid PAYOUT_UUID TEST:payment-fixture
python scripts/play/settlement.py --rehearsal nature-balance
```

A controlled test statement must match already verified test order IDs and the
configured merchant currency. It demonstrates accounting behavior, not real
merchant remittance. Rehearse purchase → paid-credit tip sale → statement import
→ recipient verification → request → export → confirmation. Also demonstrate a
missing recipient, rejection, cancellation, confirmed failure, retry, duplicate
request/export/confirmation, and a refund both before and after payout. Use the
real polling service to refresh the hosted test watermark; disposable automated
fixtures may set their own clocks/data. Do not backdate hosted financial requests
to manufacture a completed month. Save the expected and actual balances for the
author, app and conservation allocation with the release evidence.

### Conservation transfers

```sh
python scripts/play/settlement.py nature-balance
python scripts/play/settlement.py record-nature CONFIRMED_BANK_REFERENCE CONSERVATION_PARTNER MINOR_UNITS YYYY-MM-DD
```

Select and verify the actual conservation beneficiary before live sales.
`record-nature` records an already completed transfer, checks available allocation,
and rejects conflicting reuse of a bank reference. It accepts integer minor units
of the configured settlement currency and an actual transfer date. Rehearsal can
inspect the conservation balance but cannot record a real transfer.

## Listing and promotion

Use the published privacy and deletion pages under
`/angler-to-angler/privacy/` and `/angler-to-angler/delete-account/`. Complete the
store listing, audience/content rating, reviewer access and data safety answers
for the actual configured providers and data retention. Review the real checkout,
identity, refunds, ledger reconciliation and payout-provider evidence before any
live promotion. Creating the test project or passing CI is not live approval.

## Portable private journal

Android and future clients use the same versioned, authenticated document
format. The Android APK and the Play bundle retain offline IndexedDB storage.
New registrations disclose age-based storage. Accounts aged 15 and over start with private synchronization for a fresh journal. Under 15, the journal stays on the device. A verified guardian may separately permit catch and trip-tip sharing per private group. Existing device journals require a separate opt-in before historical GPS coordinates and photos leave the phone. A clean second device restores after sign-in once the account has synced. A device with existing private records asks before combining journals.
A revision covers one trip and its catches, a personal water photo or a
preference. Disjoint edits merge. Conflicting edits to one document require
an explicit local/cloud choice. Account deletion cascades through private
documents and media. OS permissions and delivery of notifications are local.


The Journal screen shows whether edits are on this device or synchronized with
the account. It retains the time of the last successful transfer when offline or
after a service error. Use **Sync now** to retry. If both installations change
the same trip, review its fishing date and water before choosing a version.

### Private catch photo storage and rollout

The updated client supports both journal formats. Apply the Liquibase changes before distributing the app. Fresh deployments default to the original protocol until activation. Rehearse the two-device restore, a legacy upgrade, an expired original and a restore of **both** private buckets alongside the database dump in the disposable field integration stack. Publish the updated APK and the twelve-month notice before activating the new format. Older clients can still open their local journals and must upgrade to sync converted trips. Activate once with:

```sql
update angler_sync.photo_rollout set started_at=clock_timestamp() where singleton and started_at is null;
```

The initial upload starts a twelve-calendar-month term. Legacy conversion uses the activation date instead of the catch date. The worker converts bounded batches of older trips, verifies the new JPEG against the original bytes, and retries temporary failures. Monitor `angler_sync.documents.conversion_retry` and the `angler-photo-maintenance` cron run history. Keep both buckets in the backup process. Recover unexpired objects and rerun maintenance before serving a restored database. The activation date is a one-time boundary. Roll back the client only to a version capable of reading detached trips.

Only the owner's deliberate detail view or explicit renewal changes an active deadline. Offline requests carry the image digest and server-issued generation and are accepted only while that copy is still active. A fresh upload of an expired photo requires a local JPEG and an explicit action. Expiry on the server retains journal text, reviewed dimensions and device photos. The expiry marker prevents background sync from recreating the binary. Erasing the account backup, deleting the catch, and correcting the account to child status revoke the associated media. Storage garbage collection retries physical deletions. Backup rotation uses the deployment's separately published retention period.

The catch form and the account privacy pages also describe the renewal policy. The journal lists photos due in the next 30 days and supports selecting multiple photos for renewal. Android uses locally scheduled, approximate 30- and 7-day reminders based on the last synchronized dates. Delivery depends on notification permission and the device being available. Opening a thumbnail as part of a trip list, restoring a second phone and sharing a public card do not renew a lease. The policy applies to private catch photos only. Water photos, profile portraits, competition entries and public or review copies keep their existing lifecycles.
