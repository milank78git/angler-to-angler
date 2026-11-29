const test=require('node:test');
const assert=require('node:assert/strict');
const {fulfill,digest}=require('../supabase/functions/play-purchase/verify.mjs');

/** Build a provider-shaped completed receipt without embedding any client-supplied price. */
async function regionalReceipt(holder, sku, region, testPurchase = false) {
  return {orderId:'GPA.fixture-order',purchaseStateContext:{purchaseState:'PURCHASED'},
    ...(testPurchase ? {testPurchaseContext:{fopType:'TEST'}} : {}),
    obfuscatedExternalAccountId:await digest(holder),regionCode:region,
    productLineItem:[{productId:sku,productOfferDetails:{purchaseOptionId:'standard',quantity:1,
      refundableQuantity:1,consumptionState:'CONSUMPTION_STATE_YET_TO_BE_CONSUMED'}}]};
}

test('regional purchases and legacy receipts grant only the product verified by Google',async()=>{
  const holder='regional-buyer';
  for (const [sku,region] of [['credits_50','GB'],['credits_100','DE'],['credits_50','JP'],
    ['credits_100','US'],['credits_50_czk','CZ'],['credits_100_czk','CZ']]) {
    const token=`fixture-${sku}-${region}`, receipt=await regionalReceipt(holder,sku,region), events=[];
    const args={holder,token,mode:'live',lookup:async value=>{assert.equal(value,token);return receipt;},
      credit:async value=>events.push(['credit',value]), consume:async (...values)=>events.push(['consume',...values]),
      // These forged client fields must have no effect on the durable grant.
      sku:'credits_1000000',credits:1000000,price:0,currency:'CZK'};
    await fulfill(args);
    assert.deepEqual(events,[['credit',{holder,mode:'live',sku,order:receipt.orderId,hash:await digest(token)}],
      ['consume',sku,token]]);
  }
});

test('international billing rejects unsupported or ineligible receipts before any grant or consumption',async()=>{
  const holder='regional-buyer';
  const changes=[
    receipt=>{receipt.productLineItem[0].productId='credits_500';},
    receipt=>{receipt.productLineItem.push(receipt.productLineItem[0]);},
    receipt=>{receipt.productLineItem=[null];},
    receipt=>{receipt.productLineItem[0].productOfferDetails.quantity=2;},
    receipt=>{receipt.productLineItem[0].productOfferDetails.quantity='1';},
    receipt=>{receipt.productLineItem[0].productOfferDetails.refundableQuantity=0;},
    receipt=>{receipt.productLineItem[0].productOfferDetails.rentOfferDetails={};},
    receipt=>{receipt.productLineItem[0].productOfferDetails.preorderOfferDetails={};},
    receipt=>{receipt.productLineItem[0].productOfferDetails.offerId='introductory-discount';},
    receipt=>{receipt.productLineItem[0].productOfferDetails.consumptionState='UNKNOWN';},
    receipt=>{receipt.regionCode='gb';},
    receipt=>{receipt.regionCode='GBR';},
    receipt=>{receipt.regionCode='';},
    receipt=>{receipt.regionCode=null;},
    receipt=>{receipt.purchaseStateContext.purchaseState='PENDING';},
    receipt=>{receipt.purchaseStateContext.purchaseState='CANCELLED';},
    receipt=>{receipt.obfuscatedExternalAccountId='different-account';},
    receipt=>{receipt.orderId='';},
    receipt=>{receipt.orderId=123;},
    receipt=>{receipt.testPurchaseContext={fopType:'TEST'};},
  ];
  for (const mutate of changes) {
    const receipt=await regionalReceipt(holder,'credits_50','GB');
    mutate(receipt);
    await assert.rejects(fulfill({holder,token:'fixture',mode:'live',lookup:async()=>receipt,
      credit:async()=>assert.fail('Ineligible purchase credited'),consume:async()=>assert.fail('Ineligible purchase consumed')}),
      /Ineligible purchase|Unsupported product/);
  }
  for (const token of ['',null,42,'x'.repeat(4097)]) {
    await assert.rejects(fulfill({holder,token,mode:'live',lookup:async()=>assert.fail('Invalid token reached Google')}),/Invalid request/);
  }
  const live=await regionalReceipt(holder,'credits_50','GB');
  await assert.rejects(fulfill({holder,token:'fixture',mode:'test',lookup:async()=>live}),/Ineligible purchase/);
});

test('verified test pack, replay after consume failure, mismatched account, pending, refund and wrong environment',async()=>{
  const holder='fixture-customer', token='fixture-token', ledger=new Map(), events=[];
  const offer={quantity:1,refundableQuantity:1,consumptionState:'CONSUMPTION_STATE_YET_TO_BE_CONSUMED'};
  const receipt={orderId:'fixture-order',purchaseStateContext:{purchaseState:'PURCHASED'},testPurchaseContext:{fopType:'TEST'},
    obfuscatedExternalAccountId:await digest(holder),regionCode:'CZ',productLineItem:[{productId:'credits_50_czk',productOfferDetails:offer}]};
  const args={holder,token,mode:'test',lookup:async()=>receipt,credit:async a=>{events.push('credit');ledger.set(a.hash,a);},
    consume:async()=>{events.push('consume');throw Error('lost connection');}};
  await assert.rejects(fulfill(args));
  args.consume=async()=>{events.push('consume');offer.consumptionState='CONSUMPTION_STATE_CONSUMED';};
  await fulfill(args);await fulfill(args);
  assert.deepEqual(events,['credit','consume','credit','consume','credit']);assert.equal(ledger.size,1);
  await assert.rejects(fulfill({...args,holder:'other'}));await assert.rejects(fulfill({...args,mode:'live'}));
  offer.refundableQuantity=0;await assert.rejects(fulfill(args));offer.refundableQuantity=1;
  receipt.purchaseStateContext.purchaseState='PENDING';await assert.rejects(fulfill(args));
  assert.equal(events.length,5);
});

test('authenticated push delivery handles app-closed completion, separate stores and full refunds',async()=>{
  const {processNotification}=require('../supabase/functions/play-purchase/verify.mjs');
  const holder='push-owner', token='push-token', account=await digest(holder);
  const sku='credits_50', grants=[], voids=[];
  const receipt={obfuscatedExternalAccountId:account,orderId:'fixture',regionCode:'GB',testPurchaseContext:{},
    purchaseStateContext:{purchaseState:'PURCHASED'},productLineItem:[{productId:sku,productOfferDetails:{
      quantity:1,refundableQuantity:1,consumptionState:'CONSUMPTION_STATE_YET_TO_BE_CONSUMED'}}]};
  const services={mode:'test',lookup:async t=>{assert.equal(t,token);return receipt;},
    resolveHolder:async binding=>binding===account?holder:null,credit:async a=>grants.push(a),consume:async()=>{},
    voidReceipt:async h=>voids.push(h)};
  const envelope={packageName:'app.anglers.journal',oneTimeProductNotification:{notificationType:1,sku,purchaseToken:token}};
  await processNotification(envelope,services);
  await processNotification(envelope,{...services,mode:'live'});
  await processNotification({...envelope,packageName:'other.app'},services);
  await processNotification({...envelope,testNotification:{}},services);
  assert.equal(grants.length,1);assert.equal(grants[0].holder,holder);
  await processNotification({...envelope,voidedPurchaseNotification:{productType:2,refundType:1,purchaseToken:token}},services);
  assert.deepEqual(voids,[await digest(token)]);
});

test('authenticated push terminates malformed messages and retries unavailable dependencies', async () => {
  const { deliverPush } = require('../supabase/functions/play-purchase/verify.mjs');
  const subscription = 'projects/p/subscriptions/receipts', warnings = [];
  const token = 'fixture-once', sku = 'credits_50_czk';
  const event = { packageName: 'app.anglers.journal', oneTimeProductNotification: { notificationType: 1, sku, purchaseToken: token } };
  const envelope = (payload, topic = subscription) => new Request('https://example.invalid', {
    method: 'POST', body: JSON.stringify({ subscription: topic, message: { data: btoa(JSON.stringify(payload)) } }),
  });
  const services = { mode: 'test', lookup: async () => { throw Error('temporarily unavailable'); } };
  const run = request => deliverPush(request, subscription, services, message => warnings.push(message));
  assert.equal(await run(envelope(event, 'other')), 403);
  assert.equal(await run(new Request('https://example.invalid', { method: 'POST', body: '{' })), 204);
  assert.equal(await run(envelope({ ...event, oneTimeProductNotification: { notificationType: 1, sku } })), 204);
  await assert.rejects(run(envelope(event)), /unavailable/);
  services.lookup = async () => { throw Object.assign(new Error('expired'), {response: {status: 410}}); };
  assert.equal(await run(envelope(event)), 204);
  const rejected = (status, reason) => async () => {
    throw Object.assign(new Error('Play lookup failed'), {response: {status, data: {error: {errors: [{reason}]}}}});
  };
  for (const reason of ['purchaseTokenMismatch', 'invalidValue']) {
    services.lookup = rejected(400, reason);
    assert.equal(await run(envelope(event)), 204);
  }
  for (const status of [400, 401, 403, 404, 429, 500]) {
    services.lookup = rejected(status, 'unknown');
    await assert.rejects(run(envelope(event)), /Play lookup failed/);
  }
  services.lookup = async () => ({purchaseStateContext: {purchaseState: 'PENDING'}});
  await assert.rejects(run(envelope(event)), /not ready/);
  assert.ok(warnings.length >= 2 && warnings.every(message => !message.includes(token)));
});
