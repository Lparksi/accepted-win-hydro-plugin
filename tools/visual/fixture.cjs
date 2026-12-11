// Minimal Hydro layout. All plugin content is rendered by the shipped templates.
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const nunjucks = require('nunjucks');
const {
  summarizeStatusCounts: counts,
  reportListSummary,
  taskView,
  buildTaskDisplay,
} = require('../../dist/tasks.js');
const { checkoutCards } = require('../../dist/billing.js');
const env = new nunjucks.Environment(
  new nunjucks.FileSystemLoader([join(__dirname, '../../templates'), __dirname]),
  { autoescape: true },
);
const cases = {
  settings: ['connected', 'first-use', 'saved', 'paused', 'invalid', 'no-balance'],
  billing: ['catalog', 'empty', 'disabled', 'unavailable', 'offer-changed', 'retry', 'checkout-closed'],
  workbench: ['mixed', 'empty', 'sync-error', 'active', 'completed', 'failed'],
  testdata: ['blank', 'draft', 'invalid', 'recent', 'insufficient'],
  reports: ['mixed', 'empty', 'partial', 'unavailable', 'completed', 'active', 'failed'],
  scheduled: ['mixed', 'empty', 'unavailable'],
  detail: ['pending', 'running', 'failed', 'zip', 'png', 'scheduled', 'unavailable'],
};
function task(n, status, kind = 'weekly-report', source = 'manual') {
  const id = n.toString(16).padStart(8, '0') + '-1234-4567-89ab-123456789abc';
  return buildTaskDisplay(taskView({ id, status, error: 'comparison_failed' }, id), {
    domainId: 'class-a',
    source,
    taskType: kind,
    problemId: 'P1024',
    createdAt: '2026-12-08 09:20 UTC',
  });
}
const sampleCatalog = {
  mode: 'test',
  costs: { testdata_gen: 1, weekly_report: 1 },
  packages: [
    ['starter', '入门包', 200, 3],
    ['classroom', '班级包', 800, 15],
    ['school', '学校包', 2000, 50],
  ].map(([id, label, unitAmount, credits]) => ({
    id,
    label,
    currency: 'usd',
    unitAmount,
    credits,
    testdataJobs: credits,
    weeklyReports: credits,
  })),
};
function render(view, state, catalog = sampleCatalog, language = 'zh') {
  if (!cases[view]?.includes(state)) throw Error('unknown fixture state');
  const url = (v, s) => '/fixture/' + v + '/' + (s || cases[v][0]);
  const manual = ['completed', 'pending', 'running', 'failed'].map((v, i) =>
    task(0x5ad10 + i, v, i === 0 ? 'testdata' : 'weekly-report'),
  );
  const scheduled = ['completed', 'pending', 'running', 'failed'].map((v, i) =>
    task(0xbab10 + i, v, 'weekly-report', 'scheduled'),
  );
  const data = {
    view,
    domainName: '算法提高班',
    domainId: 'class-a',
    teacherName: '域教师',
    adminName: '站点管理员',
    navUrls: Object.fromEntries(['workbench', 'reports', 'testdata', 'scheduled'].map((v) => [v, url(v)])),
    billingUrl: view === 'settings' ? url('billing') : undefined,
    settingsUrl: url('settings'),
    postUrl: url(view, state),
    requestId: 'synthetic',
    acceptedWinCsrf: 'synthetic',
    refreshedAt: '09:20 UTC',
    quota: { balance: 24, costs: catalog.costs },
  };
  let tpl = 'teacher';
  if (view === 'settings') {
    tpl = view;
    Object.assign(data, {
      apiBase: 'https://api.example.test',
      siteKey: 'synthetic-school',
      domains: 'class-a',
      hasSecret: true,
      firstEnabledDomain: 'class-a',
      teacherUrl: url('workbench'),
      updatedAt: '2026-12-08 09:20 UTC',
      balance: 24,
      isPaused: false,
      errors: {},
    });
    if (state === 'first-use')
      Object.assign(data, {
        apiBase: '',
        siteKey: '',
        domains: '',
        hasSecret: false,
        isPaused: true,
        firstEnabledDomain: '',
        updatedAt: '',
        balance: undefined,
      });
    if (state === 'saved') data.saved = true;
    if (state === 'paused')
      Object.assign(data, { saved: true, isPaused: true, domains: '', firstEnabledDomain: '' });
    if (state === 'invalid')
      Object.assign(data, {
        errorMessage: '请检查标记的设置项。',
        errors: { apiBase: '请输入有效的 HTTPS 地址。' },
      });
    if (state === 'no-balance') delete data.balance;
  } else if (view === 'billing') {
    tpl = view;
    const locale = readFileSync(join(__dirname, '../../locales', language + '.yaml'), 'utf8');
    const messages = new Map([...locale.matchAll(/^(acceptedwin_payment_\w+): (.+)$/gm)]
      .map(([,key, value]) => [key, JSON.parse(value)]));
    data._ = key => messages.get(key) ?? key;
    data.state = ['disabled', 'unavailable'].includes(state) ? state : 'available';
    const ledger = [
      { date: '2026-12-08 09:20 UTC', label: '任务扣费', delta: -1, reference: '任务 5AD11' },
      { date: '2026-12-07 09:20 UTC', label: '失败退还', delta: 1, reference: '任务 5AD13' },
      { date: '2026-12-06 09:20 UTC', label: '充值到账', delta: 15, reference: '订单 S0001' },
    ];
    data.account = {
      mode: catalog.mode,
      balance: state === 'empty' ? 0 : 24,
      costs: catalog.costs,
      plans: checkoutCards(
        catalog.packages.map((p) => ({
          ...p,
          displayAmount: new Intl.NumberFormat('zh-CN', {
            style: 'currency',
            currency: p.currency,
            currencyDisplay: 'code',
          }).format(
            p.unitAmount /
              10 **
                new Intl.NumberFormat('zh-CN', { style: 'currency', currency: p.currency }).resolvedOptions()
                  .maximumFractionDigits,
          ),
        })),
      ),
      ledger: state === 'empty' ? [] : ledger,
      orders:
        state === 'empty'
          ? []
          : [
              {
                id: '0005ad11-1234-4567-89ab-123456789abc',
                packageId: catalog.packages[1].label,
                credits: catalog.packages[1].credits,
                amount: 'USD 8.00',
                date: '2026-12-06 09:20 UTC',
                status: '已支付',
                receipt: 'https://pay.stripe.com/receipts/fixture',
              },
            ],
      checkoutEnabled: state !== 'checkout-closed',
    };
    data.errorMessage =
      state === 'offer-changed'
        ? '额度包已更新，请核对后再继续。'
        : state === 'retry'
          ? '暂时无法打开 Stripe 结账，可重试同一笔申请。'
          : '';
  } else if (view === 'workbench') {
    data.manualTasks =
      state === 'empty'
        ? []
        : state === 'active'
          ? manual.slice(1, 3)
          : state === 'completed'
            ? [manual[0]]
            : state === 'failed'
              ? [manual[3]]
              : manual;
    data.taskCounts = counts(data.manualTasks);
    data.unavailableCount = state === 'sync-error' ? 2 : 0;
    data.navUrls.workbench = url(view, state);
  } else if (view === 'testdata') {
    Object.assign(data, {
      problemId: ['draft', 'recent'].includes(state) ? 'P1024' : '',
      constraints: state === 'draft' ? '整数序列，包含边界值与重复元素。' : '',
      latestCompletedTestdata: state === 'recent' ? manual[0] : null,
      fieldErrors: state === 'invalid' ? { problemId: '请输入题号。', constraints: '请填写数据约束。' } : {},
      message: state === 'insufficient' ? '站点额度不足，请联系站点管理员。' : '',
      messageTone: 'error',
    });
  } else if (view === 'reports' || view === 'scheduled') {
    const select = (items) =>
      state === 'empty' || state === 'unavailable'
        ? []
        : ['completed', 'failed'].includes(state)
          ? items.filter((t) => t.status === state)
          : state === 'active'
            ? items.filter((t) => t.filterBucket === 'active')
            : items;
    data.scheduled = state === 'partial' ? [] : select(scheduled);
    data.manualReports = select(manual.slice(1));
    data.scheduledUnavailable = ['partial', 'unavailable'].includes(state);
    data.scheduledCounts = counts(data.scheduled);
    Object.assign(data, reportListSummary(data.scheduled, data.manualReports));
  } else {
    data.fromView = state === 'scheduled' ? 'scheduled' : 'workbench';
    data.task =
      state === 'unavailable'
        ? null
        : task(
            0x5ad10,
            ['pending', 'running', 'failed'].includes(state) ? state : 'completed',
            state === 'zip' ? 'testdata' : 'weekly-report',
            state === 'scheduled' ? 'scheduled' : 'manual',
          );
  }
  return env.render('acceptedwin_' + tpl + '.html', data);
}
module.exports = { cases, render };

// Hydro owns its generic error page. Drive the plugin's real prepare hook
// and return a minimal host error document only after the role gate rejects.
function unauthorized() {
  const Module = require('node:module'),
    load = Module._load;
  class Forbidden extends Error {}
  let Teacher;
  const hydro = {
    STATUS: {},
    Handler: class {
      checkPriv() {}
      checkPerm() {
        throw new Forbidden();
      }
    },
    PERM: { PERM_EDIT_DOMAIN: 1n },
    PRIV: { PRIV_USER_PROFILE: 1 },
  };
  Module._load = function (id, ...rest) {
    return id === 'hydrooj' ? hydro : load.call(this, id, ...rest);
  };
  try {
    require('../../dist/index.js').apply({
      Route(name, path, klass) {
        if (name === 'acceptedwin_teacher') Teacher = klass;
      },
      on() {},
      injectUI() {},
    });
  } finally {
    Module._load = load;
  }
  return new Teacher().prepare().then(
    () => {
      throw Error('permission gate failed');
    },
    (err) => {
      if (!(err instanceof Forbidden)) throw err;
      return '<!doctype html><html lang="zh-CN"><meta name="viewport" content="width=device-width,initial-scale=1"><title>权限不足</title><main><h1>权限不足</h1><p>当前账号没有此域的教研管理权限。</p></main></html>';
    },
  );
}
module.exports.unauthorized = unauthorized;
