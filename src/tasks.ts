import { type Connection, identifier, request, secureUrl } from './client';

export const taskIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const statuses = {
  pending: '排队中',
  running: '处理中',
  completed: '已完成',
  failed: '失败',
} as const;

const failures = new Map([
  ['comparison_failed', '对拍结果不一致，请检查题目约束和答案规则。'],
  ['invalid_generated_case', '生成的数据不符合约束，请检查约束后重试。'],
  ['invalid_model_output', '生成结果格式有误，请调整约束后重试。'],
  ['sandbox_compile_failed', '生成的程序编译失败，请调整约束后重试。'],
  ['sandbox_run_failed', '生成的程序运行失败，请调整约束后重试。'],
  ['sandbox_unavailable', '评测服务暂不可用，请稍后重试。'],
  ['sandbox_unconfigured', '评测服务尚未配置，请联系管理员。'],
  ['model_unavailable', '生成服务暂不可用，请稍后重试。'],
  ['input_expired', '任务输入已过期，请重新提交。'],
  ['domain_not_found', '当前域未启用教研任务，请联系管理员。'],
  ['invalid_brand_asset', '周报品牌资源有误，请联系管理员。'],
  ['invalid_tag_mapping', '周报标签映射有误，请联系管理员。'],
  ['report_font_unconfigured', '周报字体尚未配置，请联系管理员。'],
  ['task_processing_failed', '任务处理失败，请稍后重试。'],
]);

export type TaskStatus = keyof typeof statuses;
export type TaskSource = 'manual' | 'scheduled';
export type TaskKind = 'testdata' | 'weekly-report';
export type TeacherView = 'workbench' | 'testdata' | 'reports' | 'scheduled';
export type TaskFilter = 'all' | 'active' | 'failed' | 'completed';

export interface TaskView {
  id: string;
  status: TaskStatus;
  statusLabel: string;
  failure: string;
}

export interface TaskDisplay extends TaskView {
  source: TaskSource;
  domainId: string;
  taskType?: TaskKind;
  problemId: string;
  createdAt: string;
  shortId: string;
  filterBucket: 'active' | 'completed' | 'failed';
  title: string;
  subtitle: string;
  scopeLabel: string;
  scopeShort: string;
  artifactKind: 'zip' | 'png' | 'generic';
  artifactTitle: string;
  artifactHint: string;
  downloadLabel: string;
  retryView: TeacherView;
}

export function matchesTaskScope(data: unknown, domainId: string, source: TaskSource) {
  return Boolean(data && typeof data === 'object' && 'domainId' in data && data.domainId === domainId
    && 'source' in data && data.source === source);
}

export function taskView(data: unknown, id: string): TaskView | null {
  if (!data || typeof data !== 'object' || !('id' in data) || data.id !== id
    || !('status' in data) || typeof data.status !== 'string' || !Object.hasOwn(statuses, data.status)) return null;
  const status = data.status as TaskStatus;
  const failure = status === 'failed'
    ? failures.get('error' in data && typeof data.error === 'string' ? data.error : '') ?? '任务处理失败，请稍后重试。'
    : '';
  return { id, status, statusLabel: statuses[status], failure };
}

export function formatUtcTime(value: Date | string | number | null | undefined): string {
  if (value === null || value === undefined) return '';
  const time = value instanceof Date ? value.getTime() : typeof value === 'number' ? value : Date.parse(value);
  if (!Number.isFinite(time)) return '';
  return new Date(time).toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
}

export function formatClockTime(date = new Date()): string {
  return date.toISOString().slice(11, 19) + ' UTC';
}

export function scheduledReports(data: unknown, domainId: string) {
  if (!data || typeof data !== 'object' || !('items' in data) || !Array.isArray(data.items)) return null;
  return data.items.slice(0, 20).flatMap((item) => {
    if (!matchesTaskScope(item, domainId, 'scheduled') || typeof item.id !== 'string' || !taskIdPattern.test(item.id)
      || typeof item.createdAt !== 'string' || !Number.isFinite(Date.parse(item.createdAt))) return [];
    const task = taskView(item, item.id);
    return task ? [{ ...task, createdAt: formatUtcTime(item.createdAt) }] : [];
  });
}

export function normalizeTeacherView(value: unknown): TeacherView {
  if (value === 'testdata' || value === 'reports' || value === 'scheduled') return value;
  return 'workbench';
}

export function normalizeTaskFilter(value: unknown): TaskFilter {
  if (value === 'active' || value === 'failed' || value === 'completed') return value;
  return 'all';
}

export function summarizeStatusCounts(items: Array<{ status: string }>) {
  let pending = 0;
  let running = 0;
  let completed = 0;
  let failed = 0;
  for (const item of items) {
    if (item.status === 'pending') pending += 1;
    else if (item.status === 'running') running += 1;
    else if (item.status === 'completed') completed += 1;
    else if (item.status === 'failed') failed += 1;
  }
  return {
    total: items.length,
    active: pending + running,
    pending,
    running,
    completed,
    failed,
  };
}

export function reportListSummary(scheduled: TaskDisplay[], manual: TaskDisplay[]) {
  const combinedReports = [...scheduled, ...manual.filter(item => item.taskType === 'weekly-report')]
    .sort((a,b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
  const scheduledCount = combinedReports.filter(item => item.source === 'scheduled').length;
  return {
    combinedReports, scheduledCount, manualReportCount: combinedReports.length - scheduledCount,
    reportCounts: summarizeStatusCounts(combinedReports),
    latestCompletedReport: combinedReports.find(item => item.status === 'completed') ?? null,
  };
}

export function buildTaskDisplay(
  task: TaskView,
  meta: {
    source: TaskSource;
    domainId: string;
    taskType?: TaskKind | undefined;
    problemId?: string | undefined;
    createdAt?: string | undefined;
  },
): TaskDisplay {
  const shortId = (/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(task.id) ? task.id.substring(0,8) : task.id).toUpperCase();
  const filterBucket: 'active' | 'completed' | 'failed' = (task.status === 'pending' || task.status === 'running')
    ? 'active'
    : task.status;
  const isScheduled = meta.source === 'scheduled';
  const taskType: TaskKind | undefined = isScheduled ? 'weekly-report' : meta.taskType;
  const problemId = taskType === 'testdata' && meta.problemId ? meta.problemId : '';
  const createdAt = meta.createdAt ?? '';

  if (taskType === 'testdata') {
    return {
      ...task,
      source: meta.source,
      domainId: meta.domainId,
      taskType,
      problemId,
      createdAt,
      shortId,
      filterBucket,
      title: problemId ? `题目 ${problemId} — 20 组测试数据生成` : '单题 20 组测试数据生成',
      subtitle: '单题测试数据 · 20 组标准输入输出 + config.yaml',
      scopeLabel: '手动任务 · 仅发起人可见',
      scopeShort: '手动任务（仅发起人可见）',
      artifactKind: 'zip',
      artifactTitle: problemId ? `题目 ${problemId} 测试数据压缩包（ZIP）` : '单题测试数据压缩包（ZIP）',
      artifactHint: '含 20 组输入输出和配置文件，可导入题目。',
      downloadLabel: '下载测试数据 ZIP',
      retryView: 'testdata',
    };
  }

  if (taskType === 'weekly-report') {
    return {
      ...task,
      source: meta.source,
      domainId: meta.domainId,
      taskType,
      problemId: '',
      createdAt,
      shortId,
      filterBucket,
      title: isScheduled
        ? `域 ${meta.domainId} — 定时学情周报`
        : `域 ${meta.domainId} — 手动学情周报`,
      subtitle: isScheduled
        ? '定时域周报 PNG · 本域已授权教师均可查看与下载'
        : '手动周报 PNG · 仅发起人可见',
      scopeLabel: isScheduled
        ? '定时周报 · 本域有权限的教师可见'
        : '手动任务 · 仅发起人可见',
      scopeShort: isScheduled ? '定时排期（域教师可见）' : '手动任务（仅发起人可见）',
      artifactKind: 'png',
      artifactTitle: isScheduled ? '定时学情周报长图（PNG）' : '手动学情周报长图（PNG）',
      artifactHint: '可分享给家长的学情周报长图。',
      downloadLabel: '下载周报 PNG',
      retryView: 'reports',
    };
  }

  return {
    ...task,
    source: meta.source,
    domainId: meta.domainId,
    problemId: '',
    createdAt,
    shortId,
    filterBucket,
    title: `手动教研任务 ${shortId}`,
    subtitle: '手动任务 · 仅发起人可见',
    scopeLabel: '手动任务 · 仅发起人可见',
    scopeShort: '手动任务（仅发起人可见）',
    artifactKind: 'generic',
    artifactTitle: '任务文件',
    artifactHint: '文件已生成，可以下载。',
    downloadLabel: '下载文件',
    retryView: 'workbench',
  };
}

export interface SettingsValidationResult {
  ok: boolean;
  siteKey: string;
  secretKey: string;
  replacementSecret: boolean;
  apiBase: string;
  domains: string[];
  errors: Partial<Record<'apiBase' | 'siteKey' | 'secretKey' | 'domains', string>>;
}

export function validateSettingsInput(input: {
  siteKey: string;
  secretKey: string;
  apiBase: string;
  domainsRaw: string;
  savedSecret?: string | undefined;
}): SettingsValidationResult {
  const errors: Partial<Record<'apiBase' | 'siteKey' | 'secretKey' | 'domains', string>> = {};
  const siteKey = input.siteKey.trim();
  const replacement = input.secretKey.trim();
  const domains = [...new Set(input.domainsRaw.trim().split(/[\s,]+/).filter(Boolean))];

  if (!/^[A-Za-z0-9_-]{1,128}$/.test(siteKey)) {
    errors.siteKey = 'Site Key 不能为空，且仅允许字母、数字、下划线或连字符（1-128 字符）。';
  }

  const secretKey = replacement || input.savedSecret || '';
  if (!secretKey || !/^[A-Za-z0-9+/]{43}=$/.test(secretKey)
    || Buffer.from(secretKey, 'base64').toString('base64') !== secretKey) {
    errors.secretKey = replacement
      ? '签名密钥格式无效，请填写云端签发的 32 字节 Base64 密钥。'
      : '首次配置必须填写云端签发的 32 字节 Base64 签名密钥。';
  }

  if (domains.some(domain => !identifier(domain))) {
    errors.domains = '启用域 ID 含非法字符或长度超过 128，请每行填写一个有效 HydroOJ 域 ID。';
  }

  let apiBase = '';
  try {
    const url = secureUrl(input.apiBase.trim());
    if (url.pathname !== '/' || url.search || url.hash) throw new Error();
    apiBase = url.origin;
  } catch {
    errors.apiBase = '地址必须为有效的 HTTPS Origin（环回联调可用 HTTP），且不能包含路径、查询参数或片段。';
  }

  return {
    ok: Object.keys(errors).length === 0,
    siteKey,
    secretKey,
    replacementSecret: Boolean(replacement),
    apiBase,
    domains,
    errors,
  };
}

export interface TestdataValidationResult {
  ok: boolean;
  problemId: string;
  constraints: string;
  errors: Partial<Record<'problemId' | 'constraints', string>>;
}

export function validateTestdataInput(input: { problemId: string; constraints: string }): TestdataValidationResult {
  const errors: Partial<Record<'problemId' | 'constraints', string>> = {};
  const problemId = input.problemId.trim();
  const constraints = input.constraints.trim();

  if (!identifier(problemId)) {
    errors.problemId = '题目编号不能为空，且长度不得超过 128 个字符（不含控制字符）。';
  }
  if (!constraints) {
    errors.constraints = '请填写数据范围与出题约束。';
  } else if (Buffer.byteLength(constraints, 'utf8') > 12000) {
    errors.constraints = '约束内容 UTF-8 长度超过 12000 字节上限，请精简后重试。';
  }

  return {
    ok: Object.keys(errors).length === 0,
    problemId,
    constraints,
    errors,
  };
}

export async function readTaskJson(response:Response):Promise<unknown> {
  const body=response.body;
  if(!body)return null;
  const max=256*1024, chunks:Uint8Array[]=[];
  const reader=body.getReader();
  let size=0;
  try {
    for(;;){
      const {value,done}=await reader.read();
      if(done)break;
      size+=value.byteLength;
      if(size>max)return null;
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks,size).toString('utf8'));
  } finally {await reader.cancel().catch(()=>{});reader.releaseLock();}
}

export async function taskQuery(config: Connection, path: string): Promise<unknown> {
  try {
    const response = await request(config, 'GET', path, '', true);
    if (response.ok) return await readTaskJson(response);
    await response.body?.cancel();
  } catch {
    // A transport failure or an invalid reply is unavailable to the teacher.
  }
  return null;
}
