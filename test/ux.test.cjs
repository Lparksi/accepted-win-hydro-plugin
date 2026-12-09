const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const template = (file) => readFileSync(join(__dirname, '../templates', file), 'utf8');

test('站点配置保存后才改变域状态，表单快捷键按填写顺序到保存', () => {
  const settings = template('acceptedwin_settings.html');
  assert.ok(settings.indexOf('name="domains"') < settings.indexOf('type="submit"'));
  assert.match(settings, /errorMessage %}更改未保存/);
  for (const name of ['apiBase', 'siteKey', 'secretKey', 'domains']) {
    assert.match(settings, new RegExp('aria-describedby="aw-settings-' + name + '-help"'));
    assert.match(settings, new RegExp('errors\\.' + name + ' %}aria-invalid="true"'));
  }
});

test('造数字节校验、无障碍筛选和提交锁使用同一交互模块', () => {
  const script = template('partials/acceptedwin_interactions.html');
  const generator = template('partials/acceptedwin_testdata.html');
  assert.match(generator, /aria-describedby="aw-td-constraints-help aw-td-bytes"/);
  assert.match(script, /TextEncoder/);
  assert.match(script, /constraints\.value\.trim\(\)/);
  assert.match(script, /setCustomValidity\(length > 12000/);
  assert.match(script, /setAttribute\('aria-pressed'/);
  assert.match(script, /submitValue\.name = submitter\.name/);
  assert.match(script, /pageshow/);
  for (const name of ['workbench', 'reports']) {
    const filters = template('partials/acceptedwin_' + name + '.html');
    assert.match(filters, /data-aw-filter="all" aria-pressed="true"/);
    assert.match(filters, /role="status" data-aw-filter-status/);
  }
});

test('教师导航标识当前页面，定时周报不把查不到当成零份', () => {
  const nav = template('partials/acceptedwin_nav.html');
  assert.equal((nav.match(/aria-current="page"/g) || []).length, 4);
  const report = template('partials/acceptedwin_reports.html');
  assert.match(report, /scheduledUnavailable %}暂不可用/);
  assert.match(report, /scheduledUnavailable %}暂时无法查询定时周报/);
  const scheduled = template('partials/acceptedwin_scheduled.html');
  assert.match(scheduled, /data-aw-scheduled-state="unavailable"/);
  assert.match(scheduled, /本域有权限的教师可以在这里下载定时周报/);
});
