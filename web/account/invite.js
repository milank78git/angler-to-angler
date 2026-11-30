// Keep the code in the fragment so reloading or copying the link preserves it.
// Fragments are not sent to the host; the page also sets a no-referrer policy.
const pkg = /** @type {HTMLMetaElement} */ (document.querySelector('meta[name="android-package"]')).content;
const inviteLanguage = navigator.language.toLowerCase().startsWith('cs') ? 'cs' : 'en';
const sections = /** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll('section[lang]'));
document.documentElement.lang = inviteLanguage;

/** Return only a complete invitation code, without accepting URL-controlled destinations. */
function currentCode() {
  const code = location.hash.slice(1);
  return /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(code) ? code : '';
}

/** Render new fragments as well as initial loads, without retaining an earlier invitation. */
function renderInvitation() {
  const code = currentCode();
  for (const section of sections) {
    section.hidden = section.lang !== inviteLanguage;
    /** @type {HTMLElement} */ (section.querySelector('[data-invite-valid]')).hidden = !code;
    /** @type {HTMLElement} */ (section.querySelector('[data-invite-invalid]')).hidden = !!code;
    section.querySelector('[data-invite-code]').textContent = code;
    section.querySelector('[data-copy-status]').textContent = '';
    const link = /** @type {HTMLAnchorElement} */ (section.querySelector('[data-open-app]'));
    link.hidden = !code || !/Android/i.test(navigator.userAgent);
    if (code)
      link.href = 'intent://group/join?code=' + code + '#Intent;scheme=' + pkg + ';package=' + pkg + ';end';
    else link.removeAttribute('href');
  }
}

for (const section of sections) {
  const button = /** @type {HTMLButtonElement} */ (section.querySelector('[data-copy-code]'));
  button.addEventListener('click', async () => {
    const code = currentCode();
    if (!code) return;
    const status = section.querySelector('[data-copy-status]');
    try {
      await navigator.clipboard.writeText(code);
      if (currentCode() === code) status.textContent = button.dataset.copied;
    } catch {
      if (currentCode() !== code) return;
      const range = document.createRange();
      range.selectNodeContents(section.querySelector('[data-invite-code]'));
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
      status.textContent = button.dataset.copyFailed;
    }
  });
}

window.addEventListener('hashchange', renderInvitation);
renderInvitation();
