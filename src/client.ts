import { createHmac } from 'node:crypto';

export interface Connection {
  siteKey: string;
  secretKey: string;
  apiBase: string;
}

export const identifier = (value: string) =>
  value.length > 0 && value.length <= 128 && !/[\x00-\x1f\x7f\p{Surrogate}]/u.test(value);

export function secureUrl(value: string) {
  const url = new URL(value);
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.username || url.password || (url.protocol !== 'https:' && !(loopback && url.protocol === 'http:'))) {
    throw new Error('Expected HTTPS or local loopback HTTP');
  }
  return url;
}

export function mac(key: Buffer, message: string) {
  return createHmac('sha256', key).update(message, 'utf8').digest('hex');
}

export function signature(key: Buffer, timestamp: string, body: string, task?: { method: string; path: string }) {
  const prefix = task ? task.method + '\n' + task.path + '\n' : '';
  return mac(key, timestamp + '.' + prefix + body);
}

export async function request(
  config: Connection, method: 'POST' | 'GET', path: string, body = '', task = false, timeoutMs = 5000,
) {
  const url = new URL(path, config.apiBase);
  const timestamp = Date.now().toString();
  const digest = signature(Buffer.from(config.secretKey, 'base64'), timestamp, body,
    task ? { method, path: url.pathname } : undefined);
  return fetch(url, {
    method,
    ...(method === 'POST' ? { body } : {}),
    redirect: 'error',
    signal: AbortSignal.timeout(timeoutMs),
    headers: {
      'Content-Type': 'application/json',
      'X-Accepted-Site-Key': config.siteKey,
      'X-Accepted-Timestamp': timestamp,
      'X-Accepted-Signature': digest,
    },
  });
}

export async function sendReport(config: Connection, body: string, stillEnabled: () => Promise<boolean>) {
  for (const delay of [0, 1000, 3000]) {
    if (delay) await new Promise(resolve => setTimeout(resolve, delay));
    if (!(await stillEnabled())) return;
    const response = await request(config, 'POST', '/v1/judge-reports', body).catch(() => null);
    if (!response) continue;
    await response.body?.cancel().catch(() => {});
    if (response.status === 200 || response.status === 201) return;
    if (response.status < 500 && response.status !== 429) throw new Error('Rejected report');
  }
  throw new Error('Report retries exhausted');
}
