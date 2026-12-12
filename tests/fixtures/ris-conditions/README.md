# RIS conditions regression fixtures

Read-only JSON responses captured on 2026-12-11 for the exact fishing day 2026-12-11.
These are test data, not a current rules edition.

- `cidlina-7-2026-12-11.json`: https://www.rybsvaz.cz/proxy/api/public/reviry/by-sid/1171161608253442833218813955/podminky?datum=2026-12-11
- `kamilovsky-2026-12-11.json`: https://www.rybsvaz.cz/proxy/api/public/reviry/by-sid/1189222815376011855206039555/podminky?datum=2026-12-11

The Cidlina response places a section restriction in `pouzitaSestava` rather than a row note.
The Kamilov response carries the net definition and combination restrictions only in
`druhRybolovneTech.poznamka`. Keep the complete responses so the tests exercise the publisher's shape.
