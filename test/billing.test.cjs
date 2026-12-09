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
  assert.match(template, /不会收取真实费用/);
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
      if (url.pathname.endsWith('/offer')) {
        assert.equal(options.method, 'GET');
        return Response.json({ mode: 'test', currency: 'usd', unitAmount: 1234, credits: 25 });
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
    assert.equal(page.response.body.offer.credits, 25);
    assert.match(session.acceptedWinCsrf, /^[a-f0-9]{64}$/);
    const checkout = new Billing(true, {
      ...raw,
      requestId: page.response.body.requestId,
      acceptedWinCsrf: session.acceptedWinCsrf,
    }, session);
    checkout.prepare();
    await checkout.post();
    assert.equal(receivedInput.requestId, page.response.body.requestId);
    assert.equal(checkout.response.redirect, hosted);
    assert.equal(configReads, 2);
  } finally {
    global.fetch = savedFetch;
    Module._load = originalLoad;
  }
});
