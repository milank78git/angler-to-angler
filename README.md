# Angler to Angler

An offline-first Android field journal for anglers. The Czech launcher name is **Rybáři sobě**. The journal keeps trips available offline and synchronizes them privately across a registered account’s devices. The offline atlas includes sourced waters and can receive new catalogue editions. A verified angler profile and acceptance of the current terms are required. Open **My journal** to log a trip on any named water.

Community fishing tips can be published and read free of charge in every Android edition.

## Try the pilot

1. Open [GitHub Releases](https://github.com/milank78git/angler-to-angler/releases), select the desired pilot and download the **.apk** under **Assets**. Install it over the previous pilot to retain your private journal. Android 9 or later and an up-to-date Android System WebView are required.
2. Create an account with email and password, confirm the email once on the same phone and complete your profile. Next time, unlock with your phone’s fingerprint or screen lock, or sign in with your password. If you previously used email links, choose **Set or reset password** once with the original email. Enabled social providers are also available. Operator setup is described in [Accounts](docs/accounts.md). Search for **401 009** or **Sazava**. Open the water, inspect its boundaries and riverside access, and switch species, section and date. On first opening the atlas, the registered mobile network, time zone or device region suggests a country before the list appears. Choose **Find my fishing country** for a one-time approximate location lookup and distance sorting, or **Continue without location** to keep browsing alphabetically. Filters lets you repeat the lookup or choose a country, including **All countries**. The profile remembers this choice. Country matching and distance calculations use bundled data on the phone. Switch to the map and zoom in for towns, roads and contour lines. Turn off **Online topographic map** for the offline overview, water outlines and markers. Under Filters, select **With parking** to narrow both the list and the map. Open a matching water, choose a car park, then select **Drive to parking** and select an installed navigation app. Use **Add a car park** or edit an existing parking point to open the map at the fishery or parking coordinates. Tap a location, review it and confirm to share. Other signed-in anglers can navigate to it and leave their own rating or public note. Packaged directions remain available offline.
3. In airplane mode, log a trip. Search for a water and tap a suggestion, or keep the typed name as a private water. Find past trips in **My journal** by water name or number. The compact journal header shows your trip and catch totals. Open its sync icon for the current status, last successful synchronization and account-copy actions; open **⋮** for journal statistics and help. Synchronization issues and photos approaching cloud expiry remain visible below the header, with access to their details. Add multiple catches or keep it as a blank day. A catch can have a locally stored photo, a manual length, bait, technique and an optional private point. Enter the point by hand or explicitly request a current location.
4. Open a saved catch in a trip and choose **Share catch**. The preview starts with just the species. Select the length, date, water, bait, technique or photograph individually and review the result before choosing a recipient. The share sheet sends plain text or the caption and a re-encoded JPEG. Receiving apps control how they use the caption. Coordinates, journal notes, original filenames and image metadata are excluded. A photograph or a deliberately selected water name can still identify a place.
5. From any saved trip, even one with no catches, choose **Share a trip tip**. Write a fresh message, optionally select the water and date, review the exact text and choose a contact or group in Android. To post it inside the app, choose **Choose a fishing group**, select the group and tap **Post tip to group**. Read recent and older tips under **Fishing groups → group name → Group tips**. Group posting and reading require an online account. You can also add a tip to a catch card for external sharing.
6. Open **Profile → Account and group settings → Fishing groups** while online. Create a group, open its name and issue an invitation. Share the invitation link with the intended recipient. Open the link on an Android phone, tap **Open the app** and confirm the invitation. If the browser cannot open the app, use **Copy invitation code** and paste it under **Join with a code**; that field also accepts the complete invitation link. Each link can be used by one person within 24 hours, and a new invitation replaces the previous one. Members can leave and the owner can dissolve the group.
7. Close and reopen the app. Return to **My journal** to see the trip. Deleting a trip also deletes its catches and photos. Uninstalling the application deletes local records.

8. Under **Profile → Edit profile**, choose one of 50 bundled portraits or a personal picture, enter your hometown, tagline and biography, and optionally publish to signed-in anglers. The card shows your groups and the number of photo-documented catches.
9. To document a catch, use **Photograph catch at the water** while at the water, then submit the saved catch from its trip. Check the outcome or withdraw the record under **Profile → My submitted catch photos**. The result distinguishes a length read from a ruler from an estimate based on a known-size reference. Only reviewed catches with either outcome count. Gallery photos and manually entered lengths can be kept in the journal.

10. In the atlas, open a water and choose **Observations and questions**. Share a local observation, ask a question or open one to post a free answer. You can include the date you fished. The question author can mark another angler’s answer as helpful. Use **Reply to this post** for a follow-up. It shows the author and an excerpt of the original answer. You can withdraw your own text until it receives a text reply. Participants can report a post for moderation.

11. Open another angler’s question and choose **Reply privately**. Confirm the recipient and text. Both anglers can continue under **Profile → Private messages**. Use **Insert emoji** in a draft or type with your Android keyboard. Under a sent or received message, choose **React** to add a quick or keyboard emoji. You can replace or remove your reaction. Either can block further messages across waters or report an individual received message.

12. From a photographed catch in the journal, choose **Enter catch of the week**, select a fishing group and confirm its preview. Members can open **Profile → Group catch of the week** or go directly from their group. Each account can vote once per other catch. Ties share a rank. Rounds run Monday through Sunday in Prague time. Past rounds are available from the board.

13. From a completed journal trip on a catalog water choose **Trip contribution**. Review the whole water, month, target species, main method and total recorded fish before confirming. Blank trips are included. Manage snapshots independently of local entries under **Profile → My activity contributions**. Under **Waters → water name → Water activity**, select a calendar month and optional filters. The success fraction describes only contributed trips and appears when the sample includes a blank trip.

14. From a saved catch choose **Public catch card**. The preview includes the fish species, display name and catch month. Exact day, an enabled catalog water, photo and reviewed length are individual choices. Confirm to create a link. Anyone who has the link can open it in a browser. Under **Profile → My public cards**, share or revoke a link even after deleting the trip from the phone.

15. Open **Fishing tips** on the home screen or profile. Choose **Publish a tip** to share a technique. Starting from a journal trip fills in the date and catalogue water. Only the text and fields you confirm are published. You can edit or withdraw the tip under **My tips**.

16. Open any active tip to read its full text. You can rate another angler’s tip once for accuracy, clarity and how closely the technique matches its description. The tip shows the average and number of ratings.

### Position on the atlas map

**Find my fishing country** and **Sort by location** also center the map on the last position reported by the phone, with a local zoom that accommodates an approximate fix. A blue point marks that position; its surrounding circle shows the reported accuracy when it is larger than the point. A lookup completed in the list is applied when you next open the map. Panning or zooming afterward does not repeatedly snap back; request your location again to recenter.

## Structure and data

- The WebView starts in `app.js`. Navigation owns the lifetime of each screen. The atlas, seasons, trip views and catch editor each import their dependencies explicitly.
- Catch sharing uses the system chooser. For a selected photo the chooser receives a read grant for a single randomly named file in the private cache. The provider stops serving copies after 24 hours and cleans up expired files on later use.
- Android supplies the document picker, one-shot location, external map handoff and opt-in seasonal notifications. Packaged web assets run on a fixed, private origin inside the Android application. Native account requests use HTTPS. The local journal is excluded from Android backup and analytics. Account journal synchronization uses authenticated private storage. Source links open an external browser.
- IndexedDB keeps trip, catch and image records. A catch and its re-encoded JPEG are committed in a single transaction. Images are resized to a maximum edge of 1,920 pixels and omit source metadata. Saved lengths use integer millimetres. GPS records distinguish angler position from strike location, provider accuracy and observation time.
- Seasons and sizes offers the Czech species catalogue on every Czech water. The daily ČRS directory carries the local species table for each checked date alongside fishing hours. A dated local rule takes precedence. The screen also supports the reviewed section rules and reminder identities for Berounka 1 and Sázava 1. Where local coverage is missing it identifies the national reference separately. The original pack contains two main-river reaches and four species. It has a country, IANA time zone, revision, inclusive validity period, scientific names, regional sizes, closed seasons and primary sources. A restricted section returns a prohibition. An unknown section or expired pack returns an unknown status. Local seasonal results cover the selected rule only. The UI offers 65 language packs. Select a language in Settings or follow the device language. Missing translations fall back to English.
- Reminders apply to the selected water and species. Android schedules approximate local 08:00 notifications on a seasonal transition and on the day after pack expiry. Restart and package replacement reschedule active subscriptions. If notifications are disabled, the app can still be used offline.
- The APK includes the complete pilot pack. Reviewed updates to the local and European fishing rules travel in the signed water atlas. The map shows generalized river geometry, boundaries, selected restrictions and documented accesses. Check public access locally. A boundary point does not imply an access point.
- International expansion should add regional packs, local authorities, languages and corresponding rule tests. The first pilot ships one pack. Unlisted waters work worldwide as user-named journal entries.
- The journal ranks personal visits and actual catches. Shared trip and species totals require voluntary submissions. A fishing group can run an opt-in monthly challenge using weekly catch votes. Global individual and group rankings and automated photo measurement belong to later releases. A future competition, record claim or prize would need a separate evidence standard, such as a continuous in-app clip with a randomized camera movement.

## Daily water directory

The offline atlas includes the published ČRS and MRS directories. The waters come with links to their official cards. Country filters and on-device location lookup cover the European Union. On Czech waters the app measures approximate distance to a generalized RIS outline or the nearest published location. An unlocated water remains searchable by name or number. The original Berounka and Sázava entries retain their journal IDs, local seasons and map details.

The daily workflow checks the upstream sources at 05:15 UTC. It keeps the last good edition of an unavailable register and reports failures in Actions. Changed data is published on the public `water-atlas-v1` branch. A Supabase Cron job checks the small manifest every 30 minutes and registers new keys before announcing that edition to phones. Historical keys remain valid for existing reports, posts and offers. Install the database through [the Liquibase deployment procedure](db/README.md) and enable Actions writes to this branch. The initial publication runs on merge or manual dispatch from main.

For release operations, check the last successful **Publish the water directory** run and verify the published manifest signature and the `anglingRules` section of the referenced archive. GitHub disables scheduled workflows in public repositories after 60 days without repository activity. Its documentation does not specify whether an automated push to the atlas branch resets the timer. Check the workflow state and the age of the latest successful publication independently. [GitHub scheduling policy](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/disable-and-enable-workflows)

Open **Settings** from the atlas or account screen, then use the **Water atlas updates** section. Automatic checks default to daily and require connectivity. Android can defer background work. Opening the app catches up, and **Check for updates** also works with automatic checks disabled. A phone verifies the SHA-256 and size of its download before switching editions. No APK upgrade is needed for later data releases.

The country selector covers all 27 EU member states in the field guide. Offline data includes Czech union waters, Slovak union permit lists, Berlin water polygons, Irish accessible angling sites, Swedish fishery management area reference points, Luxembourg fishing sections and Portuguese mainland concessions. The daily download also checks the PZW directory in Poland, Upper Austrian fishing rights, Danish GeoFA fishing sites, the COTO reaches of Castilla y León and Maine-et-Loire night carp fishing sections. A new provider appears in the atlas only after a successful import. Each source retains its identity, scope and edition date. Other countries link to available directories or national fishing information. Always check the publisher for current access and restrictions.

Run the Czech importer locally with Python 3 and GDAL. Use a fresh cache directory to fetch a new snapshot, or omit `--download` to reproduce a snapshot from the same inputs.

```sh
/usr/bin/python3 scripts/import-czech-waters.py ./water-cache --download --as-of YYYY-MM-DD --sql ./candidate.sql
```

The importer matches source record IDs, keeps distinct waters that share a number and preserves past discussion targets. ČRS outlines use S-JTSK (EPSG:5514), simplified at 35 metres before conversion to WGS84. MRS points come from named locations and active parts of the fishery. Source pages provide current access and fishing conditions.

## Sources

Every water detail accepts a private water photograph, stored only in the active device journal. A local photo takes precedence over the bundled, credited photograph for that exact water. For other mapped waters the detail can load one image centred on the published reference point: a Czech aerial photograph from [CUZK](https://geoportal.cuzk.gov.cz/) or a global [EOxCloudless](https://cloudless.eox.at/) satellite mosaic from 2016. Both use [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Requests contain the map extent; the imagery provider sees the device IP address. Turning off the online topographic map also turns off these requests. Records without published coordinates can still display a private photo offline.

The general atlas and individual water maps display visible [OpenTopoMap-R](https://github.com/sletuffe/OpenTopoMap) tiles from [openmaps.fr](https://openmaps.fr/tile-usage-policy.html) over a bundled Natural Earth overview. A water detail opens at its published extent, or at a local scale around a single reference point. You can pan, zoom and return to the whole water. Markers and published water outlines use the same Web Mercator projection. The online layer is for the free pilot. The service permits up to 500,000 tiles per month and requires a separate arrangement for commercial use or higher traffic. No area downloads are offered. The attribution and donation links are visible on the map.

Water facts are individually summarized from the official cards for [Berounka 1](https://www.rybsvaz.cz/karta-reviru/-/401001-berounka-1-h) and [Sázava 1](https://www.rybsvaz.cz/karta-reviru/-/401009-sazava-1-h). National seasons come from the [Ministry of Agriculture, § 13](https://mze.gov.cz/public/portal/mze/legislativa/vap57781-6415). The Sázava access point is documented by [Posázaví](https://tourist.posazavi.com/cz/Service/Service.aspx?Id=1235). The pack was reviewed on 2026-11-23 and expires on 2026-12-31.

The bundled river geometry in `app/src/main/assets/rivers.json` is © OpenStreetMap contributors, available under the [Open Database License 1.0](https://opendatacommons.org/licenses/odbl/1-0/). Source waterway relations are [Berounka](https://www.openstreetmap.org/relation/1768356) and [Sázava](https://www.openstreetmap.org/relation/1772080). Download their full OSM XML and run `python3 scripts/extract-rivers.py berounka.xml sazava.xml app/src/main/assets/rivers.json` to regenerate the cropped linework. The geometry describes the rivers, not legal fishery boundaries.

## Build and verify

Use a JDK 17 or 21, Node.js 22+, Android SDK Platform 35, Build Tools 35.0.0, and zip. Set `ANDROID_HOME` to the SDK directory. The wrapper downloads the pinned Gradle distribution and builds an installable candidate with a local development key. The release job signs the pilot APK separately.

```sh
npm ci --ignore-scripts
npm test
bash scripts/build-debug.sh
adb install -r build/standalone/angler-journal-debug.apk
```

Open the project in Android Studio with the checked-in Gradle 8.13 wrapper for IDE development. The wrapper also builds the standalone APKs and the Play bundle in CI. With Node.js 22.13+ or 24, run `npm ci --ignore-scripts`, `npm run check` and `npm test` to validate the journal scripts.

Build the preview first. `bash scripts/android-smoke.sh` runs instrumentation on a disposable **Android 15 test emulator**. It clears the preview application, sets its size and language, selects a water, checks a season, saves two catches, reopens the activity and verifies the records and photo. CI runs both Czech phone and English wide layouts and publishes their screenshots. The emulator also rejects a write, retries it, sends Android Back during a pending write and checks which coordinate field receives focus after invalid input. Unit tests cover navigation history, atomic photo replacement and native alarm scheduling across daylight saving time and pack expiry.


## Interface and preview build

The phone has three primary destinations: Waters, Seasons and Journal. Each remembers its place. At 600 CSS pixels the navigation moves to a side rail. Contextual buttons create trips and catches. The field form keeps species, length and photo immediately visible and groups optional fishing and location details in expandable sections. Favorites, appearance and the journal work offline. The interface follows the system day/night preference until the user chooses a theme.

Water fields in trips, seasonal rules and community fishing tips combine search and selection. Type a name or water number and tap a suggestion; the selected water stays in the same field. Clearing the field removes the selection. Unlisted journal waters can still use a private name.

Design references: [Android adaptive navigation](https://developer.android.com/design/ui/mobile/guides/layout-and-content/layout-and-nav-patterns), [Material 3 Expressive research](https://design.google/library/expressive-material-design-google-research), [Android touch targets](https://support.google.com/accessibility/android/answer/7101858), [Apple tab bars](https://developer.apple.com/design/human-interface-guidelines/tab-bars) and [WCAG 2.2 contrast](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html).

Private cloud copies of catch photos last 12 months. Open the individual photo or renew it in the journal to extend the term. Expiry preserves local photos and the catch record.

The profile picker includes 50 original illustrated angler portraits bundled in a single WebP image. The two resized offline photographs are credited in the app and in the regional catalog, with links to each original and license. Berounka is by Aktron / Wikimedia Commons, CC BY-SA 3.0. Sázava is by Huhulenik / Wikimedia Commons, CC BY 3.0. The interface includes selected Lucide icons. Their license travels with the APK in `icon-license.txt`.

`bash scripts/build-debug.sh --preview` builds an independently installable sideload preview in `build/preview`. CI debug builds use ephemeral signing keys. The preview uses a separate Android application ID, so testers can keep the original pilot and its private journal on the same device. The standard build retains its original application ID, database schema and storage origin.


## License and governance

Original source is licensed under [Apache 2.0](LICENSE). [NOTICE](NOTICE) covers attribution and third-party materials. The [terms of use](app/src/main/assets/terms-en.txt) and [privacy notice](app/src/main/assets/privacy-en.txt) are also bundled in Czech. See [repository controls](docs/github.md), [contribution guidelines](CONTRIBUTING.md) and [security reporting](SECURITY.md).
