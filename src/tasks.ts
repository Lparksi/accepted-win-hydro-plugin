import { type Connection, request } from './client';

export const taskIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const statuses = {
  pending: '等待处理',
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

type TaskSource = 'manual' | 'scheduled';

export function matchesTaskScope(data: unknown, domainId: string, source: TaskSource) {
  return Boolean(data && typeof data === 'object' && 'domainId' in data && data.domainId === domainId
    && 'source' in data && data.source === source);
}

export function taskView(data: unknown, id: string) {
  if (!data || typeof data !== 'object' || !('id' in data) || data.id !== id
    || !('status' in data) || typeof data.status !== 'string' || !Object.hasOwn(statuses, data.status)) return null;
  const status = data.status as keyof typeof statuses;
  const failure = status === 'failed'
    ? failures.get('error' in data && typeof data.error === 'string' ? data.error : '') ?? '任务处理失败，请稍后重试。'
    : '';
  return { id, status, statusLabel: statuses[status], failure };
}

export function scheduledReports(data: unknown, domainId: string) {
  if (!data || typeof data !== 'object' || !('items' in data) || !Array.isArray(data.items)) return null;
  return data.items.slice(0, 20).flatMap((item) => {
    if (!matchesTaskScope(item, domainId, 'scheduled') || typeof item.id !== 'string' || !taskIdPattern.test(item.id)
      || typeof item.createdAt !== 'string' || !Number.isFinite(Date.parse(item.createdAt))) return [];
    const task = taskView(item, item.id);
    return task ? [{ ...task, createdAt: new Date(item.createdAt).toISOString().slice(0, 16).replace('T', ' ') + ' UTC' }] : [];
  });
}

export async function taskQuery(config: Connection, path: string): Promise<unknown> {
  try {
    const response = await request(config, 'GET', path, '', true);
    if (response.ok) return await response.json();
    await response.body?.cancel();
  } catch {
    // A transport failure or an invalid reply is unavailable to the teacher.
  }
  return null;
}
