const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');
const { checkoutInput, getBillingOffer, startTestCheckout, stripeTestCheckoutUrl } = require('../dist/billing.js');

const raw = { requestId: 'e45fdfb9-6a0b-4406-a6cf-373eb34ad815', currency: 'usd', unitAmount: '1234', credits: '25' };
const config = { apiBase: 'https://api.example.com', siteKey: 'test-site', secretKey: 'test-only' };
const hosted = 'https://checkout.stripe.com/c/pay/cs_test_example#fidabc';

test('Checkout POST uses server-quoted integer values and rejects malformed form input', () => {
  assert.deepEqual(checkoutInput(raw), { ...raw, unitAmount: 1234, credits: 25 });
  for (const invalid of [
    { requestId: 'not-a-uuid' }, { currency: 'cny' }, { unitAmount: '1e3' },
    { unitAmount: '1.25' }, { unitAmount: '0' }, { credits: -1 }, { credits: '2147483648' },
  ]) assert.equal(checkoutInput({ ...raw, ...invalid }), undefined);
});

test('Only HTTPS test-mode Stripe hosted Checkout redirects are accepted', () => {
  assert.equal(stripeTestCheckoutUrl(hosted), hosted);
  for (const invalid of [
    'https://checkout.stripe.com.attacker.example/c/pay/cs_test_example',
    'https://checkout.stripe.com@attacker.example/c/pay/cs_test_example',
    'https://someone@checkout.stripe.com/c/pay/cs_test_example',
    'http://checkout.stripe.com/c/pay/cs_test_example',
    'https://checkout.stripe.com:444/c/pay/cs_test_example',
    'https://checkout.stripe.com/c/pay/cs_live_example',
    'https://checkout.stripe.com/c/pay/cs_test_example/extra',
  ]) assert.equal(stripeTestCheckoutUrl(invalid), undefined);
});

test('Billing fetches a signed test offer and sends the reviewed tuple', async () => {
  const payload = checkoutInput(raw);
  const available = await getBillingOffer(config, async (...req) => {
    assert.deepEqual(req, [config, 'GET', '/v1/payments/stripe/offer', '', true]);
    return Response.json({ mode: 'test', currency: 'usd', unitAmount: 1234, credits: 25 });
  });
  assert.equal(available.kind, 'available');
  assert.match(available.offer.displayAmount, /12\.34/);
  const success = await startTestCheckout(config, payload, async (...req) => {
    assert.deepEqual(req, [config, 'POST', '/v1/payments/stripe/checkout', JSON.stringify(payload), true, 20_000]);
    return Response.json({ checkoutUrl: hosted });
  });
  assert.deepEqual(success, { kind: 'redirect', url: hosted });
  const changed = await startTestCheckout(config, payload, async () => Response.json({ error: 'offer_changed' }, { status: 409 }));
  assert.deepEqual(changed, { kind: 'changed' });
  const closed = await startTestCheckout(config, payload, async () => Response.json({ error: 'checkout_unavailable' }, { status: 409 }));
  assert.deepEqual(closed, { kind: 'closed' });
  const disabled = await getBillingOffer(config, async () => Response.json({ error: 'payments_disabled' }, { status: 503 }));
  assert.deepEqual(disabled, { kind: 'disabled' });
  const badMode = await getBillingOffer(config, async () => Response.json({ mode: 'live', currency: 'usd', unitAmount: 1234, credits: 25 }));
  assert.deepEqual(badMode, { kind: 'unavailable' });
});

test('Billing route requires site-admin and CSRF; UI never accepts card data', () => {
  const index = readFileSync(join(__dirname, '../src/index.ts'), 'utf8');
  const template = readFileSync(join(__dirname, '../templates/acceptedwin_billing.html'), 'utf8');
  const billing = index.split('class Billing extends Handler {')[1].split('class Teacher')[0];
  assert.match(billing, /checkPriv\(PRIV\.PRIV_EDIT_SYSTEM\)/);
  assert.match(billing, /async post\(\)\s*\{\s*csrf\(this, true\)/);
  assert.match(template, /name="acceptedWinCsrf"/);
  assert.match(template, /这是测试账单，不会收费/);
  assert.doesNotMatch(template, /name="(?:card|cvc|pan)/);
});

test('Hydro billing handler actually rejects unauthorized and CSRF-missing requests and then redirects safely', async () => {
  const Module = require('node:module');
  const originalLoad = Module._load;
  let configReads = 0;
  const routes = new Map();
  class AccessDenied extends Error {}
  class Handler {
    constructor(admin, args, session) {
      this.admin = admin;
      this.args = args;
      this.session = session;
      this.response = {};
    }
    checkPriv(priv) {
      assert.equal(priv, 1);
      if (!this.admin) throw new AccessDenied();
    }
    url(name) { return '/' + name; }
  }
  const hydro = {
    Handler, PRIV: { PRIV_EDIT_SYSTEM: 1 }, PERM: { PERM_EDIT_DOMAIN: 1n },
    STATUS: {}, ValidationError: Error, AccessDeniedError: AccessDenied,
    db: { db: { collection: name => {
      assert.equal(name, 'acceptedwin.config');
      return { findOne: async () => { configReads++; return config; } };
    } } },
  };
  Module._load = function (id, ...args) {
    return id === 'hydrooj' ? hydro : originalLoad.call(this, id, ...args);
  };
  const savedFetch = global.fetch;
  try {
    require('../dist/index.js').apply({ Route: (name, path, handler) => routes.set(path, handler), injectUI() {}, on() {} });
    const Billing = routes.get('/manage/acceptedwin/billing');
    assert.ok(Billing);
    const blocked = new Billing(false, {}, {});
    assert.throws(() => blocked.prepare(), AccessDenied);
    assert.equal(configReads, 0);
    const csrfMissing = new Billing(true, raw, {});
    csrfMissing.prepare();
    await assert.rejects(csrfMissing.post(), AccessDenied);
    assert.equal(configReads, 0);
    let receivedInput;
    global.fetch = async (url, options) => {
      assert.match(options.headers['X-Accepted-Signature'], /^[a-f0-9]{64}$/);
      assert.equal(options.headers['X-Accepted-Site-Key'], config.siteKey);
      if (url.pathname.endsWith('/account')) {
        assert.equal(options.method, 'GET');
        return Response.json({ mode:'test',balance:17,costs:{weekly_report:1,testdata_gen:2},
          checkoutEnabled:true,orders:[],ledger:[],packages:['a','b','c'].map(id=>({id,label:id,currency:'usd',unitAmount:1234,credits:25,weeklyReports:25,testdataJobs:12})) });
      }
      assert.equal(url.pathname, '/v1/payments/stripe/checkout');
      receivedInput = JSON.parse(options.body);
      return Response.json({ checkoutUrl: hosted });
    };
    const session = {};
    const page = new Billing(true, {}, session);
    page.prepare();
    await page.get();
    assert.equal(page.response.template, 'acceptedwin_billing.html');
    assert.equal(page.response.body.state, 'available');
    assert.equal(page.response.body.account.plans[0].credits, 25);
    assert.match(session.acceptedWinCsrf, /^[a-f0-9]{64}$/);
    assert.equal(new Set(page.response.body.account.plans.map(p=>p.requestId)).size,3);
    const checkout = new Billing(true, {
      ...raw, packageId:"b",mode:"test",
      requestId: page.response.body.account.plans[1].requestId,
      acceptedWinCsrf: session.acceptedWinCsrf,
    }, session);
    checkout.prepare();
    await checkout.post();
    assert.equal(receivedInput.packageId,"b");
    assert.equal(receivedInput.requestId, page.response.body.account.plans[1].requestId);
    assert.equal(checkout.response.redirect, hosted);
    assert.equal(configReads, 2);
    const fetchOk=global.fetch;
    global.fetch=async(url,options)=>url.pathname.endsWith('/checkout')?new Response(null,{status:503}):fetchOk(url,options);
    await checkout.post();
    const retryCards=checkout.response.body.account.plans;
    assert.equal(retryCards[1].requestId,page.response.body.account.plans[1].requestId);
    assert.notEqual(retryCards[0].requestId,retryCards[1].requestId);
  } finally {
    global.fetch = savedFetch;
    Module._load = originalLoad;
  }
});

test('catalog currency and receipt links follow the signed site account', async () => {
  const {getBillingPage}=require('../dist/billing.js');
  const data={mode:'test',balance:14,costs:{weekly_report:3,testdata_gen:2},checkoutEnabled:false,next:'5-0',
    packages:['a','b','c'].map(id=>({id,label:id,currency:'jpy',unitAmount:650,credits:14,testdataJobs:7,weeklyReports:4})),
    orders:[{id:'local-order',package_id:'b',credits:14,amount_minor:650,currency:'jpy',credited_at:100,
      created_at:1,receipt_url:'https://pay.stripe.com.invalid/receipts/example'}],ledger:[]};
  const page=await getBillingPage(config,async(_config,method,path)=>{
    assert.equal(method,'GET');
    assert.equal(path,'/v1/payments/stripe/account/5-0');
    return Response.json(data);
  },'5-0');
  assert.equal(page.kind,'available');
  assert.match(page.account.plans[0].displayAmount,/650/);
  assert.equal(page.account.orders[0].receipt,undefined);
  assert.equal(page.account.checkoutEnabled,false);
  assert.equal(page.account.next,'5-0');
  assert.equal(checkoutInput({...raw,currency:'jpy',packageId:'b',mode:'test'}).currency,'jpy');
  assert.equal(stripeTestCheckoutUrl(hosted,'live'),undefined);
  assert.deepEqual(await getBillingPage(config,()=>{throw new Error('unexpected request')},'../other'),{kind:'unavailable'});
});

test('each card keeps its retry key and bfcache distinguishes a fresh purchase from resuming',()=>{
  const vm=require('node:vm');
  const listeners=[];
  const cards=['trial','standard','school'].map(id=>{
    const key={value:id},resume={hidden:true,focus(){}},primary={disabled:true,focus(){}};
    const card = {
      elements:{requestId:key},resume,primary,
      querySelector:selector=>selector==='[data-aw-resume]'?resume:primary,
      addEventListener(_,fn){this.submit=fn;},
      requestSubmit(button){assert.equal(submit(this,button),false);},
    };
    primary.form=resume.form=card;
    return card;
  });
  const script=readFileSync(join(__dirname,'../templates/partials/acceptedwin_checkout.html'),'utf8').replace(/<\/?script>/g,'');
  let dialogSubmit;
  const dialog={
    showModal(){this.open=true;},
    close(){this.open=false;},
    querySelector(){return {addEventListener(_,fn){dialogSubmit=fn;}};},
    addEventListener(_,fn){this.onClose=fn;},
  };
  function choose(value) {
    assert.ok(dialog.open);
    dialogSubmit({submitter:{value},preventDefault(){}});
    assert.equal(dialog.open,false);
  }
  vm.runInNewContext(script,{document:{getElementById:()=>dialog,querySelectorAll:()=>cards},window:{addEventListener:(_,fn)=>listeners.push(fn)},crypto:require('node:crypto')});
  const orders=new Map();
  function submit(card,button=null) {
    let prevented=false;card.submit({submitter:button,preventDefault(){prevented=true;}});
    if (!prevented) orders.set(card.elements.requestId.value,card);
    return prevented;
  }
  function confirm(card, button) {
    assert.equal(submit(card,button),true);
    choose('continue');
  }
  assert.equal(submit(cards[2]),true);
  choose('cancel');
  assert.equal(orders.size,0);
  assert.equal(cards[2].elements.requestId.value,'school');
  // A second attempt can open even before the prior close notification arrives.
  assert.equal(submit(cards[0]),true);
  dialog.onClose();
  assert.equal(orders.size,0);
  choose('continue');
  assert.equal(orders.size,1);
  assert.equal(submit(cards[0]),true);
  assert.equal(dialog.open,false);
  listeners.forEach(fn=>fn({persisted:true}));
  confirm(cards[1]);
  assert.equal(orders.size,2);
  confirm(cards[0],cards[0].resume);
  assert.equal(orders.size,2);
  listeners.forEach(fn=>fn({persisted:true}));
  confirm(cards[0]);
  assert.equal(orders.size,3);
});
