import { randomBytes, randomUUID } from 'node:crypto';
import { registerNativeProblemTestdata, type NativeProblemEvent } from './problem-testdata-hooks';
import { registerProblemTestdata, signedProblemArchive, type BoundProblemTask, type ProblemTestdataPage } from './problem-testdata-routes';
import { defaultHints, readHintSettings, registerStudentHints, type HintPorts, type HintSettings } from './student-hint';
import { type Connection, identifier, mac, request, sendReport } from './client';
import { checkoutCards, checkoutInput, getBillingPage, startTestCheckout, type BillingPage } from './billing';
import {
  buildTaskDisplay,
  formatClockTime,
  formatUtcTime,
  matchesTaskScope,
  normalizeTeacherView,
  scheduledReports,
  reportListSummary,
  summarizeStatusCounts,
  type TaskDisplay,
  taskIdPattern,
  type TaskKind,
  taskQuery,
  taskView,
  type TeacherView,
  validateSettingsInput,
  validateTestdataInput,
} from './tasks';

type Config = Connection & { domains: string[]; identityKey: string; hints?: HintSettings; updatedAt?: Date };
type Fields = Record<string, unknown>;
interface LocalTask {
  _id: string;
  domainId: string;
  uid: number;
  siteKey: string;
  apiBase: string;
  taskType?: TaskKind;
  problemId?: string;
  problemDocId?: number;
  createdAt?: Date;
}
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
  request?:{body?:unknown;json?:boolean};
  pdoc?:unknown;
  tdoc?:unknown;
  session: { acceptedWinCsrf?: string };
  user: { _id: number; uname?: string; hasPriv?(priv: number): boolean; hasPerm?(perm: bigint): boolean };
  domain: { _id: string; name?: string };
  response: { body: Fields; template: string; redirect: string; status?: number; addHeader?(name:string,value:string):void };
  checkPriv(priv: number): void;
  checkPerm(perm: bigint): void;
  url(route: string, params?: Fields): string;
}
type PageClass = new (...args: never[]) => Page;
interface Context {
  Route(name: string, path: string, handler: PageClass): void;
  injectUI(...args: unknown[]): void;
  on(name: 'handler/after/RecordDetail#get' | NativeProblemEvent, callback: (page: Page) => Promise<void>): void;
  on(name: 'record/judge', callback: (record: RecordSnapshot, updated: boolean, problem?: { tag?: string[] }) => void): void;
}
interface CursorLike<T> {
  sort(spec: Fields): CursorLike<T>;
  limit(n: number): CursorLike<T>;
  toArray(): Promise<T[]>;
}

const text = (value: unknown) => typeof value === 'string' ? value.trim() : '';

export function apply(ctx: Context) {
  // Hydro resolves its own public API for addons installed by absolute path.
  const hydro = require('hydrooj');
  const { Handler, PRIV, PERM, STATUS, ValidationError, AccessDeniedError, db, StorageModel, RecordModel, ProblemModel, Types } = hydro as {
    Handler: PageClass;
    PRIV: Record<'PRIV_EDIT_SYSTEM' | 'PRIV_USER_PROFILE' | 'PRIV_READ_RECORD_CODE', number>;
    PERM: Record<'PERM_EDIT_DOMAIN' | 'PERM_EDIT_PROBLEM' | 'PERM_CREATE_PROBLEM' | 'PERM_VIEW_RECORD' | 'PERM_READ_RECORD_CODE', bigint>;
    STATUS: Record<string, number>;
    ValidationError: new (field: string) => Error;
    AccessDeniedError: new () => Error;
    db: { db: { collection(name: string): {
      findOne<T>(filter: Fields): Promise<T | null>;
      find<T>(filter: Fields): CursorLike<T>;
      updateOne(filter: Fields, update: Fields, options?: { upsert: boolean }): Promise<{matchedCount:number;modifiedCount:number}>;
      insertOne(value:Fields):Promise<unknown>;
      deleteOne(filter:Fields):Promise<unknown>;
      createIndex?(fields:Fields,options:Fields):Promise<unknown>;
    } } };
    Types: {ObjectId:[(value:string)=>unknown]};
    RecordModel:{get(domain:string,rid:unknown):ReturnType<HintPorts['record']>};
    ProblemModel:{get(domain:string,pid:string|number):Promise<{docId?:number;domainId?:string;reference?:unknown;title?:unknown;content?:unknown}|null>;
      getStatements?(problem:object,followRedirect?:boolean):Promise<unknown>;canViewBy:HintPorts['canViewProblem']};
    StorageModel: { getMeta(path: string): Promise<{ size: number } | null> };
  };
  const configStore = () => db.db.collection('acceptedwin.config');
  const tasks = () => db.db.collection('acceptedwin.tasks');
  const loadConfig = () => configStore().findOne<Config>({ _id: 'site' });
  const settingsRoute = 'acceptedwin_settings';
  const teacherRoute = 'acceptedwin_teacher';
  const billingRoute = 'acceptedwin_billing';

  function csrf(page: Pick<ProblemTestdataPage,'session'|'args'>, check = false) {
    if(!page.session)throw new AccessDeniedError();
    if (check && (!page.session.acceptedWinCsrf || page.args.acceptedWinCsrf !== page.session.acceptedWinCsrf)) {
      throw new AccessDeniedError();
    }
    return page.session.acceptedWinCsrf ??= randomBytes(32).toString('hex');
  }

  class Settings extends Handler {
    prepare() {
      this.checkPriv(PRIV.PRIV_EDIT_SYSTEM);
    }

    renderSettings(params: {
      siteKey: string;
      apiBase: string;
      domains: string;
      hasSecret: boolean;
      isPaused: boolean;
      saved: boolean;
      updatedAt: string;
      firstEnabledDomain: string;
      hints?: HintSettings;
      errors?: Partial<Record<'apiBase' | 'siteKey' | 'secretKey' | 'domains', string>>;
      errorMessage?: string;
    }) {
      this.response.template = 'acceptedwin_settings.html';
      this.response.body = {
        acceptedWinCsrf: csrf(this),
        siteKey: params.siteKey,
        apiBase: params.apiBase,
        domains: params.domains,
        hasSecret: params.hasSecret,
        isPaused: params.isPaused,
        saved: params.saved,
        updatedAt: params.updatedAt,
        firstEnabledDomain: params.firstEnabledDomain,
        teacherUrl: params.firstEnabledDomain
          ? this.url(teacherRoute, { domainId: params.firstEnabledDomain })
          : '',
        billingUrl: this.url(billingRoute),
        adminName: this.user.uname || '站点管理员',
        hints: {...(params.hints??defaultHints),domains:(params.hints??defaultHints).domains.join('\n')},
        errors: params.errors ?? {},
        errorMessage: params.errorMessage ?? '',
      };
    }

    async get() {
      const config = await loadConfig();
      const domainList = config?.domains ?? [];
      this.renderSettings({
        siteKey: config?.siteKey ?? '',
        apiBase: config?.apiBase ?? '',
        domains: domainList.join('\n'),
        hasSecret: Boolean(config?.secretKey),
        isPaused: domainList.length === 0,
        saved: text(this.args.saved) === '1',
        updatedAt: formatUtcTime(config?.updatedAt),
        firstEnabledDomain: domainList[0] ?? '',
        hints: config?.hints??defaultHints,
      });
      if (config?.secretKey) {
        const result = await getBillingPage(config);
        if (result.kind === 'available') this.response.body.balance = result.account.balance;
      }
    }

    async post() {
      csrf(this, true);
      const saved = await loadConfig();
      const rawSiteKey = text(this.args.siteKey);
      const rawSecret = text(this.args.secretKey);
      const rawApiBase = text(this.args.apiBase);
      const rawDomains = typeof this.args.domains === 'string' ? this.args.domains : '';
      const validated = validateSettingsInput({
        siteKey: rawSiteKey,
        secretKey: rawSecret,
        apiBase: rawApiBase,
        domainsRaw: rawDomains,
        savedSecret: saved?.secretKey,
      });

      const hints = readHintSettings(this.args,validated.domains);
      if (!validated.ok || !hints) {
        this.response.status = 400;
        const savedDomains = saved?.domains ?? [];
        this.renderSettings({
          siteKey: rawSiteKey,
          apiBase: rawApiBase,
          domains: rawDomains.trim(),
          hasSecret: Boolean(saved?.secretKey),
          isPaused: validated.domains.length === 0,
          saved: false,
          updatedAt: formatUtcTime(saved?.updatedAt),
          firstEnabledDomain: savedDomains[0] ?? '',
          hints: hints??saved?.hints??defaultHints,
          ...(validated.ok ? {} : {errors:validated.errors}),
          errorMessage: !hints ? '调试助手每日次数须在 1–50 之间，启用时须填写至少一个已启用域。' : '配置校验失败：请检查标红字段后重新保存。',
        });
        return;
      }

      const now = new Date();
      await configStore().updateOne({ _id: 'site' }, {
        $set: {
          siteKey: validated.siteKey,
          apiBase: validated.apiBase,
          domains: validated.domains,
          hints,
          updatedAt: now,
          ...(validated.replacementSecret ? { secretKey: validated.secretKey } : {}),
        },
        $setOnInsert: {
          identityKey: randomBytes(32).toString('base64'),
          ...(validated.replacementSecret ? {} : { secretKey: validated.secretKey }),
        },
      }, { upsert: true });
      this.response.redirect = this.url(settingsRoute, { query: { saved: '1' } });
    }
  }

  class Billing extends Handler {
    prepare() {
      this.checkPriv(PRIV.PRIV_EDIT_SYSTEM);
    }

    render(result: BillingPage, errorMessage = '', retry?: NonNullable<ReturnType<typeof checkoutInput>>) {
      this.response.template = 'acceptedwin_billing.html';
      this.response.body = {
        acceptedWinCsrf: csrf(this),
        state: result.kind,
        account: result.kind === 'available' ? {...result.account,plans:checkoutCards(result.account.plans,retry)} : null,
        nextUrl: result.kind === 'available' && result.account.next ? this.url(billingRoute,{query:{cursor:result.account.next}}) : null,
        settingsUrl: this.url(settingsRoute),
        errorMessage,
      };
    }

    async get() {
      const config = await loadConfig();
      this.render(config?.secretKey ? await getBillingPage(config,undefined,this.args.cursor) : { kind: 'disabled' });
    }

    async post() {
      csrf(this, true);
      const config = await loadConfig();
      if (!config?.secretKey) {
        this.response.status = 503;
        this.render({ kind: 'disabled' });
        return;
      }

      const input = checkoutInput(this.args);
      if (!input) {
        this.response.status = 400;
        this.render(await getBillingPage(config), '无法读取这次申请，请核对当前积分包后重试。');
        return;
      }
      const result = await startTestCheckout(config, input);
      if (result.kind === 'redirect') {
        this.response.redirect = result.url;
        return;
      }
      if (result.kind === 'disabled') {
        this.response.status = 503;
        this.render({ kind: 'disabled' });
        return;
      }
      const latest = await getBillingPage(config);
      if (result.kind === 'changed') {
        this.response.status = 409;
        this.render(latest, '积分包已更新，请核对新金额和积分后再继续。');
        return;
      }
      if (result.kind === 'closed') {
        this.response.status = 409;
        this.render(latest, '这次结账已结束。请先确认是否已付款，不要重复付款。');
        return;
      }
      this.response.status = 503;
      this.render(latest, '暂时无法打开 Stripe 结账，可重试同一笔申请。', input);
    }
  }

  async function canUseBoundTask(page:Page, doc:LocalTask) {
    if(doc.problemDocId===undefined)return true;
    if(!page.user.hasPerm?.(PERM.PERM_EDIT_PROBLEM))return false;
    const problem=await ProblemModel.get(doc.domainId,doc.problemDocId);
    return Boolean(problem&&problem.domainId===doc.domainId&&!problem.reference&&ProblemModel.canViewBy(problem,page.user));
  }
  class Teacher extends Handler {
    config!: Config;
    domainId!: string;
    quota: unknown;

    async prepare() {
      this.checkPriv(PRIV.PRIV_USER_PROFILE);
      this.checkPerm(PERM.PERM_EDIT_DOMAIN);
      this.domainId = this.domain._id;
      if (this.args.domainId !== this.domainId) throw new AccessDeniedError();
      const config = await loadConfig();
      if (!config?.domains.includes(this.domainId)) throw new AccessDeniedError();
      this.config = config;
      if (this.args.view !== 'scheduled' && !this.args.taskId) {
        this.quota = await taskQuery(config,'/v1/tasks/quota/'+encodeURIComponent(this.domainId));
      }
    }

    pageUrl(query?: Fields) {
      return this.url(teacherRoute, { domainId: this.domainId, ...(query ? { query } : {}) });
    }

    render(view: TeacherView | 'detail', body: Fields = {}) {
      this.response.template = 'acceptedwin_teacher.html';
      const domainName = text(this.domain.name) || this.domainId;
      this.response.body = {
        acceptedWinCsrf: csrf(this),
        requestId: randomUUID(),
        view,
        domainId: this.domainId,
        domainName,
        quota: this.quota,
        billingUrl: this.user.hasPriv?.(PRIV.PRIV_EDIT_SYSTEM) ? this.url(billingRoute) : undefined,
        teacherName: this.user.uname || '域教师',
        refreshedAt: formatClockTime(),
        navUrls: {
          workbench: this.pageUrl(),
          testdata: this.pageUrl({ view: 'testdata' }),
          problems: this.url('problem_main', {domainId: this.domainId}),
          reports: this.pageUrl({ view: 'reports' }),
          scheduled: this.pageUrl({ view: 'scheduled' }),
        },
        postUrl: this.pageUrl(),
        message: '',
        messageTone: 'info',
        ...body,
      };
    }

    async loadRecentManualTasks(limit = 12): Promise<{ items: TaskDisplay[]; unavailableCount: number }> {
      let docs: LocalTask[] = [];
      try {
        docs = await tasks().find<LocalTask>({
          domainId: this.domainId,
          uid: this.user._id,
          siteKey: this.config.siteKey,
          apiBase: this.config.apiBase,
        }).sort({ createdAt: -1, _id: -1 }).limit(limit).toArray();
      } catch {
        return { items: [], unavailableCount: 0 };
      }

      if (!docs.length) return { items: [], unavailableCount: 0 };
      let unavailableCount = 0;
      const settled = await Promise.all(docs.map(async (doc) => {
        if(!await canUseBoundTask(this,doc).catch(()=>false))return null;
        const result = await taskQuery(this.config, '/v1/tasks/' + doc._id);
        if (!result) {
          unavailableCount += 1;
          return null;
        }
        const view = taskView(result, doc._id);
        if (!view || !matchesTaskScope(result, this.domainId, 'manual')) return null;
        return buildTaskDisplay(view, {
          source: 'manual',
          domainId: this.domainId,
          taskType: doc.taskType,
          problemId: doc.problemId,
          createdAt: formatUtcTime(doc.createdAt),
        });
      }));
      return {
        items: settled.filter((item): item is TaskDisplay => item !== null),
        unavailableCount,
      };
    }

    async loadScheduledList(): Promise<TaskDisplay[] | null> {
      const result = await taskQuery(this.config, '/v1/tasks/weekly-report/scheduled/' + encodeURIComponent(this.domainId));
      const list = scheduledReports(result, this.domainId);
      if (!list) return null;
      return list.map(item => buildTaskDisplay(item, {
        source: 'scheduled',
        domainId: this.domainId,
        taskType: 'weekly-report',
        createdAt: item.createdAt,
      }));
    }

    async renderTeacherView(view: TeacherView, extra: Fields = {}) {
      if (view === 'scheduled') {
        const scheduled = await this.loadScheduledList();
        return this.render('scheduled', {
          scheduled: scheduled ?? [],
          scheduledUnavailable: scheduled === null,
          scheduledCounts: summarizeStatusCounts(scheduled ?? []),
          ...extra,
        });
      }

      if (view === 'testdata') {
        const { items } = await this.loadRecentManualTasks(8);
        const latestCompletedTestdata = items.find(
          item => item.taskType === 'testdata' && item.status === 'completed',
        ) ?? null;
        return this.render('testdata', {
          latestCompletedTestdata,
          problemId: '',
          constraints: '',
          fieldErrors: {},
          ...extra,
        });
      }

      if (view === 'reports') {
        const [scheduled, manual] = await Promise.all([
          this.loadScheduledList(),
          this.loadRecentManualTasks(12),
        ]);
        return this.render('reports', {
          scheduledUnavailable: scheduled === null,
          ...reportListSummary(scheduled ?? [], manual.items),
          unavailableCount: manual.unavailableCount,
          ...extra,
        });
      }

      const manual = await this.loadRecentManualTasks(12);
      return this.render('workbench', {
        manualTasks: manual.items,
        taskCounts: summarizeStatusCounts(manual.items),
        unavailableCount: manual.unavailableCount,
        ...extra,
      });
    }

    async get() {
      const id = text(this.args.taskId);
      if (id) {
        const task = await this.checkTask(id);
        const fromView = normalizeTeacherView(this.args.from);
        return this.render('detail', {
          task,
          fromView,
          message: task ? '' : '暂时无法查询任务，请稍后点击手动刷新重试。',
          messageTone: task ? 'info' : 'warning',
        });
      }

      const view = normalizeTeacherView(this.args.view);
      return this.renderTeacherView(view);
    }

    async checkTask(id: string): Promise<TaskDisplay | null> {
      if (!taskIdPattern.test(id)) throw new AccessDeniedError();
      const result = await taskQuery(this.config, '/v1/tasks/' + id);
      const task = taskView(result, id);
      if (task && matchesTaskScope(result, this.domainId, 'scheduled')) {
        return buildTaskDisplay(task, {
          source: 'scheduled',
          domainId: this.domainId,
          taskType: 'weekly-report',
        });
      }
      const localTask = await tasks().findOne<LocalTask>({
        _id: id, domainId: this.domainId, uid: this.user._id,
        siteKey: this.config.siteKey, apiBase: this.config.apiBase,
      });
      if (!localTask || !await canUseBoundTask(this,localTask).catch(()=>false)) throw new AccessDeniedError();
      if (!result) return null;
      if (!task || !matchesTaskScope(result, this.domainId, 'manual')) throw new AccessDeniedError();
      return buildTaskDisplay(task, {
        source: 'manual',
        domainId: this.domainId,
        taskType: localTask.taskType,
        problemId: localTask.problemId,
        createdAt: formatUtcTime(localTask.createdAt),
      });
    }

    async post() {
      csrf(this, true);
      const operation = text(this.args.action);
      const fromView = normalizeTeacherView(this.args.fromView);

      if (operation === 'download') {
        const id = text(this.args.taskId);
        const task = await this.checkTask(id);
        if (task?.status === 'completed') {
          const result = await taskQuery(this.config, '/v1/tasks/' + id + '/download');
          const archive=signedProblemArchive(result,this.config,this.domainId,id,Date.now(),task.source);
          if(archive){
            this.response.addHeader?.('Cache-Control','private, no-store');
            this.response.addHeader?.('Referrer-Policy','no-referrer');
            this.response.redirect=archive.href;return;
          }
        }
        this.render('detail', {
          task,
          fromView,
          message: '暂时无法下载任务产物，请刷新状态后重试。',
          messageTone: 'warning',
        });
        return;
      }

      const requestId = text(this.args.requestId);
      if (!taskIdPattern.test(requestId)) throw new ValidationError('requestId');
      let payload: Fields = { domainId: this.domainId, requestId };
      let targetView: TeacherView = fromView;

      if (operation === 'testdata') {
        targetView = 'testdata';
        const rawProblemId = text(this.args.problemId);
        const rawConstraints = typeof this.args.constraints === 'string' ? this.args.constraints : '';
        const validated = validateTestdataInput({ problemId: rawProblemId, constraints: rawConstraints });
        if (!validated.ok) {
          this.response.status = 400;
          await this.renderTeacherView('testdata', {
            requestId,
            problemId: rawProblemId,
            constraints: rawConstraints,
            fieldErrors: validated.errors,
            message: '表单校验未通过，请检查题目编号与约束内容后重新提交。',
            messageTone: 'error',
          });
          return;
        }
        payload = { ...payload, problemId: validated.problemId, constraints: validated.constraints };
      } else if (operation !== 'weekly-report') {
        throw new ValidationError('action');
      }

      // Scope the request ID to its author. A repeated POST retains the same cloud ID.
      payload.requestId = mac(Buffer.from(this.config.identityKey, 'base64'),
        JSON.stringify(['task', this.user._id, operation, requestId]));
      const body = JSON.stringify(payload);
      if (Buffer.byteLength(body) > 16 * 1024) {
        this.response.status = 400;
        await this.renderTeacherView('testdata', {
          requestId,
          problemId: text(this.args.problemId),
          constraints: typeof this.args.constraints === 'string' ? this.args.constraints : '',
          fieldErrors: { constraints: '提交内容超过 16 KiB 协议上限，请精简约束文本后重试。' },
          message: '表单校验未通过，请精简约束内容后重新提交。',
          messageTone: 'error',
        });
        return;
      }

      const response = await request(this.config, 'POST', '/v1/tasks/' + operation, body, true)
        .catch(() => null);
      if (!response?.ok) {
        await response?.body?.cancel();
        let message = '任务未确认，可保留当前内容重新提交。';
        let messageTone: 'error' | 'warning' = 'warning';
        if (response?.status === 402) {
          message = '租户可用积分不足，暂时无法发起新任务，请联系站点管理员。';
          messageTone = 'error';
        } else if (response?.status === 409) {
          message = '防重复保护：当前请求编号与既有任务冲突，请刷新页面后重新发起。';
          messageTone = 'warning';
        }
        await this.renderTeacherView(targetView, {
          requestId,
          message,
          messageTone,
          ...(operation === 'testdata'
            ? { problemId: payload.problemId, constraints: payload.constraints }
            : {}),
        });
        return;
      }

      const { id } = await response.json();
      if (typeof id !== 'string' || !taskIdPattern.test(id)) throw new Error('Invalid task response');
      await tasks().updateOne({ _id: id }, {
        $setOnInsert: {
          domainId: this.domainId,
          uid: this.user._id,
          siteKey: this.config.siteKey,
          apiBase: this.config.apiBase,
          taskType: operation,
          ...(operation === 'testdata' ? { problemId: String(payload.problemId) } : {}),
          createdAt: new Date(),
        },
      }, { upsert: true });
      this.response.redirect = this.url(teacherRoute, {
        domainId: this.domainId,
        query: { taskId: id, from: targetView },
      });
    }
  }

  ctx.Route(settingsRoute, '/manage/acceptedwin', Settings);
  ctx.injectUI('ControlPanel', settingsRoute);
  ctx.Route(billingRoute, '/manage/acceptedwin/billing', Billing);
  ctx.injectUI('ControlPanel', billingRoute);
  ctx.Route(teacherRoute, '/acceptedwin', Teacher);
  ctx.injectUI('DomainManage', teacherRoute, { family: 'Properties', icon: 'info' }, PERM.PERM_EDIT_DOMAIN);

  const boundTestdata=registerProblemTestdata({
    Handler,
    editDomainPerm:PERM.PERM_EDIT_DOMAIN,
    editProblemPerm:PERM.PERM_EDIT_PROBLEM,
    config:loadConfig,
    csrf,
    async getProblem(domain,pid,page) {
      const problem=await ProblemModel.get(domain,pid);
      if(!problem || problem.domainId!==domain || problem.reference
        || ProblemModel.canViewBy?.(problem,page.user)!==true)return null;
      if(!ProblemModel.getStatements)return problem;
      try {return {...problem,statements:await ProblemModel.getStatements(problem,false)};}
      catch {return problem;}
    },
    findTask:scope=>tasks().findOne<BoundProblemTask>(scope),
    async saveTask(task) {
      const {_id,domainId,uid,siteKey,apiBase,problemDocId,taskType,problemId,createdAt}=task;
      await tasks().updateOne({_id,domainId,uid,siteKey,apiBase,problemDocId,taskType},
        {$setOnInsert:{problemId,createdAt}},{upsert:true});
    },
    route:(name,path,handler)=>ctx.Route(name,path,handler as PageClass),
  });
  registerNativeProblemTestdata<Page>({
    createPerm:PERM.PERM_CREATE_PROBLEM,active:boundTestdata.active,panel:boundTestdata.panel,csrf,
    async resolveCreatedPid(page,pid) {
      const problem=await ProblemModel.get(page.domain._id,pid);
      return problem?.domainId===page.domain._id&&!problem.reference&&Number.isSafeInteger(problem.docId)
        &&ProblemModel.canViewBy(problem,page.user) ? problem.docId! : null;
    },
    on:(name,callback)=>ctx.on(name,callback),
  });

  registerStudentHints({Handler,profile:PRIV.PRIV_USER_PROFILE,teacherPerm:PERM.PERM_EDIT_DOMAIN,viewPerm:PERM.PERM_VIEW_RECORD,
    readCodePerm:PERM.PERM_READ_RECORD_CODE,readCodePriv:PRIV.PRIV_READ_RECORD_CODE,
    statuses:STATUS,record:(domain,rid)=>RecordModel.get(domain,Types.ObjectId[0](rid)),
    problem:(domain,pid)=>ProblemModel.get(domain,pid),canViewProblem:(problem,user)=>ProblemModel.canViewBy(problem,user),
    collection:(name)=>db.db.collection(name),config:loadConfig,csrf:(page)=>csrf(page),
    route:(name,path,handler)=>ctx.Route(name,path,handler), onRecord:(hook)=>ctx.on('handler/after/RecordDetail#get',hook),
  });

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
