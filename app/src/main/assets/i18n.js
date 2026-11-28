/** The selected app language takes precedence over the phone language and fishing country. */
const guideTag =
  globalThis.location?.pathname?.endsWith('/guide.html') && new URLSearchParams(location.search).get('lang');
const requested =
  guideTag || globalThis.Device?.localeTag?.() || globalThis.Device?.locale?.() || navigator.language;
/** Strip locale extensions before looking up bundled resources and recover from a malformed device tag. */
function baseTag(tag) {
  try {
    return new Intl.Locale(tag).baseName;
  } catch {
    return 'en';
  }
}
export let languageTag = baseTag(requested);
const parts = languageTag.toLowerCase().split('-');
export let language = parts[0];
export let contentLanguage = 'en';
/** True while the interface uses a dictionary that no native speaker has reviewed. */
export let machineTranslated = false;
/** The reviewed language of the legal documents, consent and their acknowledgements. */
export let legalLanguage = 'en';
let messages = {};

/** Reject a missing resource before the dictionary overlay can install it. */
async function json(path) {
  const response = await fetch(path);
  if (!response.ok) throw Error('Missing language resource ' + path);
  return response.json();
}

/** Overlay existing packs from least to most specific so partial regional packs inherit each message. */
export async function loadDictionary() {
  const [english, available, status] = await Promise.all([
    json('strings-en.json'),
    json('ui-locales.json'),
    json('translation-status.json').catch(() => null),
  ]);
  // Keep regional formatting for supported languages. Retired phone or saved locales use English.
  language = available.includes(parts[0]) ? parts[0] : 'en';
  languageTag = language === parts[0] ? baseTag(requested) : 'en';
  // Without a valid review record, only English counts as reviewed and nothing is overridden.
  const reviewed = Array.isArray(status?.reviewed) ? status.reviewed : ['en'];
  const legalLanguages = Array.isArray(status?.legal?.languages) ? status.legal.languages : ['en'];
  const legalMessages = Array.isArray(status?.legal?.messages) ? status.legal.messages : [];
  const candidates = parts
    .map((_, i) => parts.slice(0, i + 1).join('-'))
    .filter((code) => code !== 'en' && available.includes(code));
  const packs = await Promise.all(
    candidates.map((code) => json('strings-' + code + '.json').catch(() => null)),
  );
  messages = { ...english };
  contentLanguage = 'en';
  packs.forEach((pack, index) => {
    if (pack) {
      Object.assign(messages, pack);
      contentLanguage = candidates[index];
    }
  });
  machineTranslated = !reviewed.includes(contentLanguage);
  // Consent must match the reviewed documents; it never comes from an unreviewed dictionary.
  legalLanguage = [...candidates].reverse().find((code) => legalLanguages.includes(code)) ?? 'en';
  if (legalLanguage !== contentLanguage) {
    const legal =
      legalLanguage === 'en'
        ? english
        : { ...english, ...(await json('strings-' + legalLanguage + '.json')) };
    for (const key of legalMessages) messages[key] = legal[key] ?? key;
  }
}

/** Explain once, in the interface language, why the consent text that precedes it is in English. */
export function legalLanguageNote() {
  return legalLanguage === contentLanguage ? '' : ' ' + label('account.legal_text_in_english');
}

/** Look up the effective message after regional and English fallback have been applied. */
export function label(key) {
  return messages[key] ?? key;
}
