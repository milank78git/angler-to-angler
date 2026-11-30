import { lengthMm } from './domain.js';
import { catchLengthBounds } from './fish-length.js';
import { languageTag } from './i18n.js';
import { by, t } from './ui.js';

/** Keep measurement feedback beside the input and recheck it whenever the selected species changes. */
export function bindCatchLength() {
  const input = by('catch-length'),
    feedback = by('catch-length-feedback'),
    number = new Intl.NumberFormat(languageTag, { maximumFractionDigits: 1 });
  let speciesId = null;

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
    if (message) input.setAttribute('aria-describedby', feedback.id);
    else input.removeAttribute('aria-describedby');
    return { mm, invalid };
  }

  input.addEventListener('input', inspect);
  return {
    /** Reevaluate an existing measurement after a selection, filter change or restored edit. */
    setSpecies(id) {
      speciesId = id;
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
