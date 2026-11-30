// Reviewed total-length references, in centimetres. Sources and coverage: docs/catch-length-validation.md.
// These are plausibility references, not retention rules or claims about current world records.
const referenceLengths = new Map([
  ['Thymallus thymallus', 60],
  ['Esox lucius', 150],
  ['Cyprinus carpio', 129],
  ['Silurus glanis', 273],
  ['Rutilus rutilus', 50.2],
  ['Abramis brama', 82],
  ['Tinca tinca', 84],
  ['Barbus barbus', 120],
  ['Oncorhynchus mykiss', 123],
  ['Anguilla anguilla', 133],
  ['Leuciscus aspius', 120],
  ['Ctenopharyngodon idella', 150],
  ['Salmo salar', 150],
  ['Huso huso', 800],
  ['Cetorhinus maximus', 1520],
]);
const aliases = new Map([
  ['pike', 'Esox lucius'],
  ['zander', 'Sander lucioperca'],
  ['barbel', 'Barbus barbus'],
  ['roach', 'Rutilus rutilus'],
  ['Aspius aspius', 'Leuciscus aspius'],
  ['Acipenser huso', 'Huso huso'],
]);

/** Allow exceptional catches while rejecting gross unit or typing errors for reviewed species. */
export function catchLengthBounds(speciesId) {
  const referenceCm = referenceLengths.get(aliases.get(speciesId) || speciesId) ?? null;
  return { referenceCm, limitCm: referenceCm == null ? 2500 : Math.min(2500, referenceCm * 2) };
}

/** Enforce the same optional, integer-millimetre measurement before writing a journal record. */
export function validateCatchLengthMm(mm, speciesId) {
  if (mm == null) return;
  const { limitCm } = catchLengthBounds(speciesId);
  if (!Number.isSafeInteger(mm) || mm <= 0 || mm > Math.round(limitCm * 10)) throw Error('length');
}
