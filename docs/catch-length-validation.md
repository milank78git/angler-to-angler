# Catch length validation

The journal checks measured fish lengths in centimetres while the catch form is open and before saving a new or edited catch locally. The same bundled validation works offline. It catches unit mistakes and implausible values without treating a published reference as an immutable biological limit or a current world record.

For example, a grayling entered as `15555` cm is rejected. Its reviewed published reference is 60 cm TL, and the app's deliberately generous hard guard is 120 cm. An exceptional entry above 60 cm but no greater than 120 cm shows a warning and can still be recorded.

## Validation policy

- An empty measurement remains allowed. A supplied measurement must be a finite, positive number in centimetres.
- For a reviewed species, a value above the published reference shows a nonblocking warning asking the angler to check the measurement and units.
- A value above `min(2 * referenceLengthCm, 2500)` is rejected. The multiplier is an application policy that leaves room for exceptional fish, measurement variation and incomplete source records; it is not a biological claim.
- A species without a reviewed reference retains the general 2500 cm technical limit. No species-specific warning or invented maximum is derived from another fish.
- Changing the selected species rechecks the current measurement. The save path checks the same rule independently of the form's presentation.
- An invalid value is retained in the draft so the angler can correct it. The app does not silently shorten the number, clamp it to a maximum or assume that millimetres were intended.

The app does not use legal minimum or maximum retention lengths as biological limits. A smaller fish can be recorded and released. The fishing-rules panel continues to present retention rules separately; a plausible measurement does not establish permission to keep the fish.

Existing records, cloud synchronization and backup restoration retain their data for review and correction. This change does not rewrite or delete historical measurements. Saving a new or edited catch applies the current validation. The client-side check is not a server-side guarantee for data submitted by another client.

## Reviewed total-length references

The following 15 species were reviewed against the linked FishBase pages on **2026-11-30**. Each source was retrieved and its measurement type checked. **TL** means total length; **FL** means fork length; **SL** means standard length, which excludes the caudal fin. Only explicit TL references are included below.

The guard column is calculated from the policy above. Reference values describe what the cited source publishes, not necessarily the largest fish ever measured or the latest certified angling record.

| Scientific name | Common name | Published reference (cm TL) | Hard guard (cm) | Source evidence |
| --- | --- | ---: | ---: | --- |
| `Thymallus thymallus` | Grayling | 60 | 120 | [FishBase](https://www.fishbase.se/summary/Thymallus-thymallus), maximum 60.0 cm TL, reference 556. |
| `Esox lucius` | Northern pike | 150 | 300 | [FishBase](https://www.fishbase.se/summary/258), female maximum 150.0 cm TL. The separate male/unsexed 137 cm value is FL. |
| `Cyprinus carpio` | Common carp | 129 | 258 | [FishBase](https://www.fishbase.se/summary/cyprinus-carpio.html), maximum 129 cm TL, reference 120613. |
| `Silurus glanis` | Wels catfish | 273 | 546 | [FishBase](https://www.fishbase.se/country/CountrySpeciesSummary.php?c_code=792&genusname=Silurus&lang=English&speciesname=glanis), maximum 273 cm TL, reference 123627. |
| `Rutilus rutilus` | Roach | 50.2 | 100.4 | [FishBase](https://www.fishbase.se/summary/Rutilus_rutilus.html), maximum 50.2 cm TL, reference 88166. |
| `Abramis brama` | Common bream | 82 | 164 | [FishBase](https://www.fishbase.se/summary/Abramis-brama.html), maximum 82.0 cm TL, reference 6114. |
| `Tinca tinca` | Tench | 84 | 168 | [FishBase](https://www.fishbase.se/summary/269), Biology section explicitly reports 84 cm TL, reference 5723. The headline maximum is 70 cm SL. |
| `Barbus barbus` | Barbel | 120 | 240 | [FishBase](https://www.fishbase.se/summary/Barbus-barbus), maximum 120 cm TL, reference 31730. |
| `Oncorhynchus mykiss` | Rainbow trout | 123 | 246 | [FishBase](https://www.fishbase.se/summary/Onchorhynchus-mykiss.html), maximum 123 cm TL, reference 120611. |
| `Anguilla anguilla` | European eel | 133 | 266 | [FishBase](https://fishbase.se/summary/Anguilla-anguilla.html), female maximum 133.0 cm TL; male/unsexed maximum is 122 cm TL. |
| `Leuciscus aspius` | Asp | 120 | 240 | [FishBase](https://www.fishbase.se/summary/Leuciscus-aspius.html), maximum 120 cm TL, reference 35387. |
| `Ctenopharyngodon idella` | Grass carp | 150 | 300 | [FishBase](https://www.fishbase.se/summary/Ctenopharyngodon_idella.html), maximum 150 cm TL, reference 30578. |
| `Salmo salar` | Atlantic salmon | 150 | 300 | [FishBase](https://fishbase.se/summary/Salmo_salar.html), male/unsexed maximum 150 cm TL, reference 7251; female maximum is 120 cm TL. |
| `Huso huso` / `Acipenser huso` | Beluga sturgeon | 800 | 1600 | [FishBase](https://fishbase.se/summary/Huso_huso.html), maximum 800 cm TL, reference 59043; the retrieved page uses `Acipenser huso`. |
| `Cetorhinus maximus` | Basking shark | 1520 | 2500 | [FishBase](https://www.fishbase.se/summary/Cetorhinus-maximus.html), reported maximum 1520 cm TL, reference 247. The general ceiling caps the doubled value. |

### Source qualifications

- The [Grayling Research Trust](https://www.graylingresearchtrust.org.uk/grayling-species) independently describes European grayling as typically 30 cm long, with specimens reaching 60 cm.
- FishBase explicitly rejects historical 500 cm catfish claims in the cited entry because of species identification and measurement-unit problems. The 273 cm value is the reviewed published reference, not a claim that a newer angling record cannot exist.
- The basking-shark source describes 1220-1520 cm as reported lengths. The table preserves the larger published value for a conservative validation guard and does not certify that historical measurement.
- Where separate male and female TL maxima appear, the larger value is used. A common-length field is never substituted for a maximum.

## Identifiers and aliases

The validator resolves the legacy pilot identifiers `pike`, `barbel` and `roach` to `Esox lucius`, `Barbus barbus` and `Rutilus rutilus`. The pilot identifier `zander` resolves to its species but remains subject to the general fallback because a reviewed TL reference has not been included.

The published synonym `Aspius aspius` uses the `Leuciscus aspius` reference. Both `Huso huso` and `Acipenser huso` use the same beluga reference. These aliases do not increase the number of covered species. Unrecognized species identifiers and custom species labels receive the fallback rather than a guessed identity.

## Species deliberately left on the fallback

The FishBase maxima below were retrieved, but they are SL values. Relabelling them as TL would misrepresent the source and could cause misleading warnings.

| Scientific name | Common name | Retrieved value | Source |
| --- | --- | --- | --- |
| `Sander lucioperca` | Zander | 100 cm SL | [FishBase](https://www.fishbase.se/summary/Sander_lucioperca.html) |
| `Perca fluviatilis` | European perch | 60 cm SL | [FishBase](https://www.fishbase.se/summary/Perca-fluviatilis) |
| `Salmo trutta` | Brown trout | 140 cm SL | [FishBase](https://fishbase.se/summary/Salmo-trutta.html) |
| `Squalius cephalus` | Chub | 60 cm SL | [FishBase](https://fishbase.se/summary/Squalius_cephalus.html) |

A source that reports only a population sample maximum, an approximate adult length, or a length without a measurement convention is insufficient to replace these references. An SL-to-TL conversion must have explicit reviewed support; no generic multiplier is used to manufacture a published TL maximum.

## Extending or updating coverage

1. Retrieve a primary species reference and check the exact taxon, units, measurement convention, sex-specific maxima and source qualifications. Distinguish a species-level published reference from the largest individual in a small sample.
2. Record the URL, review date and explicit TL evidence. Resolve older scientific names only when the identity is established.
3. Update the bundled reference and this table together. Recalculate the hard guard as `min(2 * referenceLengthCm, 2500)`.
4. Verify a normal value, the reference boundary, a value just above the reference, the hard boundary and a value above it. Include species changes, pilot aliases, optional blank lengths and offline create/edit saves. Preserve historical records for correction.

Reference review is intentionally separate from the fishing-law source review: biological plausibility and permission to retain a fish answer different questions.
