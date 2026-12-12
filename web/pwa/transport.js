/** Keep all network requests on the configured origin. Never follow an authenticated redirect. */
export function transport(config, send = fetch) {
  return async (path, body = undefined, token = '', method = body === undefined ? 'GET' : 'POST') => {
    const headers = { apikey: config.publishableKey, 'Content-Type': 'application/json' };
    if (token) headers['Authorization'] = 'Bearer ' + token;
    const response = await send(config.url + path, {
      method,
      headers,
      body: JSON.stringify(body),
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      signal: AbortSignal.timeout(25000),
    });
    const text = await response.text();
    if (text.length > 262144) throw Object.assign(Error('Response too large'), { status: 413 });
    const result = text ? JSON.parse(text) : null;
    if (!response.ok)
      throw Object.assign(Error('Request failed'), {
        status: response.status,
        code: result?.error_code || result?.code,
        reason: result?.message === 'pending_review_limit' ? result.message : null,
      });
    return result;
  };
}

/** Require a verified server identity, including on every refresh and email callback. */
export function sessionFor(response, expectedId = '', email = '') {
  const { user, access_token, refresh_token, expires_in } = response;
  if (
    !user?.email_confirmed_at ||
    !user.email ||
    !/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(user.id) ||
    (expectedId && user.id !== expectedId) ||
    (email && email.toLowerCase() !== user.email.toLowerCase()) ||
    !access_token ||
    !refresh_token ||
    !(expires_in > 0)
  )
    throw Object.assign(Error('Identity mismatch'), { status: 401 });
  return {
    id: user.id,
    access: access_token,
    refresh: refresh_token,
    expires: Date.now() + expires_in * 1000,
  };
}

/** Keep refresh rotation single-flight and recheck ownership, age and document acceptance before resuming. */
export function connect(request, account, save, invalidate) {
  let refreshing,
    retired = false;
  const { id } = account;
  /** Suppress late responses even when the previous operation succeeded remotely. */
  function guard() {
    if (retired) throw Object.assign(Error('Session closed'), { status: 401 });
  }
  /** Rotate only the refresh token belonging to this journal. */
  async function renew() {
    try {
      const result = await request('/auth/v1/token?grant_type=refresh_token', {
        refresh_token: account.refresh,
      });
      guard();
      Object.assign(account, sessionFor(result, id));
      await save();
    } catch (error) {
      if ([400, 401, 403].includes(error.status)) close();
      throw error;
    }
  }
  /** Reuse a concurrent renewal, including when a second expired request arrives late. */
  async function token(stale = '') {
    guard();
    if (account.expires < Date.now() + 60000 || account.access === stale) {
      refreshing ??= renew().finally(() => {
        refreshing = undefined;
      });
      await refreshing;
    }
    guard();
    return account.access;
  }
  /** Retry once only after the gateway explicitly rejected the old access token. */
  async function rpc(name, args = {}) {
    const path = '/rest/v1/rpc/angler_' + name;
    const first = await token();
    let result;
    try {
      result = await request(path, args, first);
    } catch (error) {
      if (error.status !== 401) throw error;
      result = await request(path, args, await token(first));
    }
    guard();
    return result;
  }
  /** Reject changed permissions instead of changing an open journal's identity in place. */
  async function verify() {
    const profile = await rpc('registration_profile');
    if (!profile?.current || profile.id !== id || profile.ageBand !== account.band) {
      close();
      throw Object.assign(Error('Registration changed'), { status: 403 });
    }
    account.verified = Date.now();
    await save();
  }
  /** Cancel outstanding replies and discard local unlock material before an optional remote logout. */
  function close() {
    if (retired) return;
    retired = true;
    invalidate();
  }
  return { rpc, verify, token, close, active: () => !retired };
}

/** Implement the same allowlist, body size limit and independent request lanes as JournalProfileRequests. */
export function profileBridge(allowed, rpc, reply, observe) {
  const lanes = [Promise.resolve(), Promise.resolve()];
  const depth = [0, 0];
  return (id, name, raw) => {
    let args;
    try {
      if (!allowed.includes(name) || typeof raw !== 'string') throw Error('Invalid operation');
      if (raw.length > 260000) {
        reply(id, 413, null);
        return true;
      }
      args = JSON.parse(raw);
      if (!args || typeof args !== 'object' || Array.isArray(args)) throw Error('Invalid arguments');
    } catch {
      reply(id, 400, null);
      return true;
    }
    const lane = Number(name === 'journal_sync' || name.startsWith('evidence_'));
    if (depth[lane] >= 25) {
      reply(id, 503, null);
      return true;
    }
    depth[lane]++;
    lanes[lane] = lanes[lane].then(async () => {
      try {
        const result = await rpc(name, args);
        observe(name, result);
        reply(id, 200, result);
      } catch (error) {
        reply(id, error.status || 503, error.reason || null);
      } finally {
        depth[lane]--;
      }
    });
    return true;
  };
}
