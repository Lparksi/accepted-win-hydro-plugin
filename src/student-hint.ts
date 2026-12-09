import { randomUUID } from 'node:crypto';
import { mac, request, type Connection } from './client';

type Fields = Record<string,unknown>;
export type HintSettings = { enabled: boolean; domains: string[]; dailyLimit: number };
export const defaultHints: HintSettings = { enabled:false, domains:[], dailyLimit:5 };
export function readHintSettings(input: Fields, domains: string[]): HintSettings | undefined {
  const enabled = input.hintsEnabled === '1';
  if (input.hintsEnabled !== undefined && !enabled) return;
  const raw = input.hintDomains === undefined ? '' : input.hintDomains;
  const limit = input.hintDailyLimit === undefined ? '5' : input.hintDailyLimit;
  if (typeof raw !== 'string' || raw.length > 8192 || typeof limit !== 'string' || !/^(?:[1-9]|[1-4][0-9]|50)$/.test(limit)) return;
  if(!domains.length)return {enabled:false,domains:[],dailyLimit:Number(limit)};
  const scope = [...new Set(raw.trim().split(/[\s,]+/).filter(Boolean))];
  if (scope.some(id=>!domains.includes(id)) || (enabled && !scope.length)) return;
  return { enabled, domains:scope, dailyLimit:Number(limit) };
}

type HintConnection = Connection & { domains: string[]; identityKey: string; hints?: HintSettings };
type HintPage = {
  args:Fields;
  session:{acceptedWinCsrf?:string};
  user:{_id:number;hasPerm?(perm:bigint):boolean;hasPriv?(priv:number):boolean};
  domain:{_id:string};
  response:{body:Fields;template:string;redirect:string;status?:number;addHeader?(name:string,value:string):void};
  checkPriv(priv:number):void;
  checkPerm(perm:bigint):void;
  url(route:string, params?:Fields):string;
};
type Collection = {
  findOne<T>(filter:Fields):Promise<T|null>;
  insertOne(value:Fields):Promise<unknown>;
  updateOne(filter:Fields, update:Fields, options?:{upsert:boolean}):Promise<{matchedCount:number;modifiedCount:number}>;
  deleteOne(filter:Fields):Promise<unknown>;
  createIndex?(fields:Fields, options:Fields):Promise<unknown>;
};
type Submission = {
  _id:{toString():string}; domainId:string; uid:number; pid:number; contest?:unknown;
  status:number; lang:string; score:number; code?:string; files?:{code?:string}; compilerTexts?:unknown[];
  hackTarget?:unknown;
};
type Problem = {title?:unknown;content?:unknown};
type Level = 1|2;
type Verdict = 'WA'|'TLE'|'MLE'|'RE'|'CE';
const categories = ['boundary','logic','complexity','memory','runtime','compile','other'] as const;
type Category = typeof categories[number];
type Hint = {level:Level;category:Category;summary:string;checkpoints:string[];nextStep:string;creditsCharged:number;
  counterexample?:{input:string;expectedBehavior:string}};
type Cache = {state:'pending'|'complete';lease?:string;startedAt?:Date;usageKey?:string;hint?:Hint};

export interface HintPorts {
  Handler:new (...args:never[])=>HintPage;
  profile:number;
  teacherPerm:bigint;
  viewPerm:bigint;
  readCodePerm:bigint;
  readCodePriv:number;
  statuses:Record<string,number>;
  record:(domain:string,rid:string)=>Promise<Submission|null>;
  problem:(domain:string,pid:number)=>Promise<Problem|null>;
  canViewProblem:(problem:Problem,user:HintPage['user'])=>boolean;
  collection:(name:string)=>Collection;
  config:()=>Promise<HintConnection|null>;
  csrf:(page:HintPage)=>string;
  route:(name:string,path:string,handler:new (...args:never[])=>HintPage)=>void;
  onRecord:(hook:(page:HintPage)=>Promise<void>)=>void;
}

const path='/v1/student-hints';
// Allow the upstream's 48s shared deadline plus network/serialization overhead.
const hintRequestTimeoutMs=55_000;
const route='acceptedwin_student_hint';
const recordIdPattern = /^[a-f0-9]{24}$/;
const dayFormat = new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'});
const shape = (v:unknown):Fields|undefined => v && typeof v==='object' && !Array.isArray(v) ? v as Fields : undefined;
const domainFor = (page:HintPage) => typeof page.domain?._id==='string' ? page.domain._id : '';
const contestFree = (r:Submission) => r.contest===undefined || r.contest===null || r.contest==='';
const restricted = /(?:https?:\/\/|www\.|[\w.+-]+@[\w.-]+\.[a-z]{2,}|\b(?:sk_(?:live|test)_[\w-]+|sk-[\w-]{12,}|gh[pousr]_[\w-]+|AKIA[A-Z0-9]{16}|BEGIN[^\r\n]{0,50}PRIVATE KEY)\b|\b(?:api[_ -]?key|password|secret|token)\s*[:=]\s*["'][^"']{6,})/iu;
const unsafeControls = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069\p{Surrogate}]/u;
const outboundSafe = (v:string) => !unsafeControls.test(v) && !restricted.test(v);
const outputCode = /(?:```|~~~|^\s*#\s*include\b|\busing\s+namespace\b|\b(?:int|void|auto)\s+main\s*\(|\bdef\s+solve\s*\(|\bclass\s+Main\s*\{)/imu;
const bound = (text:string, max:number) => {
  if (Buffer.byteLength(text)<=max) return text;
  let used=0, result='';
  for (const c of text) { used+=Buffer.byteLength(c); if(used>max) break; result+=c; }
  return result;
};
function safeText(v:unknown,max:number):v is string {
  return typeof v==='string' && Boolean(v.trim()) && Buffer.byteLength(v)<=max
    && outboundSafe(v) && !outputCode.test(v);
}
function normalizeHint(value:unknown,level:Level):Hint|undefined {
  const v=shape(value);
  if (!v || v.level!==level || !categories.includes(v.category as Category) || !safeText(v.summary,512)
    || !Array.isArray(v.checkpoints) || v.checkpoints.length<2 || v.checkpoints.length>4
    || !v.checkpoints.every(x=>safeText(x,512)) || !safeText(v.nextStep,512)
    || typeof v.creditsCharged!=='number' || !Number.isSafeInteger(v.creditsCharged) || v.creditsCharged<=0 || v.creditsCharged>2147483647) return;
  const base:Hint={level,category:v.category as Category,summary:v.summary,checkpoints:v.checkpoints,nextStep:v.nextStep,creditsCharged:v.creditsCharged};
  if (level===1) return v.counterexample===undefined ? base : undefined;
  const c=shape(v.counterexample);
  if (c && safeText(c.input,512) && safeText(c.expectedBehavior,512)) return {...base,counterexample:{input:c.input,expectedBehavior:c.expectedBehavior}};
}

async function readBoundedJson(response:Response) {
  const reader=response.body?.getReader();
  if(!reader)return;
  const decoder=new TextDecoder('utf-8',{fatal:true});
  let text='', bytes=0;
  try {
    while(true){
      const {value,done}=await reader.read();
      if(done)break;
      bytes+=value.byteLength;
      if(bytes>8192){ await reader.cancel().catch(()=>{});return; }
      text+=decoder.decode(value,{stream:true});
    }
    return JSON.parse(text+decoder.decode()) as unknown;
  } catch { await reader.cancel().catch(()=>{});return; } finally { reader.releaseLock(); }
}

function payloadFor(r:Submission,p:Problem,verdict:Verdict) {
  const language = typeof r.lang==='string' ? r.lang.toLowerCase().split('.')[0] : undefined;
  if (!language || !/^[a-z0-9+#-]{1,32}$/.test(language)
    || !Number.isFinite(r.score) || r.score<0 || r.score>100
    || typeof r.code!=='string' || !r.code.trim() || r.files?.code) return;
  const statement=[p.title,p.content].filter((t):t is string=>typeof t==='string').join('\n').trim();
  if (!statement || !outboundSafe(statement) || !outboundSafe(r.code)) return;
  const diagnostics=verdict==='CE' ? (r.compilerTexts??[]).filter((t):t is string=>typeof t==='string')
    .slice(0,8).join('\n').replace(/(?:[A-Za-z]:[\\/]|\/)(?:[\w. -]+[\\/])+[\w. -]+/g,'<文件>') : '';
  return {verdict,score:r.score,language,problemSummary:bound(statement,4*1024), codeSnippet:bound(r.code,8*1024),
    compilerHint:outboundSafe(diagnostics)?bound(diagnostics,1024):''};
}

function duplicate(error:unknown) { return Boolean(error && typeof error==='object' && 'code' in error && error.code===11000); }

export function registerStudentHints(ports:HintPorts) {
  const hintCache=()=>ports.collection('acceptedwin.hint_cache');
  const usage=()=>ports.collection('acceptedwin.hint_usage');
  let usageExpiry:Promise<unknown>|undefined;
  function ensureUsageExpiry(collection:Collection) {
    // Expire stale daily usage metadata only. The prompt cache stays durable to prevent a surprise duplicate charge.
    return usageExpiry??=Promise.resolve().then(()=>collection.createIndex?.({expiresAt:1},
      {name:'acceptedwin_hint_usage_expiry',expireAfterSeconds:0})).catch(()=>{});
  }
  const verdictMap=new Map<number,Verdict>();
  for(const [name,value] of Object.entries({STATUS_WRONG_ANSWER:'WA',STATUS_TIME_LIMIT_EXCEEDED:'TLE',
    STATUS_MEMORY_LIMIT_EXCEEDED:'MLE',STATUS_RUNTIME_ERROR:'RE',STATUS_COMPILE_ERROR:'CE'} as const)){
    const status=ports.statuses[name];
    if(typeof status==='number') verdictMap.set(status,value);
  }
  const scopeActive=(cfg:HintConnection|null, domain:string):cfg is HintConnection & {hints:HintSettings}=> {
    const limit=cfg?.hints?.dailyLimit;
    return Boolean(cfg?.secretKey && cfg.identityKey && cfg.domains.includes(domain) && cfg.hints?.enabled===true
      && cfg.hints.domains.includes(domain) && typeof limit==='number' && Number.isInteger(limit) && limit>=1 && limit<=50);
  };
  const owned=(page:HintPage,r:Submission)=>{
    if (!Number.isSafeInteger(page.user._id) || page.user._id<=0 || r.domainId!==domainFor(page)) return false;
    if (r.uid===page.user._id) return true;
    return page.user.hasPerm?.(ports.teacherPerm)===true;
  };
  const authorized=(page:HintPage,r:Submission)=>contestFree(r) && !r.hackTarget && owned(page,r)
    && Number.isSafeInteger(r.uid) && r.uid>0 && Number.isSafeInteger(r.pid) && r.pid>0 && verdictMap.has(r.status);
  const key=(cfg:HintConnection, domain:string, rid:string)=>mac(Buffer.from(cfg.identityKey,'base64'),
    JSON.stringify(['hint-record-v1',cfg.apiBase,cfg.siteKey,domain,rid]));
  const previous=async (recordKey:string,level:Level)=>{
    const row=await hintCache().findOne<Cache>({_id:recordKey+':'+level});
    return row?.state==='complete' ? normalizeHint(row.hint,level) : undefined;
  };

  ports.onRecord(async page=>{
    if (page.response.template!=='record_detail.html' || page.args.rev || page.args.download) return;
    try {
      const r=page.response.body.rdoc as Submission|undefined;
      if (!r || !authorized(page,r) || typeof r.code!=='string' || !r.code.trim() || r.files?.code) return;
      if (page.args.tid || page.response.body.tdoc) return;
      const rid=r._id?.toString();
      if (!rid || !recordIdPattern.test(rid)) return;
      const cfg=await ports.config();
      if (!scopeActive(cfg,domainFor(page))) return;
      const recordKey=key(cfg,domainFor(page),rid);
      const first=await previous(recordKey,1);
      const second=first ? await previous(recordKey,2) : undefined;
      page.response.body.awStudentHint={first,second,csrf:ports.csrf(page),
        action:page.url(route,{rid})};
      page.response.addHeader?.('Cache-Control','private, no-store');
      page.response.body.page_name??='record_detail';
      page.response.template='acceptedwin_record_detail.html';
    } catch { /* A disabled or unavailable add-on cannot break core record detail. */ }
  });

  class StudentHint extends ports.Handler {
    fail(status:number,message:string,rid?:string) {
      this.response.status=status;
      this.response.template='acceptedwin_hint_result.html';
      this.response.body={message,backUrl:rid?this.url('record_detail',{rid}):''};
    }

    async post() {
      this.response.addHeader?.('Cache-Control','private, no-store');
      const denied=()=>this.fail(403,'当前提交暂不支持调试提示');
      try { this.checkPriv(ports.profile); } catch { return denied(); }
      if (!this.session.acceptedWinCsrf || this.args.acceptedWinCsrf!==this.session.acceptedWinCsrf || this.args.consent!=='1') return denied();
      const domain=domainFor(this), rid=this.args.rid, rawLevel=this.args.level;
      if (!domain || typeof rid!=='string' || !recordIdPattern.test(rid)) return denied();
      if (rawLevel!=='1' && rawLevel!=='2') return this.fail(400,'请返回提交记录，重新选择要看的提示。',rid);
      const level:Level=rawLevel==='1'?1:2;
      const fail=()=>this.fail(503,'暂时无法生成，请稍后再试',rid);
      const back=()=>{ this.response.redirect=this.url('record_detail',{rid}); };
      try {
        const cfg=await ports.config();
        if(!scopeActive(cfg,domain))return denied();
        const r=await ports.record(domain,rid);
        // Never trust an eligibility claim from the form, cached output, or an earlier GET.
        if(!r || !authorized(this,r) || this.args.tid || this.args.rev) return denied();
        if(r.uid!==this.user._id && ((ports.viewPerm && this.user.hasPerm?.(ports.viewPerm)!==true)
          || ((ports.readCodePerm || ports.readCodePriv)
            && (!(ports.readCodePerm && this.user.hasPerm?.(ports.readCodePerm))
              && !(ports.readCodePriv && this.user.hasPriv?.(ports.readCodePriv)))))) return denied();
        const p=await ports.problem(domain,r.pid);
        if(!p || !ports.canViewProblem(p,this.user))return denied();
        const recordKey=key(cfg,domain,rid), requestKey=recordKey+':'+level;
        if(await previous(recordKey,level))return back();
        const first=level===2?await previous(recordKey,1):undefined;
        if(level===2&&!first)return this.fail(409,'先看看排查方向，再试小反例。',rid);
        const verdict=verdictMap.get(r.status)!;
        const input=payloadFor(r,p,verdict);
        if(!input)return this.fail(400,'这次提交无法获取提示。请检查代码或题目中是否有链接、账号等个人信息。',rid);
        const day=dayFormat.format(new Date());
        const student=mac(Buffer.from(cfg.identityKey,'base64'),JSON.stringify(['hint-student-v1',cfg.siteKey,domain,r.uid]));
        const usageKey=JSON.stringify([domain,student,day]);
        const lease=randomUUID();
        const cache=hintCache(), limits=usage(), startedAt=new Date();
        await ensureUsageExpiry(limits);
        const fence={_id:requestKey,state:'pending',lease};
        try {
          await cache.insertOne({_id:requestKey,state:'pending',lease,startedAt,usageKey});
        } catch (e) {
          if(!duplicate(e))throw e;
          const row=await cache.findOne<Cache>({_id:requestKey});
          if(row?.state==='complete')return back();
          if(row?.state!=='pending'||!row.lease||!row.startedAt||startedAt.getTime()-row.startedAt.getTime()<120_000) {
            return this.fail(409,'提示正在生成，稍后回到提交记录查看。',rid);
          }
          const reclaimed=await cache.updateOne({_id:requestKey,state:'pending',lease:row.lease},
            {$set:{lease,startedAt,usageKey}});
          if(!reclaimed.matchedCount)return this.fail(409,'提示正在生成，稍后回到提交记录查看。',rid);
          if(row.usageKey)await limits.updateOne({_id:row.usageKey},{$pull:{slots:row.lease}});
        }

        let attempted=false, committed=false;
        try {
          try { await limits.updateOne({_id:usageKey},{$setOnInsert:{slots:[],expiresAt:new Date(startedAt.getTime()+172_800_000)}},{upsert:true}); }
          catch(e) { if(!duplicate(e))throw e; }
          // The selector is rechecked atomically by MongoDB during concurrent updates.
          attempted=true;
          const reservation=await limits.updateOne({_id:usageKey,$expr:{$lt:[{$size:'$slots'},cfg.hints.dailyLimit]}},{$addToSet:{slots:lease}});
          if(reservation.modifiedCount!==1)return this.fail(429,'今天的提示次数已用完，明天可以继续使用（北京时间）。',rid);
          const latest=await ports.config(), activeRecord=await ports.record(domain,rid);
          if(!scopeActive(latest,domain)||latest.siteKey!==cfg.siteKey||latest.apiBase!==cfg.apiBase||latest.secretKey!==cfg.secretKey
            ||latest.identityKey!==cfg.identityKey||!activeRecord||!authorized(this,activeRecord)
            ||activeRecord.status!==r.status||activeRecord.score!==r.score||activeRecord.lang!==r.lang||activeRecord.code!==r.code
            ||activeRecord.uid!==r.uid||activeRecord.pid!==r.pid||activeRecord.files?.code!==r.files?.code) return denied();
          const body=JSON.stringify({domainId:domain,requestKey,recordKey,contest:false,level,...input,
            ...(first?{previousCategory:first.category,previousSummary:first.summary}:{})});
          if(Buffer.byteLength(body)>24*1024)return this.fail(400,'这次提交的代码片段太长，无法获取提示。',rid);
          const response=await request(cfg,'POST',path,body,true,hintRequestTimeoutMs).catch(()=>null);
          if(!response)return fail();
          if(!response.ok) {
            await response.body?.cancel().catch(()=>{});
            if(response.status===402)return this.fail(402,'积分不足，请联系管理员充值',rid);
            if(response.status===409)return this.fail(409,'提示暂未准备好，请稍后回到提交记录查看。',rid);
            if(response.status===403)return denied();
            return fail();
          }
          const hint=normalizeHint(await readBoundedJson(response),level);
          if(!hint)return fail();
          const saved=await cache.updateOne(fence,{$set:{state:'complete',hint},$unset:{lease:'',startedAt:'',usageKey:''}});
          committed=saved.matchedCount===1;
          return committed?back():fail();
        } finally {
          if(!committed){
            // Never decrement another request; release only this lease's slot, then remove its pending claim.
            if(attempted)await limits.updateOne({_id:usageKey},{$pull:{slots:lease}});
            await cache.deleteOne(fence);
          }
        }
      } catch { return fail(); }
    }
  }
  ports.route(route,'/record/:rid/acceptedwin-hint',StudentHint);
}
