import { label, contentLanguage, legalLanguage, legalLanguageNote } from './i18n.js';
export const panel = /** @type {HTMLDialogElement} */ (document.querySelector('#access'));
let messages;
let generation = 0;
/** Load web-specific copy separately so Android resources stay byte-identical. */
export async function prepare() {
  const data = await (await fetch('web-strings.json')).json();
  messages = { ...data.en, ...data[contentLanguage] };
  document.documentElement.lang = contentLanguage;
  panel.oncancel = (event) => {
    if (document.body.classList.contains('locked')) event.preventDefault();
  };
}
/** Prefer reviewed shared labels for every existing action. */
export function t(key) {
  return messages[key] || label(key);
}
/** Append text as text even if it comes from a server response. */
export function node(tag, text = '', parent = panel) {
  const element = document.createElement(tag);
  element.textContent = text;
  parent.append(element);
  return element;
}
/** Reuse one modal so native account flows do not overwrite a mounted journal editor. */
export function page(key, back = undefined) {
  const current = ++generation;
  panel.replaceChildren();
  const icon = node('img');
  icon.className = 'emblem';
  icon.src = 'fish-180.png';
  icon.alt = '';
  node('h1', t(key)).id = 'access-title';
  if (!panel.open) panel.showModal();
  panel.scrollTop = 0;
  if (back) action('common.back', back);
  return () => current === generation && panel.open;
}
/** Close only the account overlay. */
export function dismiss() {
  generation++;
  panel.close();
}
/** Present an accessible inline error without logging secrets. */
export function error(key = 'account.could_not_complete_this_step_check_your') {
  panel.querySelector('[role=alert]')?.remove();
  const warning = node('p', t(key));
  warning.setAttribute('role', 'alert');
  warning.scrollIntoView({ block: 'nearest' });
}
/** Serialize submissions within a page and ignore errors after navigation. */
export function action(key, run, primary = false) {
  const button = node('button', t(key));
  button.type = 'button';
  button.dataset.action = key;
  if (primary) button.className = 'primary';
  const original = generation;
  button.onclick = async () => {
    if (original !== generation || button.disabled) return;
    const buttons = Array.from(panel.querySelectorAll('button'));
    for (const item of buttons) item.disabled = true;
    try {
      await run();
    } catch (e) {
      if (original === generation || panel.open)
        error(
          e.label ||
            {
              AN002: 'age.invalid_date',
              PT409: 'account.name_in_use',
              weak_password: 'account.choose_a_stronger_password',
              email_not_confirmed: 'account.confirm_your_email_on_this_phone_first',
              invalid_credentials: 'account.incorrect_email_or_password_if_you_previously',
            }[e.code] ||
            (e.status === 429 ? 'limits.hourly' : undefined),
        );
    } finally {
      for (const item of buttons) item.disabled = false;
    }
  };
  return button;
}
/** Keep the accessible label associated with its control and its password-manager hint. */
export function input(key, type = 'text', value = '') {
  const group = node('label', t(key));
  const field = node('input', '', group);
  field.type = type;
  field.name = key;
  field.value = value;
  if (type === 'checkbox') group.prepend(field);
  if (type === 'password') field.autocomplete = 'current-password';
  if (type === 'email') field.autocomplete = 'username';
  return field;
}
/** Read the reviewed legal translation and include deployment-specific privacy disclosures. */
export async function documents(config) {
  const root = node('div');
  for (const [name, paths] of [
    ['account.terms_of_use', ['terms-' + legalLanguage + '.txt']],
    [
      'account.privacy_notice',
      ['privacy-' + legalLanguage + '.txt', 'optional-profile-' + legalLanguage + '.txt'],
    ],
    [
      'account.licenses_and_credits',
      ['notice.txt', 'license.txt', 'icon-license.txt', 'vendor/DOMPurify-LICENSE.txt', 'webp-license.txt'],
    ],
  ]) {
    const details = node('details', '', root);
    node('summary', t(name), details);
    for (const path of paths) {
      const response = await fetch(path);
      if (!response.ok) throw Error('Document unavailable');
      node('p', await response.text(), details);
    }
    if (name === 'account.privacy_notice') {
      node('p', config.deploymentNotices[legalLanguage] || config.deploymentNotices.en, details);
      node('p', t('privacy'), details);
    }
  }
  if (legalLanguageNote()) node('p', legalLanguageNote(), root);
}
