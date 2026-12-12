import { sessionFor, connect } from './transport.js';
import { base64, provision, unlock, options, eligible } from './vault.js';
import { action, input, node, page, error, t, documents, dismiss } from './panel.js';
import { contentLanguage } from './i18n.js';

const pending = 'angler.pkce';
/** Encode a PKCE challenge without URL padding. */
function url64(data) {
  return base64(data).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
}
/** Keep only a short-lived PKCE verifier across a confirmation or provider redirect. */
async function challenge(purpose, email = '') {
  const verifier = url64(crypto.getRandomValues(new Uint8Array(48)));
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  localStorage.setItem(pending, JSON.stringify({ verifier, email, purpose, time: Date.now() }));
  return { code_challenge: url64(digest), code_challenge_method: 's256' };
}
/** Remove callback material before starting the offline app or fetching remote content. */
export function callback() {
  const url = new URL(location.href);
  const values = url.searchParams.getAll('code');
  if (url.hash || url.search) history.replaceState(null, '', url.pathname);
  return values.length === 1 && /^[A-Za-z0-9_-]{1,256}$/.test(values[0]) ? values[0] : '';
}
/** Enforce the same age and document gates for password, email callback and social sessions. */
export function authenticate(config, request, code, start) {
  const redirect = new URL('./', location.href).href;
  const target = '?redirect_to=' + encodeURIComponent(redirect);
  /** Only unlock the shared modules after the backend has verified the current subject. */
  async function enter(vault, check = false) {
    const { account } = vault;
    if (account.origin !== config.url || account.revision !== config.revision)
      return login('account.offline_expired');
    const client = connect(request, account, vault.save, () => {
      vault.forget();
      document.body.classList.add('locked');
      location.replace(redirect);
    });
    if (check && navigator.onLine) {
      try {
        await client.verify();
      } catch (e) {
        if (!client.active() || (e.status && e.status < 500)) throw e;
      }
    }
    if (!eligible(account, config)) return login('account.offline_expired');
    await start(client, vault);
    dismiss();
    document.body.classList.remove('locked');
  }
  /** Require a local password for social sign-in, which has no reusable online password. */
  async function remember(session, profile, password, fresh) {
    if (
      !profile?.current ||
      profile.id !== session.id ||
      !['child', 'teen', 'adult'].includes(profile.ageBand)
    )
      throw Error('Invalid profile');
    const account = {
      ...session,
      band: profile.ageBand,
      name: profile.name,
      origin: config.url,
      revision: config.revision,
      verified: Date.now(),
      cloudDefault: fresh && profile.ageBand !== 'child',
    };
    if (password?.length >= 8) return enter(await provision(account, password));
    page('account.journal_locked', () => login());
    node('p', t('new'));
    const field = input('local', 'password');
    field.autocomplete = 'new-password';
    field.minLength = 8;
    field.required = true;
    action(
      'account.open_journal',
      async () => {
        if (field.reportValidity()) await enter(await provision(account, field.value));
      },
      true,
    );
  }
  /** Ask only for missing age data and always obtain fresh acceptance after a revision change. */
  async function profile(session, password = '') {
    const existing = await request('/rest/v1/rpc/angler_registration_profile', {}, session.access);
    if (existing?.current) return remember(session, existing, password, false);
    const active = page('account.registration', () => login());
    const name = input('account.display_name_2_60_characters', 'text', existing?.name || '');
    name.disabled = Boolean(existing?.name);
    node('p', t('age.registration_notice'));
    const birth =
      !existing?.ageBand || existing.ageBand === 'unknown' ? input('age.birth_date', 'date') : null;
    await documents(config);
    if (!active()) return;
    node('p', t('retention.policy'));
    const terms = input('account.i_accept_the_terms_of_use', 'checkbox');
    const privacy = input('account.i_acknowledge_the_privacy_notice', 'checkbox');
    terms.required = privacy.required = true;
    action(
      'common.save_profile',
      async () => {
        const nickname = name.value.trim();
        if ([...nickname].length < 2 || [...nickname].length > 60)
          return error('account.enter_2_to_60_characters');
        if (!terms.reportValidity() || !privacy.reportValidity()) return;
        if (birth) {
          const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Prague' }).format(new Date());
          const day = birth.value;
          const age =
            Number(today.slice(0, 4)) - Number(day.slice(0, 4)) - Number(today.slice(5) < day.slice(5));
          if (!day || day > today || age > 125) return error('age.invalid_date');
          if (!confirm(t('age.review_date').replace('{date}', day).replace('{age}', String(age)))) return;
        }
        const result = await request(
          '/rest/v1/rpc/angler_register',
          { nickname, birth_date: birth?.value || null, terms: config.revision, privacy: config.revision },
          session.access,
        );
        if (active()) await remember(session, result, password, !existing?.name);
      },
      true,
    );
  }
  /** Exchange only a fresh code bound to the original browser and expected email address. */
  async function exchange(value) {
    const state = JSON.parse(localStorage.getItem(pending) || 'null');
    if (!state || Date.now() - state.time > 3600000 || state.time > Date.now()) {
      login('account.browser_return');
      const field = input('code', 'text', value);
      field.readOnly = true;
      return;
    }
    if (!/^[A-Za-z0-9_-]{1,256}$/.test(value)) throw Error('Invalid code');
    const session = sessionFor(
      await request('/auth/v1/token?grant_type=pkce', {
        auth_code: value,
        code_verifier: state.verifier,
      }),
      '',
      state.email,
    );
    localStorage.removeItem(pending);
    if (state.purpose !== 'recover') return profile(session);
    page('account.set_a_new_password', () => login());
    const field = input('account.new_password', 'password');
    field.autocomplete = 'new-password';
    field.required = true;
    field.minLength = 8;
    action(
      'account.save_password',
      async () => {
        if (!field.reportValidity()) return;
        await request('/auth/v1/user', { password: field.value }, session.access, 'PUT');
        await profile(session, field.value);
      },
      true,
    );
  }
  /** Let a Home Screen user paste a PKCE code when email opened a separate Safari storage context. */
  function paste() {
    const field = input('code');
    action('complete', () => exchange(field.value.trim()));
  }
  /** Send a password recovery or signup email using the exact allowlisted return origin. */
  function emailFlow(signup, address) {
    page(signup ? 'account.create_account' : 'account.set_or_reset_password', () => login());
    const email = input('account.email', 'email', address);
    email.required = true;
    const password = signup ? input('account.password', 'password') : null;
    if (password) {
      password.autocomplete = 'new-password';
      password.required = true;
      password.minLength = 8;
      node('p', t('age.before_signup'));
      node('p', t('account.choose_a_password_of_at_least_8'));
    }
    action(
      signup ? 'account.register' : 'account.send_password_setup_link',
      async () => {
        if (!email.reportValidity() || (password && !password.reportValidity())) return;
        const address = email.value.trim();
        const purpose = signup ? 'signup' : 'recover';
        const params = await challenge(purpose, address);
        const result = await request('/auth/v1/' + purpose + target, {
          email: address,
          ...params,
          ...(signup ? { password: password.value, data: { locale: contentLanguage } } : {}),
        });
        if (signup && result?.access_token) {
          localStorage.removeItem(pending);
          return profile(sessionFor(result, '', address), password.value);
        }
        page('account.check_your_email', () => login());
        node(
          'p',
          t(signup ? 'account.signup_confirmation_help' : 'account.recovery_link_help').replace(
            '{email}',
            address,
          ),
        );
        paste();
        if (signup)
          action('account.request_another_link', async () => {
            await request('/auth/v1/resend' + target, {
              email: address,
              type: 'signup',
              ...(await challenge(purpose, address)),
            });
            node('p', t('account.new_link_requested_check_your_inbox'));
          });
      },
      true,
    );
  }
  /** Offer only enabled providers, using PKCE and no implicit token fragments. */
  async function providers(active) {
    const settings = await request('/auth/v1/settings');
    if (!active()) return;
    for (const provider of ['google', 'facebook'])
      if (settings.external?.[provider]) {
        const button = action('account.continue_with', async () => {
          const url = new URL(config.url + '/auth/v1/authorize');
          url.search = new URLSearchParams({
            provider,
            redirect_to: redirect,
            ...(await challenge(provider)),
          }).toString();
          location.assign(url.href);
        });
        button.textContent += ' ' + (provider === 'google' ? 'Google' : 'Facebook');
      }
  }
  /** Do not import data-bearing journal modules on the sign-in page. */
  function login(message = '') {
    const active = page('app.name');
    if (!matchMedia('(display-mode: standalone)').matches) node('p', t('install')).className = 'hint';
    if (message) node('p', t(message));
    const email = input('account.email', 'email');
    email.required = true;
    const password = input('account.password', 'password');
    password.required = true;
    const sign = action(
      'common.sign_in',
      async () => {
        if (!email.reportValidity() || !password.reportValidity()) return;
        const response = await request('/auth/v1/token?grant_type=password', {
          email: email.value,
          password: password.value,
        });
        if (active()) await profile(sessionFor(response, '', email.value), password.value);
      },
      true,
    );
    password.onkeydown = (e) => {
      if (e.key === 'Enter') sign.click();
    };
    action('account.create_account', () => emailFlow(true, email.value));
    action('account.set_or_reset_password', () => emailFlow(false, email.value));
    if (options().saved) action('offline', () => lock());
    if (localStorage.getItem(pending)) paste();
    node('p', t('storage')).className = 'hint';
    providers(active).catch(() => {});
  }
  /** Authenticate the encrypted local record before deciding whether its verification is still fresh. */
  function lock() {
    page('account.journal_locked', () => login());
    const password = input('account.password', 'password');
    /** Distinguish invalid local secrets from unavailable network verification. */
    async function resume(value = undefined) {
      let vault;
      try {
        vault = await unlock(value);
      } catch {
        return error('invalid');
      }
      await enter(vault, true);
    }
    const open = action('account.open_journal', () => resume(password.value), true);
    password.onkeydown = (e) => {
      if (e.key === 'Enter') open.click();
    };
    if (options().platform) action('platform', () => resume());
  }
  if (code) return exchange(code).catch(() => login('account.sign_in_was_not_completed_please_retry'));
  if (options().saved) return lock();
  login();
}
