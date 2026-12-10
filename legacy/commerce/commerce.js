import { rpc, failure } from '../../app/src/main/assets/profile-api.js';
import { by, t, confirmAction, toast } from '../../app/src/main/assets/ui.js';
import { languageTag } from '../../app/src/main/assets/i18n.js';

/** Route a store operation through the authenticated commerce RPC. */
const dispatch = (op, args = {}) => rpc('commerce', { op, args });
/** Format actual settled minor units in the ledger currency, without pricing a credit in cash. */
export function settlementMoney(amount, wallet) {
  if (
    !Number.isSafeInteger(amount) ||
    !/^[A-Z]{3}$/.test(wallet.currency || '') ||
    !Number.isInteger(wallet.currencyExponent) ||
    wallet.currencyExponent < 0 ||
    wallet.currencyExponent > 3
  )
    return t('commerce.earnings_unavailable');
  return new Intl.NumberFormat(languageTag, {
    style: 'currency',
    currency: wallet.currency,
    minimumFractionDigits: wallet.currencyExponent,
    maximumFractionDigits: wallet.currencyExponent,
  }).format(amount / 10 ** wallet.currencyExponent);
}
/** Choose the Play store flow when the Android billing bridge is present. */
export const playEdition = () => !!window.PlayMarket;
/** Read the wallet and the optional offer's commercial enrollment state. */
export const commerceStatus = (offer) => dispatch('status', offer ? { offer } : {});
/** Request the next page of commercial offers for the selected water. */
export const commerceDiscover = (water, cursor) => dispatch('discover', { water, cursor });
/** Submit the seller's offer through the commercial store dispatcher. */
export const commercePublish = (args) => dispatch('publish', args);
/** Send the displayed revision, price and paid-credit amount with the purchase. */
export const commerceBuy = (offer, revision, price, paid) =>
  dispatch('buy', { offer, revision, price, paid });

/** Quote the server's welcome-first allocation, preserving one paid credit for limited stock. */
export function purchaseFunding(wallet, price, limit) {
  if (
    !Number.isSafeInteger(wallet?.balance) ||
    !Number.isSafeInteger(wallet.welcomeBalance) ||
    wallet.welcomeBalance < 0 ||
    wallet.welcomeBalance > wallet.balance
  )
    return null;
  const welcome = Math.min(wallet.welcomeBalance, limit == null ? price : price - 1);
  const paid = price - welcome;
  return { welcome, paid, available: wallet.balance - wallet.welcomeBalance >= paid };
}
/** Explain settlement without inventing a fixed exchange rate for a credit. */
export const estimate = () => t('commerce.estimate');
/** Require confirmation before enrolling an existing offer in real-money settlement. */
export function enrollment(view, nav, item) {
  const node = by('commerce-enroll');
  if (!node) return;
  node.onclick = async () => {
    if (
      !(await confirmAction({
        title: t('commerce.enroll'),
        message: t('commerce.split') + ' ' + t('commerce.price') + ' · ' + item.price + '. ' + estimate(),
        accept: t('commerce.enroll'),
      }))
    )
      return;
    try {
      await dispatch('enroll', { offer: item.id, revision: item.revision });
      if (view.active()) nav.show();
    } catch (error) {
      toast(failure(error));
    }
  };
}
/** Insert the available credit balance into the wallet's localized label. */
const balanceText = (amount) => t('commerce.balance').replace('{amount}', String(amount));

/** Billing, inventory and account balance arrive independently. Each updates its own message. */
function bindPlayCheckout(panel, view, balanceLine) {
  const prices = document.createElement('div');
  const status = document.createElement('p');
  status.setAttribute('role', 'status');
  const retry = document.createElement('button');
  retry.type = 'button';
  retry.className = 'secondary';
  retry.textContent = t('common.retry');
  retry.hidden = true;
  panel.append(prices, status, retry);

  const messages = { catalog: '', inventory: '', receipts: '', checkout: '', balance: '' };
  let retryReceipt = false;
  let balanceRequest = 0;
  /** Merge independent checkout messages without clearing another outstanding failure. */
  function render() {
    status.textContent = Object.values(messages).filter(Boolean).join(' ');
    retry.hidden = !(messages.catalog || messages.inventory || retryReceipt || messages.balance);
  }

  /** Apply the newest wallet response only while its requesting view is active. */
  async function refreshBalance() {
    const request = ++balanceRequest;
    try {
      const wallet = await commerceStatus();
      if (!view.active() || request !== balanceRequest) return;
      balanceLine.textContent = balanceText(wallet.balance);
      messages.balance = '';
    } catch {
      if (!view.active() || request !== balanceRequest) return;
      messages.balance = t('commerce.balance_unavailable');
    }
    render();
  }

  /** Bind each purchase button to the SKU returned by the billing catalogue. */
  function showPrices(items) {
    prices.replaceChildren();
    for (const [sku, quote] of Object.entries(items).sort((a, b) => a[1].credits - b[1].credits)) {
      const buy = document.createElement('button');
      buy.type = 'button';
      buy.textContent = t('commerce.pack')
        .replace('{count}', String(quote.credits))
        .replace('{price}', quote.price);
      buy.onclick = () => {
        messages.checkout = '';
        render();
        window.PlayMarket.buy(sku);
      };
      prices.append(buy);
    }
  }

  /** Route native billing events to their own checkout, inventory, receipt or balance status. */
  function report(event, items) {
    if (!view.active()) return;
    switch (event) {
      case 'prices':
        messages.catalog = '';
        showPrices(items);
        break;
      case 'unavailable':
        messages.catalog = t('commerce.unavailable');
        prices.replaceChildren();
        break;
      case 'inventoryUnavailable':
        messages.inventory = t('commerce.purchase_unavailable');
        break;
      case 'inventoryLoaded':
        messages.inventory = '';
        refreshBalance();
        break;
      case 'purchases':
        retryReceipt = items.retry;
        messages.receipts = [
          items.pending && t('commerce.payment_pending'),
          items.verifying && t('commerce.verifying'),
          items.retry && t('commerce.delivery_retry'),
        ]
          .filter(Boolean)
          .join(' ');
        break;
      case 'balanceChanged':
        refreshBalance();
        break;
      case 'checkoutUnavailable':
        messages.checkout = t('commerce.checkout_unavailable');
        break;
      case 'cancelled':
        messages.checkout = t('commerce.cancelled');
        break;
      default:
        return;
    }
    render();
  }

  retry.onclick = () => {
    if (messages.balance) refreshBalance();
    window.PlayMarket.refresh();
  };
  window.playMarketResult = report;
  const dispose = view.dispose;
  view.dispose = () => {
    if (window.playMarketResult === report) delete window.playMarketResult;
    dispose();
  };
  window.PlayMarket.refresh();
}

/** Append plain informational text without treating provider labels or reasons as markup. */
function walletLine(panel, text) {
  const paragraph = document.createElement('p');
  paragraph.textContent = text;
  panel.append(paragraph);
  return paragraph;
}

/** Execute one wallet change at a time and refresh only the view that submitted it. */
async function walletChange(view, nav, control, op, args = {}) {
  if (control.disabled || !view.active()) return;
  control.disabled = true;
  try {
    await dispatch(op, args);
    if (view.active()) nav.show();
  } catch (error) {
    if (view.active()) toast(failure(error));
  } finally {
    control.disabled = false;
  }
}

/** Render a provider-verification request while leaving sensitive destination details with the provider. */
function recipientPanel(panel, view, nav, recipient, editable) {
  recipient ??= { status: 'missing' };
  const title = document.createElement('h3');
  title.textContent = t('commerce.recipient');
  panel.append(title);
  const statuses = ['missing', 'pending', 'verified', 'rejected', 'suspended'];
  const status = statuses.includes(recipient.status) ? recipient.status : 'missing';
  walletLine(panel, t('commerce.recipient_' + status));
  if (recipient.destinationLabel) walletLine(panel, recipient.destinationLabel);
  if (recipient.requestId && status !== 'verified') {
    const support = document.createElement('a');
    support.href =
      'mailto:info@horistum.com?subject=' + encodeURIComponent('Payout verification ' + recipient.requestId);
    support.textContent = t('commerce.recipient_support');
    panel.append(support);
  }
  if (!editable || !['missing', 'rejected', 'suspended'].includes(status)) return;
  walletLine(panel, t('commerce.recipient_help'));
  const form = document.createElement('form');
  form.id = 'commerce-recipient-form';
  const label = document.createElement('label');
  label.htmlFor = 'commerce-recipient-country';
  label.textContent = t('commerce.recipient_country');
  const select = document.createElement('select');
  select.id = 'commerce-recipient-country';
  select.required = true;
  const empty = document.createElement('option');
  empty.value = '';
  empty.textContent = t('commerce.choose_country');
  select.append(empty);
  const regions = new Intl.DisplayNames([languageTag], { type: 'region' });
  const codes = [
    'AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT',
    'BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH',
    'ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT',
    'HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS',
    'LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI',
    'NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG',
    'SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG',
    'UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW',
  ]
    .join(' ')
    .split(' ');
  const countries = codes.map((code) => [code, regions.of(code) || code]);
  countries.sort((a, b) => a[1].localeCompare(b[1], languageTag));
  for (const [code, name] of countries) {
    const option = document.createElement('option');
    option.value = code;
    option.textContent = name;
    option.selected = code === recipient.country;
    select.append(option);
  }
  const submit = document.createElement('button');
  submit.type = 'submit';
  submit.className = 'secondary';
  submit.textContent = t('commerce.recipient_request');
  form.append(label, select, submit);
  form.onsubmit = (event) => {
    event.preventDefault();
    if (!form.reportValidity()) return;
    walletChange(view, nav, submit, 'payout_profile', { country: select.value });
  };
  panel.append(form);
}

/** Show durable payout outcomes and allow cancellation only before an instruction is exported. */
function payoutHistory(panel, view, nav, data) {
  const title = document.createElement('h3');
  title.textContent = t('commerce.payout_history');
  panel.append(title);
  if (!data.payoutHistory?.length) {
    walletLine(panel, t('commerce.payout_history_empty'));
    return;
  }
  const list = document.createElement('ol');
  list.className = 'payout-history';
  for (const payout of data.payoutHistory) {
    const item = document.createElement('li');
    const statuses = ['requested', 'exported', 'paid', 'cancelled', 'rejected', 'failed'];
    const status = statuses.includes(payout.status) ? payout.status : 'unknown';
    walletLine(
      item,
      t('commerce.payout_' + status) +
        ' · ' +
        settlementMoney(payout.amount, {
          currency: payout.currency,
          currencyExponent: data.currencyExponent,
        }),
    );
    const date = new Date(payout.requestedAt);
    if (Number.isFinite(date.getTime()))
      walletLine(item, new Intl.DateTimeFormat(languageTag, { dateStyle: 'medium' }).format(date));
    if (status === 'failed' || status === 'rejected') walletLine(item, t('commerce.payout_retry_help'));
    if (status === 'requested') {
      const cancel = document.createElement('button');
      cancel.type = 'button';
      cancel.className = 'secondary';
      cancel.textContent = t('commerce.payout_cancel');
      cancel.onclick = async () => {
        if (
          !(await confirmAction({
            title: t('commerce.payout_cancel'),
            message: t('commerce.payout_cancel_confirm'),
            accept: t('commerce.payout_cancel'),
          }))
        )
          return;
        await walletChange(view, nav, cancel, 'cancel_payout', { payout: payout.id });
      };
      item.append(cancel);
    }
    list.append(item);
  }
  panel.append(list);
}

/** Keep credit spending prominent and group author settlement and verification in an expandable section. */
export function walletPanel(view, nav, data) {
  const panel = by('commerce-wallet');
  if (!panel) return;
  walletLine(panel, t('commerce.' + (data.mode === 'test' ? 'test' : data.mode === 'off' ? 'off' : 'live')));
  walletLine(panel, t('commerce.welcome'));
  const balanceLine = walletLine(panel, balanceText(data.balance));
  if (data.mode !== 'off') bindPlayCheckout(panel, view, balanceLine);
  const earnings = document.createElement('details');
  const summary = document.createElement('summary');
  summary.textContent = t('commerce.author_wallet');
  earnings.append(summary);
  walletLine(earnings, t('commerce.earned').replace('{amount}', settlementMoney(data.earned, data)));
  walletLine(earnings, t('commerce.pending').replace('{amount}', String(data.pendingCredits)));
  walletLine(earnings, t('commerce.requested').replace('{amount}', settlementMoney(data.requested, data)));
  walletLine(earnings, t('commerce.paid').replace('{amount}', settlementMoney(data.paid, data)));
  walletLine(earnings, t('commerce.split'));
  walletLine(earnings, estimate());
  walletLine(
    earnings,
    t('commerce.threshold')
      .replace('{amount}', settlementMoney(data.payoutMinimum, data))
      .replace('{count}', String(data.published)),
  );
  recipientPanel(earnings, view, nav, data.recipient, data.mode !== 'off' && !data.requested);
  if (
    data.mode !== 'off' &&
    data.recipient?.status === 'verified' &&
    Number.isSafeInteger(data.payoutMinimum) &&
    data.payoutMinimum > 0 &&
    Number.isSafeInteger(data.earned) &&
    data.earned >= data.payoutMinimum &&
    !data.requested &&
    (data.priorPayout || data.published >= 3)
  ) {
    const payout = document.createElement('button');
    payout.id = 'commerce-payout';
    payout.type = 'button';
    payout.className = 'secondary';
    payout.textContent = t('commerce.payout');
    earnings.append(payout);
    payout.onclick = async () => {
      if (
        !(await confirmAction({
          title: t('commerce.payout'),
          message: settlementMoney(data.earned, data),
          accept: t('commerce.payout'),
        }))
      )
        return;
      await walletChange(view, nav, payout, 'payout');
    };
  }
  payoutHistory(earnings, view, nav, data);
  panel.append(earnings);
}
