import { lengthMm } from './domain.js';
import { catchLengthBounds } from './fish-length.js';
import { sizeTerms } from './fish-catalogue.js';
import { languageTag } from './i18n.js';
import { by, t } from './ui.js';

/** Return the tightest violated retention bound, comparing the same millimetres the journal saves. */
function unmetSizeLimit(mm, rules) {
  if (mm == null) return null;
  let minCm = -Infinity,
    overCm = -Infinity,
    maxCm = Infinity;
  for (const rule of rules) {
    minCm = Math.max(minCm, rule.minCm ?? -Infinity);
    overCm = Math.max(overCm, rule.overCm ?? -Infinity);
    maxCm = Math.min(maxCm, rule.maxCm ?? Infinity);
  }
  if (overCm >= minCm && mm <= overCm * 10) return { overCm };
  if (mm < minCm * 10) return { minCm };
  if (mm > maxCm * 10) return { maxCm };
  return null;
}

/** Keep measurement feedback beside the input and recheck it whenever the selected species changes. */
export function bindCatchLength() {
  const input = by('catch-length'),
    feedback = by('catch-length-feedback'),
    sizeWarning = by('catch-size-warning'),
    number = new Intl.NumberFormat(languageTag, { maximumFractionDigits: 1 });
  let speciesId = null,
    sizeRules = [];

  /** Render one localized result without changing the entered value or moving focus while typing. */
  function inspect() {
    let mm,
      message = '',
      invalid = false;
    try {
      mm = lengthMm(input.value, speciesId);
      const { referenceCm } = catchLengthBounds(speciesId);
      if (referenceCm != null && mm != null && mm > Math.round(referenceCm * 10))
        message = t('catch_form.length_unusual').replace('{max}', number.format(referenceCm));
    } catch (error) {
      invalid = true;
      message = error.limitCm
        ? t('catch_form.length_too_large').replace('{max}', number.format(error.limitCm))
        : t('catch_form.length_invalid');
    }
    feedback.textContent = message;
    feedback.hidden = !message;
    feedback.className = invalid ? 'field-error' : 'field-warning';
    if (invalid) input.setAttribute('aria-invalid', 'true');
    else input.removeAttribute('aria-invalid');
    const limit = unmetSizeLimit(mm, sizeRules);
    const warning = limit
      ? t('catch_form.outside_retention_size').replace('{length}', number.format(mm / 10)) +
        ' ' +
        sizeTerms(limit).join(' · ')
      : '';
    sizeWarning.textContent = warning;
    sizeWarning.hidden = !warning;
    const descriptions = [message && feedback.id, warning && sizeWarning.id].filter(Boolean).join(' ');
    if (descriptions) input.setAttribute('aria-describedby', descriptions);
    else input.removeAttribute('aria-describedby');
    return { mm, invalid };
  }

  input.addEventListener('input', inspect);
  return {
    /** Reevaluate an existing measurement after a selection, filter change or restored edit. */
    setSpecies(id, rules = []) {
      speciesId = id;
      sizeRules = rules;
      inspect();
    },
    /** Recheck the submitted species and value even if a caller changed controls without DOM events. */
    read(id) {
      speciesId = id;
      const result = inspect();
      if (result.invalid) {
        input.focus();
        throw Error('length');
      }
      return result.mm;
    },
  };
}
