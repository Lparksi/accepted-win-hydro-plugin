const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');
const {
  buildTaskDisplay,
  matchesTaskScope,
  normalizeTeacherView,
  scheduledReports,
  summarizeStatusCounts,
  taskView,
  validateSettingsInput,
  validateTestdataInput,
} = require('../dist/tasks.js');

const id = '123e4567-e89b-42d3-a456-426614174000';
const scheduled = { id, domainId: 'system', source: 'scheduled', status: 'failed', createdAt: '2026-12-06T00:00:00Z' };
const validSecret = Buffer.alloc(32, 7).toString('base64');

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
  assert.equal(taskView({ ...scheduled, error: 'RAW_INTERNAL_SQL_ERROR_42' }, id).failure, '任务处理失败，请稍后重试。');
  assert.equal(taskView({ ...scheduled, status: 'completed', error: 'comparison_failed' }, id).failure, '');
  assert.equal(matchesTaskScope({ domainId: 'system', source: 'manual' }, 'system', 'scheduled'), false);
  assert.equal(matchesTaskScope({ domainId: 'other', source: 'scheduled' }, 'system', 'scheduled'), false);
  assert.equal(matchesTaskScope({ domainId: 'system', source: 'scheduled' }, 'system', 'scheduled'), true);
});

test('任务视图按任务类型输出单产物与权限归属文案', () => {
  const completed = taskView({ id, status: 'completed' }, id);
  const zipTask = buildTaskDisplay(completed, {
    source: 'manual', domainId: 'system', taskType: 'testdata', problemId: 'P1042', createdAt: '2026-12-07 10:00 UTC',
  });
  assert.equal(zipTask.artifactKind, 'zip');
  assert.equal(zipTask.retryView, 'testdata');
  assert.match(zipTask.scopeLabel, /仅归属发起人可见/);
  assert.match(zipTask.title, /P1042/);

  const manualReport = buildTaskDisplay(completed, {
    source: 'manual', domainId: 'system', taskType: 'weekly-report', createdAt: '2026-12-07 10:00 UTC',
  });
  assert.equal(manualReport.artifactKind, 'png');
  assert.equal(manualReport.retryView, 'reports');
  assert.match(manualReport.scopeLabel, /仅归属发起人可见/);

  const scheduledReport = buildTaskDisplay(completed, {
    source: 'scheduled', domainId: 'system', taskType: 'weekly-report', createdAt: '2026-12-06 00:00 UTC',
  });
  assert.equal(scheduledReport.artifactKind, 'png');
  assert.match(scheduledReport.scopeLabel, /该域已授权教师均可见/);

  const pendingTask = taskView({ id, status: 'pending' }, id);
  assert.equal(pendingTask.statusLabel, '排队中');
  const pendingDisplay = buildTaskDisplay(pendingTask, { source: 'manual', domainId: 'system' });
  assert.equal(pendingDisplay.artifactKind, 'generic');
  assert.equal(pendingDisplay.filterBucket, 'active');
});

test('站点配置校验覆盖留空保留密钥、留空暂停域与非法 Origin 拦截', () => {
  const okFirst = validateSettingsInput({
    siteKey: 'site_demo_01',
    secretKey: validSecret,
    apiBase: 'https://api.accepted.win',
    domainsRaw: 'system\nclass-a\nsystem',
  });
  assert.equal(okFirst.ok, true);
  assert.equal(okFirst.replacementSecret, true);
  assert.deepEqual(okFirst.domains, ['system', 'class-a']);

  const okKeepSecretPaused = validateSettingsInput({
    siteKey: 'site_demo_01',
    secretKey: '',
    apiBase: 'http://127.0.0.1:4100',
    domainsRaw: '   ',
    savedSecret: validSecret,
  });
  assert.equal(okKeepSecretPaused.ok, true);
  assert.equal(okKeepSecretPaused.replacementSecret, false);
  assert.deepEqual(okKeepSecretPaused.domains, []);

  const invalid = validateSettingsInput({
    siteKey: 'bad key!',
    secretKey: '',
    apiBase: 'https://api.accepted.win/v1',
    domainsRaw: 'system',
  });
  assert.equal(invalid.ok, false);
  assert.ok(invalid.errors.siteKey);
  assert.ok(invalid.errors.secretKey);
  assert.ok(invalid.errors.apiBase);
});

test('造数表单校验拦截空题号、空约束与超长字节约束', () => {
  assert.equal(validateTestdataInput({ problemId: '1000', constraints: '1 <= n <= 10^5' }).ok, true);

  const empty = validateTestdataInput({ problemId: '  ', constraints: '  ' });
  assert.equal(empty.ok, false);
  assert.ok(empty.errors.problemId);
  assert.ok(empty.errors.constraints);

  const tooLong = validateTestdataInput({ problemId: 'P1000', constraints: '测'.repeat(4001) });
  assert.equal(tooLong.ok, false);
  assert.ok(tooLong.errors.constraints);
});

test('视图归一与状态统计准确', () => {
  assert.equal(normalizeTeacherView('testdata'), 'testdata');
  assert.equal(normalizeTeacherView('reports'), 'reports');
  assert.equal(normalizeTeacherView('scheduled'), 'scheduled');
  assert.equal(normalizeTeacherView('unknown'), 'workbench');

  assert.deepEqual(summarizeStatusCounts([
    { status: 'pending' },
    { status: 'running' },
    { status: 'completed' },
    { status: 'completed' },
    { status: 'failed' },
  ]), { total: 5, active: 2, pending: 1, running: 1, completed: 2, failed: 1 });
});

test('样式作用域隔离且页面模板符合安全与 MVP 边界', () => {
  const root = join(__dirname, '..');
  const styles = readFileSync(join(root, 'templates/partials/acceptedwin_styles.html'), 'utf8');
  assert.doesNotMatch(styles, /cdn\.tailwindcss\.com|fonts\.googleapis\.com/);
  assert.match(styles, /\.aw-root\s*\{/);
  // Ensure every CSS selector block (including inside @media) is scoped under .aw-root
  const css = styles
    .replace(/^\s*<style>|<\/style>\s*$/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/@font-face\s*\{font-family:"AW [^"]+";src:url\("\/acceptedwin\/[^"]+"\)[^}]*\}/g, '')
    .replace(/@media[^{]*\{/g, '');
  const selectors = [...css.matchAll(/(?:^|[{}])\s*([^{}]+?)\s*\{/g)]
    .map(m => m[1].trim())
    .filter(Boolean);
  assert.ok(selectors.length > 20, 'Expected scoped CSS rules');
  for (const group of selectors) {
    for (const sel of group.split(',').map(s => s.trim()).filter(Boolean)) {
      assert.ok(sel.startsWith('.aw-root'), `Unscoped CSS selector found: ${sel}`);
    }
  }

  const settingsTpl = readFileSync(join(root, 'templates/acceptedwin_settings.html'), 'utf8');
  assert.doesNotMatch(settingsTpl, /测试连接|连通性检测/);
  assert.doesNotMatch(settingsTpl, /secretKey.*value=/);

  const workbenchTpl = readFileSync(join(root, 'templates/partials/acceptedwin_workbench.html'), 'utf8');
  assert.doesNotMatch(workbenchTpl, /批量造数|剩余积分|剩余额度/);

  const scheduledTpl = readFileSync(join(root, 'templates/partials/acceptedwin_scheduled.html'), 'utf8');
  assert.doesNotMatch(scheduledTpl, /manualTasks|manualReports/);
});
