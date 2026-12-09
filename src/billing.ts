import { randomUUID } from 'node:crypto';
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

type Mode = 'test' | 'live';
type Checkout = { requestId: string; currency: string; unitAmount: number; credits: number; packageId?: string; mode?: Mode };
export function checkoutInput(fields: Shape): Checkout | undefined {
  const { requestId, currency, unitAmount, credits } = fields;
  if (typeof requestId !== 'string' || !uuidPattern.test(requestId)
    || typeof unitAmount !== 'string' || !/^[1-9][0-9]{0,7}$/.test(unitAmount)
    || typeof credits !== 'string' || !/^[1-9][0-9]{0,9}$/.test(credits)) return;
  const multi = fields.packageId !== undefined;
  if (typeof currency !== 'string' || !(multi ? /^[a-z]{3}$/.test(currency) : currency === 'usd')) return;
  const offer = offerFrom({ mode:'test', currency:'usd', unitAmount:Number(unitAmount), credits:Number(credits) });
  if (!offer) return;
  const result = { requestId, currency, unitAmount: offer.unitAmount, credits: offer.credits };
  if (fields.mode === undefined && fields.packageId === undefined) return result;
  if ((fields.mode === 'test' || fields.mode === 'live') && typeof fields.packageId === 'string' && /^[a-z][a-z0-9_-]{0,31}$/.test(fields.packageId)) {
    return {...result, packageId:fields.packageId, mode:fields.mode};
  }
}

export function stripeTestCheckoutUrl(input: unknown, mode: Mode = 'test'): string | undefined {
  if (typeof input !== 'string' || input.length > 8192) return;
  try {
    const url = new URL(input);
    if (url.origin === 'https://checkout.stripe.com' && !url.username && !url.password
      && new RegExp('^/(?:c/)?pay/cs_'+mode+'_[A-Za-z0-9_]+/?$').test(url.pathname)) {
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
      const url = stripeTestCheckoutUrl(json?.checkoutUrl,input.mode);
      if (url) return { kind: 'redirect', url };
    }
  } catch { /* no customer or server details on failure */ }
  return { kind: 'unavailable' };
}

function receiptUrl(value: unknown) {
  if (typeof value !== 'string') return;
  try {
    const u = new URL(value);
    if (u.origin==='https://pay.stripe.com' && !u.username && !u.password && u.pathname.startsWith('/receipts/')) return u.href;
  } catch { /* A malformed receipt is omitted. */ }
}
function amount(value: number, currency: string) {
  const format=new Intl.NumberFormat('zh-CN',{style:'currency',currency,currencyDisplay:'code'});
  return format.format(value/10**(format.resolvedOptions().maximumFractionDigits ?? 2));
}
function date(value: unknown) {
  return typeof value === 'number' && Number.isFinite(value) ? new Date(value).toISOString().slice(0,16).replace('T',' ')+' UTC' : '';
}
const creditDefaults = { testdata:{min:13,max:20}, weeklyReport:{min:7,max:10}, studentHint:{min:3,max:5} } as const;
export function creditRanges(value:unknown) {
  const raw=shape(value);
  const range=(name:keyof typeof creditDefaults)=>{
    const v=shape(raw?.[name]);
    return positiveInt(v?.min)&&positiveInt(v.max)&&v.min<=v.max&&v.max<=2147483647
      ? {min:v.min,max:v.max} : creditDefaults[name];
  };
  return {testdata:range('testdata'),weeklyReport:range('weeklyReport'),studentHint:range('studentHint')};
}
function accountFrom(data: Shape) {
  const { mode, balance, packages, orders, ledger } = data;
  if ((mode !== 'test' && mode !== 'live') || typeof balance !== 'number' || !Number.isSafeInteger(balance) || balance<0
    || !Array.isArray(packages) || packages.length!==3 || !Array.isArray(orders) || !Array.isArray(ledger)) throw new Error('Invalid account');
  const plans = packages.map(p => {
    if (!p || typeof p.id!=='string' || typeof p.label!=='string' || !positiveInt(p.unitAmount) || !positiveInt(p.credits)
      || typeof p.currency!=='string' || !/^[a-z]{3}$/.test(p.currency)) throw new Error('Invalid plan');
    return {id:p.id,label:p.label,currency:p.currency,unitAmount:p.unitAmount,credits:p.credits,
      displayAmount:amount(p.unitAmount,p.currency)};
  });
  return {mode,balance,plans,creditRanges:creditRanges(data.creditRanges),next: typeof data.next==='string' && /^\d{1,15}-\d{1,15}$/.test(data.next) ? data.next : undefined,checkoutEnabled:data.checkoutEnabled===true,
    orders:orders.map(o => ({ id:o.id, packageId:o.package_id, credits:o.credits,
      amount:amount(o.amount_minor,o.currency), date:date(o.created_at), paid:o.credited_at!==null,
      status:o.credited_at!==null?'已支付':(o.expires_at<=Date.now()?'已到期':'等待付款确认'), receipt: o.credited_at===null?undefined:receiptUrl(o.receipt_url) })),
    ledger:ledger.map(row=>({date:date(row.created_at), delta:row.delta, reference:row.reference_id,
      label:row.kind==='refund'&&row.reason==='reservation_release'?'按实际用量退差':
        (({debit:'积分扣费 / 预扣',refund:'失败退还',topup:'充值到账'} as Record<string,string>)[row.kind]??'积分变动')}))};
}
export type BillingPage = {kind:'available';account:ReturnType<typeof accountFrom>} | {kind:'disabled'|'unavailable'};
export async function getBillingPage(config: Connection, send=request, cursor?: unknown): Promise<BillingPage> {
  try {
    if (cursor !== undefined && (typeof cursor!=='string' || !/^\d{1,15}-\d{1,15}$/.test(cursor))) return {kind:'unavailable'};
    const response = await send(config,'GET',path+'/account'+(cursor?'/'+cursor:''),'',true);
    const body = await jsonFrom(response);
    if (response.ok && body) return {kind:'available',account:accountFrom(body)};
    if (response.status===503 && body?.error==='payments_disabled') return {kind:'disabled'};
  } catch { /* Only display a generic error to the site administrator. */ }
  return {kind:'unavailable'};
}

export function checkoutCards(plans: Extract<BillingPage,{kind:'available'}>['account']['plans'], retry?: Checkout) {
  return plans.map(plan=>({...plan,requestId:retry?.packageId===plan.id && retry ? retry.requestId : randomUUID()}));
}
