const assert = require('node:assert/strict');
const { createHmac } = require('node:crypto');
const { test } = require('node:test');
const vector = require('../protocol/judge-report-v1.json');

test('评测协议固定签名向量', () => {
  const signature = createHmac('sha256', Buffer.from(vector.secretBase64, 'base64'))
    .update(vector.timestamp + '.', 'ascii')
    .update(Buffer.from(vector.body, 'utf8'))
    .digest('hex');
  assert.equal(signature, vector.signature);
});
