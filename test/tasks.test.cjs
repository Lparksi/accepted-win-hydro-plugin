const assert = require('node:assert/strict');
const { test } = require('node:test');
const { matchesTaskScope, scheduledReports, taskView } = require('../dist/tasks.js');

const id = '123e4567-e89b-42d3-a456-426614174000';
const scheduled = { id, domainId: 'system', source: 'scheduled', status: 'failed', createdAt: '2026-12-06T00:00:00Z' };

test('定时列表仅展示同域定时记录和固定中文说明', () => {
  const list = scheduledReports({ items: [
    { ...scheduled, error: 'comparison_failed' },
    { ...scheduled, domainId: 'another' },
    { ...scheduled, source: 'manual' },
    { ...scheduled, id: 'invalid' },
  ] }, 'system');
  assert.deepEqual(list, [{
    id, status: 'failed', statusLabel: '失败',
    failure: '对拍结果不一致，请检查题目约束和答案规则。',
    createdAt: '2026-12-06 00:00 UTC',
  }]);
});

test('任务状态拒绝未知值，失败原因不回显内部详情', () => {
  assert.equal(taskView({ ...scheduled, status: 'constructor' }, id), null);
  assert.equal(taskView({ ...scheduled, status: '<internal>' }, id), null);
  assert.equal(taskView({ ...scheduled, id: 'wrong-id' }, id), null);
  assert.equal(taskView({ ...scheduled, error: 'constructor' }, id).failure, '任务处理失败，请稍后重试。');
  assert.equal(taskView({ ...scheduled, status: 'completed', error: 'comparison_failed' }, id).failure, '');
  assert.equal(matchesTaskScope({ domainId: 'system', source: 'manual' }, 'system', 'scheduled'), false);
  assert.equal(matchesTaskScope({ domainId: 'other', source: 'scheduled' }, 'system', 'scheduled'), false);
  assert.equal(matchesTaskScope({ domainId: 'system', source: 'scheduled' }, 'system', 'scheduled'), true);
});
