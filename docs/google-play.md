# Google Play distribution

The Play edition uses the same community tips as the pilot. Verified anglers aged 15 and over can publish a technique, read the full text and rate it.

## First closed release

Use one Play application, `app.anglers.journal`, and the same production account services for the closed test and public distribution. The Play variant targets API 36. The Google Play bundle workflow still compiles unsigned PR/main bundles and supports the optional isolated internal-test build.

1. In Play Console, create the app, complete its store and policy declarations, configure Play App Signing and the closed track, and add testers. Decide on the app signing certificate before enrolling if existing sideloaded pilot installations need an in-place update. The upload key signs the AAB. Google uses the app signing key for installations.
2. Set the **repository variable** `ANGLER_PLAY_ACCOUNT_CONFIG` to the production public configuration used by `scripts/account-config.py`. Include the production URL, publishable key and deployment notices. The tagged build checks the packaged account configuration. Keep the existing atlas configuration for the Play build.
3. Create the GitHub environment **google-play**. Set the environment variable `PLAY_UPLOAD_ALIAS` and environment secrets `PLAY_UPLOAD_KEYSTORE_BASE64` (base64 of the upload keystore), `PLAY_UPLOAD_STORE_PASSWORD` and, if different, `PLAY_UPLOAD_KEY_PASSWORD`. Keep a separate backup of the upload key. For a first release, generate a dedicated upload key if you do not already have one. For example:

   ```sh
   keytool -genkeypair -keystore play-upload.p12 -storetype PKCS12 -alias play-upload -keyalg RSA -keysize 2048 -validity 10000
   base64 -w0 play-upload.p12 | gh secret set PLAY_UPLOAD_KEYSTORE_BASE64 --env google-play
   ```

4. Open **Actions → Release to Google Play → Run workflow** on `main`. Enter an existing app release tag such as `v0.27.3-build.10303` (use the actual tag to be distributed). Leave **Also submit** unchecked. Download the **play-signed-…** artifact, extract `play-release-signed.aab` and upload it to **Closed testing** in Play Console. Send testers the opt-in link once the release is available. This first signed-bundle run needs only the build configuration and signing key.
5. Where the personal-account test requirement applies, obtain production access after the closed test. To launch the tested version, select its existing bundle in Play Console. For subsequent tags, configure the destination below.

## Automatic submission of stable releases

Enable the Google Play Android Developer API in a Google Cloud project. Create a service account, grant it access to this app in **Play Console → Users and permissions**, and grant **Release apps to testing tracks**. Add **Release to production** when moving to the public track.

Configure [GitHub Workload Identity Federation through a service account](https://github.com/google-github-actions/auth#workload-identity-federation-through-a-service-account). Grant the intended federated principal `roles/iam.workloadIdentityUser` on that service account. Scope the provider/binding to this repository, the `google-play` environment subject, and authorized release refs/events (workflow dispatch on `main` or publication of protected application release tags). Restrict writes to those refs and access to the environment to the release maintainers. Set these GitHub variables:

| Scope | Variable | Value |
| --- | --- | --- |
| Environment `google-play` | `PLAY_IDENTITY_PROVIDER` | Full provider name, starting with `projects/PROJECT_NUMBER/locations/global/workloadIdentityPools/…` |
| Environment `google-play` | `PLAY_SERVICE_ACCOUNT` | Publisher service account email |
| Repository | `GOOGLE_PLAY_TRACK` | Exact closed track ID from Play Console (e.g. `alpha` for the default closed track), then `production` after production access is granted |

Set `GOOGLE_PLAY_TRACK` when ready to enable automatic submission. Marking a pilot tag stable using **Android pilot → Run workflow → tag** triggers Play delivery directly after promotion. Publishing a stable application release manually on GitHub also triggers delivery. Each release uses the tagged commit from the history of `main`, checks the manifest version against its tag, and assigns `versionCode = 1000000 + N` for `vX.Y.Z-build.N`. Keep these codes reserved for this release process. Ordinary merges and pilot prereleases continue to produce their existing checks and artifacts.

For manual recovery, rerun failed jobs, or dispatch **Release to Google Play** on `main` with the same tag and **Also submit** selected. Submissions for this app are serialized. The publisher checks the target track and bundle version before committing a Play edit. A repeat of a completed version is a no-op. A newer version or an unfinished rollout on the target track stops the run. Play may require review or manual publication if managed publishing is enabled. Check **Publishing overview** for the final availability status.

[Google Play publishing API and first upload](https://developers.google.com/android-publisher/edits) · [Closed testing and production access](https://support.google.com/googleplay/android-developer/answer/14151465)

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
