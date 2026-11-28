const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const { setImmediate: nextTurn } = require('node:timers/promises');
const { JSDOM } = require('jsdom');

// Exercise the rendered profile, native checkout and payout confirmation through the production RPC bridge.
test('localized credit checkout and verified payout lifecycle use separate units and explicit user actions', async (t) => {
  const assets = resolve(__dirname, '../app/src/main/assets');
  const dom = new JSDOM(readFileSync(resolve(assets, 'index.html'), 'utf8'), { url: 'https://journal.test/' });
  const { window } = dom;
  const writes = [], purchases = [];
  let refreshes = 0, active = true, navigations = 0;
  window.PlayMarket = { refresh() { refreshes++; }, buy(sku) { purchases.push(sku); } };
  window.Device = {
    localeTag: () => 'en-GB',
    profileRequest(id, operation, raw) {
      assert.equal(operation, 'commerce');
      writes.push({ id, ...JSON.parse(raw) });
    },
  };
  for (const [key, value] of Object.entries({
    window, document: window.document, Device: window.Device,
    fetch: async (file) => ({ ok: true, json: async () => JSON.parse(readFileSync(resolve(assets, file), 'utf8')) }),
  })) {
    const previous = globalThis[key];
    globalThis[key] = value;
    t.after(() => { if (previous === undefined) delete globalThis[key]; else globalThis[key] = previous; });
  }
  window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  window.HTMLDialogElement.prototype.close = function () { this.open = false; };
  t.after(() => window.close());
  const { loadDictionary, label } = await import('../app/src/main/assets/i18n.js');
  await loadDictionary();
  const { walletPanel, settlementMoney, estimate } = await import('../app/src/main/assets/commerce.js');
  const dictionary = JSON.parse(readFileSync(resolve(assets, 'strings-en.json'), 'utf8'));
  const panel = document.createElement('section');
  panel.id = 'commerce-wallet';
  document.getElementById('screen').append(panel);
  const view = { active: () => active, dispose() {} };
  const nav = { show() { navigations++; } };
  const wallet = {
    mode: 'live', balance: 60, welcomeBalance: 10, earned: 1800,
    pendingCredits: 20, requested: 0, paid: 0, published: 3, priorPayout: false,
    currency: 'GBP', currencyExponent: 2, payoutMinimum: 1000,
    recipient: { status: 'missing' }, payoutHistory: [],
  };
  /** Replace the previous wallet and its native listener before exercising another server state. */
  function render(changes = {}) {
    view.dispose();
    panel.replaceChildren();
    walletPanel(view, nav, { ...wallet, ...changes });
  }
  /** Resolve the one asynchronous operation using the same bridge callback as Android. */
  async function reply(request, status = 200, body = {}) {
    window.profileReply(request.id, status, body);
    await nextTurn();
  }
  /** Accept the currently open payout dialog through its actual button handler. */
  async function confirm() {
    document.getElementById('confirmation-accept').click();
    await nextTurn();
  }

  assert.equal(settlementMoney(1234, wallet), '£12.34');
  assert.match(settlementMoney(1234, { ...wallet, currency: 'EUR' }), /12\.34/);
  assert.match(settlementMoney(1200, { ...wallet, currency: 'JPY', currencyExponent: 0 }), /1,200/);
  assert.equal(settlementMoney(1000, {}), dictionary['commerce.earnings_unavailable']);
  assert.equal(settlementMoney(NaN, wallet), dictionary['commerce.earnings_unavailable']);
  assert.equal(estimate(), dictionary['commerce.estimate']);
  assert.doesNotMatch(estimate(), /CZK|1\.21|15%/);

  render();
  assert.equal(panel.querySelector('#commerce-payout'), null, 'Unverified destinations must not expose payout');
  assert.equal(panel.querySelector('details').open, false, 'Buyer controls remain separate from author settlement');
  window.playMarketResult('prices', { credits_50: { credits: 50, price: '£1.99', currency: 'GBP', priceMicros: 1990000 } });
  const pack = [...panel.querySelectorAll('button')].find((node) => node.textContent.includes('£1.99'));
  assert.ok(pack.textContent.includes('50'));
  pack.click();
  assert.deepEqual(purchases, ['credits_50']);
  assert.doesNotMatch(panel.textContent, /CZK|1 credit =/);

  const form = panel.querySelector('form');
  const country = form.querySelector('select');
  assert.equal(country.required, true);
  country.value = 'GB';
  form.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
  form.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
  assert.equal(writes.length, 1, 'A pending verification request cannot be double-submitted');
  assert.deepEqual({ op: writes[0].op, args: writes[0].args }, { op: 'payout_profile', args: { country: 'GB' } });
  await reply(writes[0]);
  assert.equal(navigations, 1);

  render({ recipient: { status: 'pending', country: 'GB', requestId: 'verification-123' } });
  assert.equal(panel.querySelector('form'), null);
  assert.equal(panel.querySelector('#commerce-payout'), null);
  assert.match(panel.querySelector('a').href, /verification-123/);

  render({ recipient: { status: 'suspended', country: 'GB', requestId: 'suspended-123' } });
  assert.ok(panel.querySelector('form'), 'A suspended destination can request another verification');

  const recipient = { status: 'verified', country: 'GB', destinationLabel: 'Bank <img src=x onerror=alert(1)>' };
  render({ recipient });
  assert.equal(panel.querySelector('img'), null, 'Provider labels must remain text');
  assert.ok(panel.textContent.includes(recipient.destinationLabel));
  const payout = panel.querySelector('#commerce-payout');
  assert.ok(payout, 'The configured GBP threshold permits the payout');
  payout.click();
  assert.equal(document.getElementById('confirmation-message').textContent, '£18.00');
  document.getElementById('confirmation-cancel').click();
  await nextTurn();
  assert.equal(writes.length, 1);
  payout.click();
  await confirm();
  assert.equal(writes[1].op, 'payout');
  assert.equal(payout.disabled, true);
  await reply(writes[1]);

  const history = ['requested', 'exported', 'paid', 'cancelled', 'rejected', 'failed'].map((status, index) => ({
    id: 'payout-' + index, status, amount: 1800, currency: 'GBP', requestedAt: '2026-01-03T12:00:00Z',
  }));
  render({ recipient, requested: 1800, payoutHistory: history });
  assert.equal(panel.querySelector('#commerce-payout'), null);
  const historyRows = [...panel.querySelectorAll('.payout-history li')];
  assert.equal(historyRows.length, 6);
  assert.ok(historyRows[1].textContent.includes(label('commerce.payout_exported')));
  assert.equal(panel.querySelectorAll('.payout-history button').length, 1, 'Only unexported requests can be cancelled');
  historyRows[0].querySelector('button').click();
  await confirm();
  assert.deepEqual({ op: writes[2].op, args: writes[2].args }, { op: 'cancel_payout', args: { payout: 'payout-0' } });
  active = false;
  const beforeReply = navigations;
  await reply(writes[2]);
  assert.equal(navigations, beforeReply, 'A retired wallet must not reopen after its response');
  active = true;

  const previousRefreshes = refreshes;
  render({ mode: 'off', recipient, payoutHistory: history });
  assert.equal(refreshes, previousRefreshes, 'A closed store must not start checkout');
  assert.equal(panel.querySelectorAll('.payout-history li').length, 6, 'Closing sales does not hide payout history');
  assert.equal(panel.querySelector('#commerce-payout'), null);
  view.dispose();
});
