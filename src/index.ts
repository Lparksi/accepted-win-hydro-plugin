import { randomBytes, randomUUID } from 'node:crypto';
import { type Connection, identifier, mac, request, secureUrl, sendReport } from './client';
import { matchesTaskScope, scheduledReports, taskIdPattern, taskQuery, taskView } from './tasks';

type Config = Connection & { domains: string[]; identityKey: string };
type Fields = Record<string, unknown>;
interface RecordSnapshot {
  _id: { toString(): string };
  judgeAt: Date | null;
  domainId: string;
  uid: number;
  pid: number;
  status: number;
  score: number;
  time: number;
  memory: number;
  code: string;
  files?: { code?: string };
  hackTarget?: unknown;
}
interface Page {
  args: Fields;
  session: { acceptedWinCsrf?: string };
  user: { _id: number };
  domain: { _id: string };
  response: { body: Fields; template: string; redirect: string };
  checkPriv(priv: number): void;
  checkPerm(perm: bigint): void;
  url(route: string, params?: Fields): string;
}
type PageClass = new (...args: never[]) => Page;
interface Context {
  Route(name: string, path: string, handler: PageClass): void;
  injectUI(...args: unknown[]): void;
  on(name: 'record/judge', callback: (record: RecordSnapshot, updated: boolean, problem?: { tag?: string[] }) => void): void;
}

const text = (value: unknown) => typeof value === 'string' ? value.trim() : '';

export function apply(ctx: Context) {
  // Hydro resolves its own public API for addons installed by absolute path.
  const hydro = require('hydrooj');
  const { Handler, PRIV, PERM, STATUS, ValidationError, AccessDeniedError, db, StorageModel } = hydro as {
    Handler: PageClass;
    PRIV: Record<'PRIV_EDIT_SYSTEM' | 'PRIV_USER_PROFILE', number>;
    PERM: Record<'PERM_EDIT_DOMAIN', bigint>;
    STATUS: Record<string, number>;
    ValidationError: new (field: string) => Error;
    AccessDeniedError: new () => Error;
    db: { db: { collection(name: string): {
      findOne<T>(filter: Fields): Promise<T | null>;
      updateOne(filter: Fields, update: Fields, options: { upsert: boolean }): Promise<unknown>;
    } } };
    StorageModel: { getMeta(path: string): Promise<{ size: number } | null> };
  };
  const configStore = () => db.db.collection('acceptedwin.config');
  const tasks = () => db.db.collection('acceptedwin.tasks');
  const loadConfig = () => configStore().findOne<Config>({ _id: 'site' });
  const settingsRoute = 'acceptedwin_settings';
  const teacherRoute = 'acceptedwin_teacher';

  function csrf(page: Page, check = false) {
    if (check && (!page.session.acceptedWinCsrf || page.args.acceptedWinCsrf !== page.session.acceptedWinCsrf)) {
      throw new AccessDeniedError();
    }
    return page.session.acceptedWinCsrf ??= randomBytes(32).toString('hex');
  }

  class Settings extends Handler {
    prepare() {
      this.checkPriv(PRIV.PRIV_EDIT_SYSTEM);
    }

    async get() {
      const config = await loadConfig();
      this.response.template = 'acceptedwin_settings.html';
      this.response.body = {
        acceptedWinCsrf: csrf(this),
        siteKey: config?.siteKey ?? '',
        apiBase: config?.apiBase ?? '',
        domains: config?.domains.join('\n') ?? '',
        hasSecret: Boolean(config?.secretKey),
      };
    }

    async post() {
      csrf(this, true);
      const siteKey = text(this.args.siteKey);
      const replacement = text(this.args.secretKey);
      const domains = [...new Set(text(this.args.domains).split(/[\s,]+/).filter(Boolean))];
      const saved = await loadConfig();
      if (!/^[A-Za-z0-9_-]{1,128}$/.test(siteKey)) throw new ValidationError('siteKey');
      const secretKey = replacement || saved?.secretKey;
      if (!secretKey || !/^[A-Za-z0-9+/]{43}=$/.test(secretKey)
        || Buffer.from(secretKey, 'base64').toString('base64') !== secretKey) throw new ValidationError('secretKey');
      if (domains.some(domain => !identifier(domain))) throw new ValidationError('domains');
      let apiBase: string;
      try {
        const url = secureUrl(text(this.args.apiBase));
        if (url.pathname !== '/' || url.search || url.hash) throw new Error();
        apiBase = url.origin;
      } catch {
        throw new ValidationError('apiBase');
      }
      await configStore().updateOne({ _id: 'site' }, {
        $set: { siteKey, apiBase, domains, ...(replacement ? { secretKey } : {}) },
        $setOnInsert: { identityKey: randomBytes(32).toString('base64'), ...(replacement ? {} : { secretKey }) },
      }, { upsert: true });
      this.response.redirect = this.url(settingsRoute);
    }
  }

  class Teacher extends Handler {
    config!: Config;
    domainId!: string;

    async prepare() {
      this.checkPriv(PRIV.PRIV_USER_PROFILE);
      this.checkPerm(PERM.PERM_EDIT_DOMAIN);
      this.domainId = this.domain._id;
      if (this.args.domainId !== this.domainId) throw new AccessDeniedError();
      const config = await loadConfig();
      if (!config?.domains.includes(this.domainId)) throw new AccessDeniedError();
      this.config = config;
    }

    render(body: Fields = {}) {
      this.response.template = 'acceptedwin_teacher.html';
      this.response.body = { acceptedWinCsrf: csrf(this), requestId: randomUUID(), ...body };
    }

    async get() {
      const id = text(this.args.taskId);
      if (id) {
        const task = await this.checkTask(id);
        return this.render({ task, message: task ? '' : '暂时无法查询任务。' });
      }
      const result = await taskQuery(this.config, '/v1/tasks/weekly-report/scheduled/' + encodeURIComponent(this.domainId));
      this.render({ showScheduled: true, scheduled: scheduledReports(result, this.domainId) });
    }

    async checkTask(id: string) {
      if (!taskIdPattern.test(id)) throw new AccessDeniedError();
      const result = await taskQuery(this.config, '/v1/tasks/' + id);
      const task = taskView(result, id);
      if (task && matchesTaskScope(result, this.domainId, 'scheduled')) {
        return { ...task, source: 'scheduled' as const };
      }
      if (!(await tasks().findOne({
        _id: id, domainId: this.domainId, uid: this.user._id,
        siteKey: this.config.siteKey, apiBase: this.config.apiBase,
      }))) throw new AccessDeniedError();
      if (!result) return null;
      if (!task || !matchesTaskScope(result, this.domainId, 'manual')) throw new AccessDeniedError();
      return { ...task, source: 'manual' as const };
    }

    async post() {
      csrf(this, true);
      const operation = text(this.args.action);
      if (operation === 'download') {
        const id = text(this.args.taskId);
        const task = await this.checkTask(id);
        if (task?.status === 'completed') {
          const result = await taskQuery(this.config, '/v1/tasks/' + id + '/download');
          if (result && typeof result === 'object') {
            if (!matchesTaskScope(result, this.domainId, task.source)) throw new AccessDeniedError();
            if ('url' in result && typeof result.url === 'string') {
              try {
                this.response.redirect = secureUrl(result.url).href;
                return;
              } catch {
                // The download link did not meet the configured transport policy.
              }
            }
          }
        }
        this.render({ task, message: '暂时无法下载任务产物。' });
        return;
      }

      const requestId = text(this.args.requestId);
      if (!taskIdPattern.test(requestId)) throw new ValidationError('requestId');
      let payload: Fields = { domainId: this.domainId, requestId };
      if (operation === 'testdata') {
        const problemId = text(this.args.problemId);
        const constraints = text(this.args.constraints);
        if (!identifier(problemId)) throw new ValidationError('problemId');
        if (!constraints || Buffer.byteLength(constraints) > 12000) throw new ValidationError('constraints');
        payload = { ...payload, problemId, constraints };
      } else if (operation !== 'weekly-report') throw new ValidationError('action');
      // Scope the request ID to its author. A repeated POST retains the same cloud ID.
      payload.requestId = mac(Buffer.from(this.config.identityKey, 'base64'),
        JSON.stringify(['task', this.user._id, operation, requestId]));
      const body = JSON.stringify(payload);
      if (Buffer.byteLength(body) > 16 * 1024) throw new ValidationError('constraints');
      const response = await request(this.config, 'POST', '/v1/tasks/' + operation, body, true)
        .catch(() => null);
      if (!response?.ok) {
        await response?.body?.cancel();
        this.render({
          requestId,
          message: response?.status === 402 ? '任务额度不足。' : '任务未确认，可重新提交。',
          ...(operation === 'testdata' ? { problemId: payload.problemId, constraints: payload.constraints } : {}),
        });
        return;
      }
      const { id } = await response.json();
      if (typeof id !== 'string' || !taskIdPattern.test(id)) throw new Error('Invalid task response');
      await tasks().updateOne({ _id: id }, {
        $setOnInsert: { domainId: this.domainId, uid: this.user._id, siteKey: this.config.siteKey, apiBase: this.config.apiBase },
      }, { upsert: true });
      this.response.redirect = this.url(teacherRoute, { domainId: this.domainId, query: { taskId: id } });
    }
  }

  ctx.Route(settingsRoute, '/manage/acceptedwin', Settings);
  ctx.injectUI('ControlPanel', settingsRoute);
  ctx.Route(teacherRoute, '/acceptedwin', Teacher);
  ctx.injectUI('DomainManage', teacherRoute, { family: 'Properties', icon: 'info' }, PERM.PERM_EDIT_DOMAIN);

  const verdicts = new Map([
    [STATUS.STATUS_ACCEPTED, 'AC'], [STATUS.STATUS_WRONG_ANSWER, 'WA'],
    [STATUS.STATUS_TIME_LIMIT_EXCEEDED, 'TLE'], [STATUS.STATUS_MEMORY_LIMIT_EXCEEDED, 'MLE'],
    [STATUS.STATUS_RUNTIME_ERROR, 'RE'], [STATUS.STATUS_COMPILE_ERROR, 'CE'],
    [STATUS.STATUS_SYSTEM_ERROR, 'SE'],
  ]);
  ctx.on('record/judge', (record, _updated, problem) => {
    const verdict = verdicts.get(record.status);
    if (!verdict || !record.judgeAt || !problem || record.pid <= 0 || record.uid <= 0 || record.hackTarget) return;
    const { domainId, uid, pid, score, time, memory } = record;
    const timestamp = record.judgeAt.getTime();
    const rid = record._id.toString();
    const tags = (problem.tag ?? []).filter(identifier).slice(0, 64);
    const file = record.files?.code?.split('#')[0];
    const inlineLength = Buffer.byteLength(record.code ?? '', 'utf8');
    void (async () => {
      const config = await loadConfig();
      if (!config?.domains.includes(domainId)) return;
      const key = Buffer.from(config.identityKey, 'base64');
      const codeLength = file ? (await StorageModel.getMeta('submission/' + file))?.size : inlineLength;
      if (codeLength === undefined) throw new Error('Missing submission file size');
      const payload = {
        siteKey: config.siteKey, domainId,
        userId: mac(key, JSON.stringify(['learner', config.siteKey, uid])),
        problemId: String(pid), verdict, score,
        timeCostMs: Math.ceil(time), memoryCostKb: Math.ceil(memory), codeLength, timestamp,
        problemTags: tags, eventId: rid + ':' + timestamp,
      };
      let body = JSON.stringify(payload);
      while (tags.length && Buffer.byteLength(body) > 16 * 1024) {
        tags.pop();
        body = JSON.stringify(payload);
      }
      await sendReport(config, body, async () => {
        const current = await loadConfig();
        return Boolean(current?.domains.includes(domainId) && current.siteKey === config.siteKey
          && current.secretKey === config.secretKey && current.apiBase === config.apiBase);
      });
    })().catch(() => console.warn('[acceptedwin] Judge report delivery failed'));
  });
}
