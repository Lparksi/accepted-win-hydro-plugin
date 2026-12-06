const assert = require('node:assert/strict');
const { once } = require('node:events');
const { createServer } = require('node:http');
const { signature, sendReport } = require('../dist/client.js');
const { test } = require('node:test');
const vector = require('../protocol/judge-report-v1.json');

test('评测协议固定签名向量', () => {
  assert.equal(signature(Buffer.from(vector.secretBase64, 'base64'), vector.timestamp, vector.body), vector.signature);
});

test('教师任务 POST 和空体 GET 固定签名向量', () => {
  const key = Buffer.from(Array.from({ length: 32 }, (_, i) => i));
  const time = '1760000000000';
  const body = '{"domainId":"system","requestId":"request-1","problemId":"1000","constraints":"n <= 100"}';
  assert.equal(
    signature(key, time, body, { method: 'POST', path: '/v1/tasks/testdata' }),
    '03e4ab7b61b795118e821d02b6a9d8536bfdfa3c7ca2da4f62b59c0263f86140',
  );
  assert.equal(
    signature(key, time, '', { method: 'GET', path: '/v1/tasks/123e4567-e89b-42d3-a456-426614174000/download' }),
    '416189b6461b14b72d7e6dfae8ab03eb09e3188441a8fb305ad8a7a1bf3a9d15',
  );
});

test('上报重试保留原始字节并刷新签名', async t => {
  const received = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    received.push({ url: req.url, headers: req.headers, body: Buffer.concat(chunks).toString() });
    res.writeHead(received.length === 1 ? 503 : 200).end();
  });
  server.listen(0, '127.0.0.1');
  t.after(() => new Promise(resolve => server.close(resolve)));
  await once(server, 'listening');
  const config = {
    apiBase: 'http://127.0.0.1:' + server.address().port,
    siteKey: 'test',
    secretKey: vector.secretBase64,
  };
  await sendReport(config, vector.body, async () => true);
  await sendReport(config, vector.body, async () => false);
  assert.equal(received.length, 2);
  for (const { url, headers, body } of received) {
    assert.equal(url, '/v1/judge-reports');
    assert.equal(body, vector.body);
    assert.equal(headers['x-accepted-site-key'], config.siteKey);
    assert.equal(headers['x-accepted-signature'],
      signature(Buffer.from(config.secretKey, 'base64'), headers['x-accepted-timestamp'], body));
  }
  assert.notEqual(received[0].headers['x-accepted-timestamp'], received[1].headers['x-accepted-timestamp']);
});
