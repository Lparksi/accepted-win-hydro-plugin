import { randomUUID, timingSafeEqual } from 'node:crypto';
import { mac, request, secureUrl, type Connection } from './client';
import { matchesTaskScope, readTaskJson, taskIdPattern, taskQuery, taskView, validateTestdataInput, type TaskView } from './tasks';

export const problemTestdataRoute = 'acceptedwin_problem_testdata';
const routePath = '/p/:pid/acceptedwin-testdata';
const anchor = '#acceptedwin-testdata';
type Fields = Record<string, unknown>;
export type ProblemTestdataConfig = Connection & {domains: string[]; identityKey: string};
export interface ProblemTestdataPage {
  args: Fields;
  session?: {acceptedWinCsrf?: string};
  user: {_id: number; hasPerm?(permission: bigint): boolean};
  domain: {_id: string};
  response: {body: Fields; template: string; redirect: string; status?: number; addHeader?(name:string,value:string):void};
  url(route: string, params?: Fields): string;
}
export type BoundProblemTaskScope = {
  _id: string; domainId: string; uid: number; siteKey: string; apiBase: string;
  problemDocId: number; taskType: 'testdata';
};
export type BoundProblemTask = BoundProblemTaskScope & {problemId: string; createdAt: Date};
export type ProblemTestdataPanel = {
  pid: string; title: string; constraints: string; requestId: string; formProof: string; csrf: string;
  postUrl: string; refreshUrl: string; filesUrl: string; task?: TaskView;
  message?: string; messageTone?: 'info' | 'success' | 'warning' | 'error';
};
export interface ProblemTestdataPorts {
  Handler: new (...args:never[]) => ProblemTestdataPage;
  editDomainPerm: bigint;
  editProblemPerm: bigint;
  config(): Promise<ProblemTestdataConfig | null>;
  csrf(page: ProblemTestdataPage): string;
  getProblem(domainId: string, pid: string | number, page: ProblemTestdataPage): Promise<unknown>;
  findTask(scope: BoundProblemTaskScope): Promise<BoundProblemTask | null>;
  saveTask(value: BoundProblemTask): Promise<void>;
  route(name: string, path: string, handler: new (...args:never[]) => ProblemTestdataPage): void;
}

type Problem = {domainId: string; docId: number; alias: string; title: string; content: string};
type Context = {problem: Problem; config: ProblemTestdataConfig; owner: number};
const domainRule = /^(?!.*\.\.)[A-Za-z0-9][A-Za-z0-9_.-]{0,119}$/;
const pidRule = /^(?!.*\.\.)[A-Za-z0-9][A-Za-z0-9_.-]{0,119}$/;
const txt = (v: unknown) => typeof v === 'string' ? v : '';
const fields = (x: unknown): Fields | null => x && typeof x === 'object' && !Array.isArray(x) ? x as Fields : null;

function plain(v:string) {
  return v.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\p{Surrogate}]/gu,'').replace(/\r\n?/g,'\n').trim();
}
function crop(value:string, max:number, tail=false) {
  if(Buffer.byteLength(value)<=max)return value;
  const b=Buffer.from(value);
  return (tail?b.subarray(b.length-max):b.subarray(0,max)).toString().replace(/^\uFFFD|\uFFFD$/g,'');
}
function getStatement(raw:unknown):string {
  if(typeof raw==='string'){
    if(/^[{[]/.test(raw.trimStart())){
      try {const parsed:unknown=JSON.parse(raw);if(fields(parsed)||Array.isArray(parsed))return getStatement(parsed);}
      catch { /* plain Markdown, not a locale map */ }
    }
    return plain(raw);
  }
  if(Array.isArray(raw))return raw.slice(0,24).map(x=>typeof x==='string'?plain(x):plain(txt(fields(x)?.content)||txt(fields(x)?.text))).filter(Boolean).join('\n\n');
  const s=fields(raw);if(!s)return '';
  for(const k of ['zh','zh_CN','zh-CN','zh_Hans','zh-Hans','zh_TW','zh-TW','en','en_US','default','content']){
    const v=s[k];if(typeof v==='string'&&v.trim())return plain(v);
    const embedded=fields(v);if(typeof embedded?.content==='string'&&embedded.content.trim())return plain(embedded.content);
  }
  const v=Object.values(s).find(v=>typeof v==='string'&&v.trim());return typeof v==='string'?plain(v):'';
}
export function initialProblemConstraints(title:string, content:unknown) {
  const name=crop(plain(title),384);
  const statement=getStatement(content);
  const draft=Buffer.byteLength(statement)>9000?crop(statement,6200)+'\n\n…\n\n'+crop(statement,2600,true):statement;
  return [name?'题目：'+name:'',draft].filter(Boolean).join('\n\n');
}
function asProblem(raw:unknown, domainId:string):Problem|null {
  const p=fields(raw);
  if(!p||p.domainId!==domainId||!Number.isSafeInteger(p.docId)||(p.docId as number)<=0||p.reference)return null;
  const alias=txt(p.pid);
  const title=crop(plain(txt(p.title)),384);
  return {domainId,docId:p.docId as number,alias:pidRule.test(alias)?alias:String(p.docId),title,
    content:initialProblemConstraints(title,p.statements??p.content)};
}
function validConfig(config:ProblemTestdataConfig|null, domain:string):config is ProblemTestdataConfig {
  if(!config?.domains?.includes(domain)||!/^[A-Za-z0-9_-]{1,128}$/.test(config.siteKey)
    ||!/^[A-Za-z0-9+/]{43}=$/.test(config.secretKey)||!/^[A-Za-z0-9+/]{43}=$/.test(config.identityKey))return false;
  try {const u=secureUrl(config.apiBase);return u.pathname==='/'&&!u.search&&!u.hash;}
  catch{return false;}
}

export function signedProblemArchive(raw:unknown, config:Connection, domain:string, taskId:string, now=Date.now(), source:'manual'|'scheduled'='manual') {
  const v=fields(raw);
  if(!v||!matchesTaskScope(v,domain,source)||v.expiresIn!==300||typeof v.url!=='string'||!taskIdPattern.test(taskId))return null;
  try {
    const url=secureUrl(v.url);
    if(url.origin!==secureUrl(config.apiBase).origin||url.hash)return null;
    const parts=url.pathname.split('/');
    if(parts.length!==4||parts[1]!=='download'||!taskIdPattern.test(parts[2]??'')||parts[3]!==taskId)return null;
    const params=[...url.searchParams.keys()].sort();
    const expires=url.searchParams.get('expires'),sig=url.searchParams.get('sig');
    const life=Number(expires)-Math.floor(now/1000);
    if(params.join(',')!=='expires,sig'||!/^[0-9]{10}$/.test(expires??'')||!/^[a-f0-9]{64}$/.test(sig??'')
      ||life<1||life>330)return null;
    return url;
  } catch {return null;}
}

export function registerProblemTestdata(ports:ProblemTestdataPorts) {
  const authorized=(page:ProblemTestdataPage) => domainRule.test(page.domain?._id??'')
    && Number.isSafeInteger(page.user?._id)&&page.user._id>0
    && typeof ports.editDomainPerm==='bigint'&&ports.editDomainPerm>0n
    && typeof ports.editProblemPerm==='bigint'&&ports.editProblemPerm>0n
    && page.user.hasPerm?.(ports.editDomainPerm)===true&&page.user.hasPerm?.(ports.editProblemPerm)===true;
  const active=async(page:ProblemTestdataPage)=>authorized(page)&&validConfig(await ports.config().catch(()=>null),page.domain._id);
  async function context(page:ProblemTestdataPage,pid:unknown):Promise<Context|null>{
    const alias=typeof pid==='number'&&Number.isSafeInteger(pid)&&pid>0?String(pid):txt(pid);
    if(!authorized(page)||!pidRule.test(alias))return null;
    const domain=page.domain._id, owner=page.user._id, config=await ports.config();
    if(!validConfig(config,domain))return null;
    const lookup=/^[1-9][0-9]*$/.test(alias)?Number(alias):alias;
    if(typeof lookup==='number'&&!Number.isSafeInteger(lookup))return null;
    const problem=asProblem(await ports.getProblem(domain,lookup,page),domain);
    if(!problem||(typeof lookup==='number'&&problem.docId!==lookup)||!authorized(page)||page.user._id!==owner||page.domain._id!==domain)return null;
    return {problem,config,owner};
  }
  const taskScope=(ctx:Context,id:string):BoundProblemTaskScope=>({
    _id:id, domainId:ctx.problem.domainId, uid:ctx.owner, siteKey:ctx.config.siteKey, apiBase:ctx.config.apiBase,
    problemDocId:ctx.problem.docId, taskType:'testdata',
  });
  async function ownTask(ctx:Context,id:string):Promise<TaskView|null>{
    if(!taskIdPattern.test(id))return null;
    const expect=taskScope(ctx,id), stored=await ports.findTask(expect);
    if(!stored||!Object.entries(expect).every(([k,v])=>stored[k as keyof BoundProblemTask]===v))return null;
    const r=await taskQuery(ctx.config,'/v1/tasks/'+id);
    return matchesTaskScope(r,ctx.problem.domainId,'manual')?taskView(r,id):null;
  }
  const url=(page:ProblemTestdataPage,ctx:Context,which:string,query?:Fields)=>page.url(which,{
    domainId:ctx.problem.domainId,pid:ctx.problem.docId,...(query?{query}:{})});
  async function makePanel(page:ProblemTestdataPage,ctx:Context,task?:TaskView,extra:Partial<ProblemTestdataPanel>={}):Promise<ProblemTestdataPanel>{
    const requestId=extra.requestId??randomUUID(), csrf=ports.csrf(page);
    return {pid:ctx.problem.alias,title:ctx.problem.title,constraints:ctx.problem.content,requestId,csrf,
      formProof:formProof(ctx,requestId,csrf),postUrl:url(page,ctx,problemTestdataRoute),filesUrl:url(page,ctx,'problem_files'),
      refreshUrl:url(page,ctx,'problem_files',task?{acceptedWinTask:task.id}:undefined)+anchor,
      ...(task?{task}:{}),...extra};
  }
  const error=(page:ProblemTestdataPage,status:number,message:string)=>{page.response.status=status;page.response.template='acceptedwin_problem_testdata.html';page.response.body={awProblemMessage:message};};
  const show=(page:ProblemTestdataPage,panel:ProblemTestdataPanel,status=200)=>{page.response.status=status;page.response.template='acceptedwin_problem_testdata.html';page.response.body={awProblemTestdata:panel};};
  async function panel(page:ProblemTestdataPage,pid:unknown):Promise<ProblemTestdataPanel|null>{
    try{
      const c=await context(page,pid);if(!c)return null;
      const wanted=txt(page.args?.acceptedWinTask);
      return makePanel(page,c,wanted?await ownTask(c,wanted)??undefined:undefined);
    }catch{return null;}
  }
  const formProof=(ctx:Context,id:string,csrf:string)=>mac(Buffer.from(ctx.config.identityKey,'base64'), JSON.stringify([
    'problem-testdata-form',ctx.owner,ctx.problem.domainId,ctx.problem.docId,ctx.config.siteKey,ctx.config.apiBase,
    ctx.config.secretKey,csrf,id,
  ]));
  const canonicalPid=(pid:unknown,docId:number)=>String(pid)===String(docId);
  const privateResponse=(page:ProblemTestdataPage)=>{
    page.response.addHeader?.('Cache-Control','private, no-store');
    page.response.addHeader?.('Referrer-Policy','no-referrer');
  };
  class Handler extends ports.Handler {
    async get(){
      privateResponse(this);
      const model=await panel(this,this.args.pid);
      if(!model)return error(this,403,'当前题目不能使用测试数据生成。');
      show(this,model);
    }
    async post(){
      privateResponse(this);
      const csrf=this.session?.acceptedWinCsrf;
      if(!csrf||this.args.acceptedWinCsrf!==csrf)return error(this,403,'页面已过期，请刷新后重试。');
      try{
        const ctx=await context(this,this.args.pid);
        if(!ctx)return error(this,403,'当前题目不能使用测试数据生成。');
        const action=txt(this.args.action);
        if(action==='generate'){
          const requestId=txt(this.args.requestId),constraints=txt(this.args.constraints),problemId=String(ctx.problem.docId);
          const proof=txt(this.args.formProof);
          if(!canonicalPid(this.args.pid,ctx.problem.docId)||!taskIdPattern.test(requestId)||!/^[a-f0-9]{64}$/.test(proof)
            ||!timingSafeEqual(Buffer.from(proof,'hex'),Buffer.from(formProof(ctx,requestId,csrf),'hex')))
            return error(this,409,'题目或站点设置已变化，请刷新后重试。');
          const input=validateTestdataInput({problemId,constraints});
          if(!taskIdPattern.test(requestId)||!input.ok)
            return show(this,await makePanel(this,ctx,undefined,{constraints:crop(constraints,12000),message:'请填写数据范围，内容太长时可精简后再试。',messageTone:'warning'}),400);
          const rid=mac(Buffer.from(ctx.config.identityKey,'base64'),JSON.stringify(['problem-testdata',ctx.config.siteKey,ctx.problem.domainId,ctx.problem.docId,ctx.owner,requestId]));
          const body=JSON.stringify({domainId:ctx.problem.domainId,problemId,constraints:input.constraints,requestId:rid});
          if(Buffer.byteLength(body)>16*1024)return show(this,await makePanel(this,ctx,undefined,{requestId,constraints:input.constraints,message:'数据范围写得太长了，精简一点再试。',messageTone:'warning'}),400);
          const r=await request(ctx.config,'POST','/v1/tasks/testdata',body,true).catch(()=>null);
          const data=r?.ok?fields(await readTaskJson(r).catch(()=>null)):null;
          if(!data||typeof data.id!=='string'||!taskIdPattern.test(data.id)){
            await r?.body?.cancel().catch(()=>{});
            return show(this,await makePanel(this,ctx,undefined,{requestId,constraints:input.constraints,
              message:r?.status===402?'积分不足，请联系管理员充值。':'暂时无法生成，请稍后再试。',messageTone:'warning'}),r?.status===402?402:503);
          }
          try { await ports.saveTask({...taskScope(ctx,data.id),problemId,createdAt:new Date()}); }
          catch { return show(this,await makePanel(this,ctx,undefined,{requestId,constraints:input.constraints,
            message:'生成请求待确认。请在当前表单重试，以免重复提交。',messageTone:'warning'}),503); }
          this.response.redirect=url(this,ctx,'problem_files',{acceptedWinTask:data.id})+anchor;
          return;
        }
        if(action==='import')return error(this,409,'可以下载 ZIP，再到本题测试数据页上传。');
        if(action!=='download')return error(this,400,'未识别这个操作，请刷新页面后重试。');
        if(!canonicalPid(this.args.pid,ctx.problem.docId))return error(this,409,'题目已变化，请刷新后重试。');
        const id=txt(this.args.taskId), task=await ownTask(ctx,id);
        if(!task||task.status!=='completed')return error(this,403,'这份测试数据暂时不可用。');
        const archive=signedProblemArchive(await taskQuery(ctx.config,'/v1/tasks/'+id+'/download'),ctx.config,ctx.problem.domainId,id);
        if(!archive)return error(this,503,'暂时无法下载，请刷新任务状态后再试。');
        this.response.redirect=archive.href;
      }catch{return error(this,503,'暂时无法完成，请稍后再试。');}
    }
  }
  ports.route(problemTestdataRoute,routePath,Handler);
  return {active,panel};
}
