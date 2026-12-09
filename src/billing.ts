import { type Connection, request } from './client';

const path = '/v1/payments/stripe';
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
type Shape = Record<string, unknown>;
type TestOffer = { mode: 'test'; currency: 'usd'; unitAmount: number; credits: number };
export type BillingOffer = TestOffer & { displayAmount: string };
export type OfferResult =
  | { kind: 'available'; offer: BillingOffer }
  | { kind: 'disabled' | 'unavailable' };
type CheckoutResult =
  | { kind: 'redirect'; url: string }
  | { kind: 'changed' | 'closed' | 'disabled' | 'unavailable' };

function shape(data: unknown): Shape | undefined {
  return data && typeof data === 'object' && !Array.isArray(data) ? data as Shape : undefined;
}
function positiveInt(x: unknown): x is number {
  return typeof x === 'number' && Number.isSafeInteger(x) && x > 0;
}
function offerFrom(input: unknown): TestOffer | undefined {
  const v = shape(input);
  if (!v || v.mode !== 'test' || v.currency !== 'usd'
    || !positiveInt(v.unitAmount) || !positiveInt(v.credits)) return;
  if (v.unitAmount > 99_999_999 || v.credits > 2_147_483_647) return;
  return { mode: 'test', currency: 'usd', unitAmount: v.unitAmount, credits: v.credits };
}

export function checkoutInput(fields: Shape) {
  const { requestId, currency, unitAmount, credits } = fields;
  if (typeof requestId !== 'string' || !uuidPattern.test(requestId)
    || typeof unitAmount !== 'string' || !/^[1-9][0-9]{0,7}$/.test(unitAmount)
    || typeof credits !== 'string' || !/^[1-9][0-9]{0,9}$/.test(credits)) return;
  const offer = offerFrom({ mode: 'test', currency, unitAmount: Number(unitAmount), credits: Number(credits) });
  if (!offer) return;
  return { requestId, currency: offer.currency, unitAmount: offer.unitAmount, credits: offer.credits };
}

export function stripeTestCheckoutUrl(input: unknown): string | undefined {
  if (typeof input !== 'string' || input.length > 8192) return;
  try {
    const url = new URL(input);
    if (url.origin === 'https://checkout.stripe.com' && !url.username && !url.password
      && /^\/(?:c\/)?pay\/cs_test_[A-Za-z0-9_]+\/?$/.test(url.pathname)) {
      return url.href;
    }
  } catch { /* not a hosted test checkout URL */ }
}

async function jsonFrom(response: Response) {
  return shape(await response.json().catch(() => null));
}

export async function getBillingOffer(config: Connection, send = request): Promise<OfferResult> {
  try {
    const response = await send(config, 'GET', path + '/offer', '', true);
    const json = await jsonFrom(response);
    if (response.status === 503 && json?.error === 'payments_disabled') return { kind: 'disabled' };
    if (!response.ok) return { kind: 'unavailable' };
    const offer = offerFrom(json);
    if (offer) {
      const displayAmount = new Intl.NumberFormat('zh-CN', {
        style: 'currency', currency: 'USD', currencyDisplay: 'code',
      }).format(offer.unitAmount / 100);
      return { kind: 'available', offer: { ...offer, displayAmount } };
    }
  } catch { /* no customer or server details on failure */ }
  return { kind: 'unavailable' };
}

export async function startTestCheckout(
  config: Connection, input: NonNullable<ReturnType<typeof checkoutInput>>, send = request,
): Promise<CheckoutResult> {
  try {
    const response = await send(config, 'POST', path + '/checkout', JSON.stringify(input), true, 20_000);
    const json = await jsonFrom(response);
    if (response.status === 503 && json?.error === 'payments_disabled') return { kind: 'disabled' };
    if (response.status === 409 && json?.error === 'offer_changed') return { kind: 'changed' };
    if (response.status === 409 && json?.error === 'checkout_unavailable') return { kind: 'closed' };
    if (response.ok) {
      const url = stripeTestCheckoutUrl(json?.checkoutUrl);
      if (url) return { kind: 'redirect', url };
    }
  } catch { /* no customer or server details on failure */ }
  return { kind: 'unavailable' };
}
