# European field guide and fishing tips

The Android home screen opens the fish catalogue and community fishing tips. A water detail shows the number of active tips whose author selected that water. An unavailable network count is displayed separately from zero. The catalogue, names, maps and help chapters work offline after installation.

## Identify a fish and choose the right jurisdiction

1. Search by scientific name, a published synonym, or a common name in the device language or English. A published fishing tip stores the scientific name and the water registry key. A private journal entry can keep a custom label.
2. Select a country, or explicitly request a location fix. Country polygons run on the device. At borders, at sea and for territories outside the packaged European window, select a country manually. The app remembers the country, never the catalogue lookup coordinates.
3. Open the species card. A recorded country occurrence indicates evidence of presence; records may include introduced species and historical specimens. The same country filter is available in the tip editor. When editing an older offer, its existing species can be retained. A missing record is not a determination of absence. Choose All EU countries to see unassigned species.
4. On the card, choose the country where fishing will take place. Read each measurement, scope, season and source. Some limits are strict thresholds, maxima or combined bag limits. An entry may refer to one canton, basin, licence or year. Check the local permit and the original text. Separate articles can apply simultaneously. Water-wide rules appear in their own section on the card, including when a species has no individual rule or freshwater inventory flag.
5. After the source review date, the app displays a review notice and the original source in place of the old values. When a species has no verified rule, the card shows the gap and links to the selected fishery record if available. To find the national authority and FAOLEX country profile, open the water atlas filters, choose a country and expand **Coverage and sources**.

## Included data

| Input | Use | Update and attribution |
| --- | --- | --- |
| [RivFISH v1.1](https://doi.org/10.5281/zenodo.14509748) | Freshwater taxon list and unambiguous synonyms | Mameri and colleagues, CC BY 4.0. Archive checksum pinned. |
| [EEA European Red Lists](https://www.eea.europa.eu/en/datahub/datahubitem-view/202f3c2e-54a9-4ff4-a1da-ed7ca524f634) | European marine and freshwater inventories and historical assessment codes | European Environment Agency and contributing assessors, CC BY 4.0. Source table checksum pinned. The extraction year on each record is important. |
| [iNaturalist](https://api.inaturalist.org/v1/docs/) and [GBIF](https://techdocs.gbif.org/en/openapi/v1/occurrence) | Country-level evidence from geographically filtered CC0 records | Retain aggregate labels and country membership. No observation coordinates or observer identities are redistributed. The GBIF queries include georeferenced human/machine observations and preserved specimens. |
| [Wikidata](https://www.wikidata.org/wiki/Wikidata:Licensing) | Vernacular names matched by exact scientific name and species rank | CC0 labels, with the taxon common name (P1843) where a language has no label. An English or scientific name is used where neither is available. |
| [Natural Earth](https://www.naturalearthdata.com/about/terms-of-use/) | Offline 1:50m country polygons | Public domain, version 5.1.2. Lookups use simplified polygons. |
| Published national surveys and inventories | Extra occurrence evidence where global sources lack coverage | See the individual links in the packaged european checklists asset. Only factual species/country pairs are retained. The Czech supplement uses species-level entries in Table 4 of the Ministry of the Environment’s river assessment. |
| [FAOLEX](https://www.fao.org/faolex/en/) and domestic agencies, fishing authorities and laws | Country discovery, followed by scoped, source-reviewed facts | Link to the original document. Sources, review dates and exceptions are stored in the rule asset. |

Both import stages reconcile country memberships before writing the asset. For a taxon in the marine inventory alone, an aggregate record from an inland country needs corroboration from a national checklist. The raw GBIF tags remain available for provenance. Mixed freshwater and marine taxa retain their evidenced memberships. Caspian coastal countries are outside this inland filter.

The atlas covers the 27 EU member states. Country membership and source coverage are separate. Some countries have official source links and species information without an offline fishery register. Occurrences are limited by the published source coordinates and the European query window.

## Maintain a release

- Daily atlas publication imports Czech national minimum sizes and seasonal closures from MZe. The adapters check the complete article with only the supported quantities or dates masked. A change in scope, species, exceptions or wording withdraws current structured values until the mapping is revised. Recognized values update automatically. Open-ended readings are rechecked daily and their offline review horizon is refreshed when at most one week remains.
- The Czech pilot waters also receive dated minimum/maximum lengths and closure status from the ČRS record for pike, zander and barbel. Source periods apply to the particular fishery and are inclusive. Unknown intervals remain visible as unverified. The original pack still bounds independently reviewed local exceptions and species without a structured record.
- For other fingerprinted sources, a changed document automatically withdraws its current figures and retains the official link. A failed download keeps the last published edition and its existing dates. Sources requiring an interactive review retain their individual deadlines. The weekly check flags outstanding manual reviews, including fixed annual end dates. A new annual instrument or an unsupported legal change requires a new mapping or reviewed edition.
- The daily workflow reports source failures after publishing the signed edition. See **Fishing rule update** in the run summary for each affected source. The next daily run fetches monitored sources again. To retry sooner, dispatch **Publish the water directory** on `main`.
- Weekly deadlines come from the signed edition served to phones. The workflow summary groups source review dates and counts individual rule end dates for the next 90 days, with a failing check at 21 days. Effective dates printed in an annual regulation require a successor instrument before they can be extended.
- The monthly or manually dispatched candidate job retrieves the pinned taxonomic releases, current occurrence records and vernacular names into a fresh cache. It produces a candidate patch and a SQL seed as review artifacts. These taxonomic artifacts do not modify the pilot database.
- For a new release of RivFISH or the EEA inventory, compare the publisher's new version and checksum, accepted names, synonyms and licensing. Record the new source and update the pinned digest intentionally. Check the IUCN 2026 assessment separately from the older EEA historical records.
- For a changed law, open the official consolidated text and effective dates. Compare the jurisdiction, fish form or stock, territory, water class, recreational status, measurement convention, exceptions and bag limits with the previous entry. Have a reader familiar with that jurisdiction verify the interpretation. Retain existing reviews in git history.
- Update the minimum, maximum, exclusive threshold, closed period or retention-only period separately as applicable. If the effective conditions cannot be represented safely, leave the structured combination unverified and link the official text. Annual rules also carry an explicit end of validity. A future review deadline cannot extend them into another season. Do not renew a deadline from an HTTP check.
- Run `python3 scripts/review-field-guide.py`, `python3 scripts/index-translations.py --check` and `npm test`. Compare `python3 scripts/review-field-guide.py --snapshot` with the existing fingerprints. Update fingerprints only after reviewing changes. Include new scientific names in a new database migration using `python3 scripts/market-species-seed.py`. Keep identifiers in existing journal records accessible when taxonomy changes. Run the SQL fixture, Android smoke tests and publish the assets together.

## Language and help

English message IDs index the UTF-8 dictionaries in `strings-<locale>.json`. Each interface element, hint and guide chapter references a key. Android and the journal use the phone or Android per-app language, with an English fallback per missing message. Czech and English have authored text. The other EU languages are complete machine translations that keep one term set per language and quote interface labels exactly as the screens show them; no native speaker has checked them yet. Technical, legal and fish names have separate sources. User input and the source law are never sent to a translation service.

The 24 official EU languages, including English, are available in the app and in Android language settings. All 24 dictionaries must contain every message ID, guide step and field hint; only unreviewed dictionaries may omit the legal messages described below. Check placeholders, units and meaning when editing. Run `python3 scripts/index-translations.py --check --coverage` to verify the dictionaries and Android registry.

`translation-status.json` records the review state. A native speaker has checked the languages under `reviewed`; the language picker and Settings label every other packaged language as machine translation. Consent, legal acknowledgements and the terms and privacy documents always come from one legal language under `legal.languages` (Czech or English today). An unreviewed interface therefore shows them in English with a short note, and its dictionary may omit the IDs under `legal.messages`. A legal language must be reviewed, ship `terms-`, `privacy-` and `optional-profile-<code>.txt` and contain every legal message. The validator checks all of this.

## Community tips and ratings

Each water lists the number of active tips linked to it. Opening a tip shows the author's full instructions and the readers' ratings. Withdrawing the tip removes it from discovery. An empty list and an unavailable connection are displayed separately.

Every journal destination has a contextual help chapter. The toolbar opens the chapter for the current screen. Each labelled field with a help button opens its own explanation and an optional link to the related chapter. The index searches all chapters. Closing help restores focus without discarding the draft. Native account and group screens open the same bundled guide. Replies and emoji retain their existing ownership and threading rules.

### Czech pilot pack, 27 November 2026

The independently reviewed pack for the **main channels** of Berounka 1 (401 001) and Sázava 1 (401 009) uses the 2026–2027 non-trout edition through 31 December 2027. The 2027 supplement changes daily fishing hours and other waters. The app models selected species, closure windows, lengths and restricted sections. Anglers still need the current permit conditions for hours, tackle and other local restrictions. The two RIS water records linked in the pack continue to supply their own dated observations.

- [ČRS 2026–2027 non-trout edition, Prague waters 401 001 and 401 009](https://www.rybsvaz.cz/g/services/api/rest/public/documents/by-id/76218372455903586051702787/content/CRS_MIMIPSTRUH_REVIR_2026.pdf)
- [ČRS 2027 supplement, general changes and Prague section](https://www.rybsvaz.cz/g/services/api/rest/public/documents/by-id/118672686944574654747009291/content/Dodatky_Soupisu_MP_a_P_reviry_2027.pdf)

The separate European pack originally had 14 source-review deadlines and 48 individual end dates on 31 December 2026. The recreational eel prohibition in the specified EU marine and brackish waters of ICES subareas 3, 4, 6, 7, 8 and 9 applies from 1 April 2026 through 31 March 2027. All 14 affected country entries now use that interval. See [Council Regulation (EU) 2026/249, Articles 14(1), 14(8) and 62(2)(b)](https://eur-lex.europa.eu/eli/reg/2026/249/oj/eng/pdf).

There are 13 source-review deadlines and 34 individual rule end dates left on 31 December 2026. The weekly Field guide review lists the affected source IDs. Verify each successor instrument, territory, species, activity and effective date before publishing the next edition. Expired entries yield an unverified result.
