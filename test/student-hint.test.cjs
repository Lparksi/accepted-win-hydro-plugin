const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

function fixture(seed = {}) {
  const rid = 'a'.repeat(24), calls = [], collections = new Map(), hooks = new Map(), routes = new Map(), indices=[];
  const record = { _id: rid, domainId:'class-a', uid:42, pid:7, status:2, score:10, lang:'cc', code:'int x = 2;', compilerTexts:[], ...seed.record };
  const config = { apiBase:'https://staging.example', secretKey:Buffer.alloc(32,1).toString('base64'), identityKey:Buffer.alloc(32,2).toString('base64'), siteKey:'synthetic', domains:['class-a'], hints:{enabled:true,domains:['class-a'],dailyLimit:1}, ...seed.config };
  function collection(name) {
    if (!collections.has(name)) collections.set(name,new Map());
    const rows = collections.get(name), matches=(row,f)=>{
      if (!row) return false;
      if (f.state && row.state!==f.state) return false;
      if (f.lease && row.lease!==f.lease) return false;
      if (f.$expr && row.slots.length>=f.$expr.$lt[1]) return false;
      return true;
    };
    return {
      async createIndex(f,o) {indices.push({name,f,o});},
      async findOne(f) { return name==='acceptedwin.config' ? config : structuredClone(rows.get(f._id)??null); },
      async updateOne(f, u, options) {
        let row=rows.get(f._id), upsertedCount=0;
        if (!row && options?.upsert) { row={_id:f._id,...u.$setOnInsert};rows.set(f._id,row);upsertedCount=1; }
        if (!matches(row,f)) return {matchedCount:0, modifiedCount:0, upsertedCount};
        if (u.$set) Object.assign(row,u.$set);
        if (u.$unset) for (const key of Object.keys(u.$unset)) delete row[key];
        if (u.$addToSet && !row.slots.includes(u.$addToSet.slots)) row.slots.push(u.$addToSet.slots);
        if (u.$pull) row.slots=row.slots.filter(x=>x!==u.$pull.slots);
        return {matchedCount:1,modifiedCount:1,upsertedCount};
      },
      async insertOne(row) {
        if (rows.has(row._id)) throw Object.assign(new Error('duplicate'),{code:11000});
        rows.set(row._id,structuredClone(row));
      },
      async deleteOne(f) { if(matches(rows.get(f._id),f)) rows.delete(f._id); },
    };
  }
  const hydro = {
    Handler:class{}, PRIV:{PRIV_USER_PROFILE:1}, PERM:{PERM_EDIT_DOMAIN:1n}, STATUS:{STATUS_WRONG_ANSWER:2},
    ValidationError:class extends Error{}, AccessDeniedError:class extends Error{},
    Types:{ObjectId:[x=>({nativeHydroId:x,toString(){return x;}})]}, db:{db:{collection}},
    RecordModel:{get:async (domain,id)=>{
      assert.match(id.nativeHydroId,/^[a-f0-9]{24}$/);
      return domain===record.domainId && id.nativeHydroId!=='0'.repeat(24)? {...record,_id:id}:null;
    }},
    ProblemModel:{get:async()=>({title:'Small numeric problem',content:'Read n and print the answer'}),canViewBy:()=>true},
  };
  const original = Module._load; Module._load=function(id,...args) {return id==='hydrooj'?hydro:original.call(this,id,...args);};
  try {require('../dist/index').apply({Route:(name,path,cls)=>routes.set(name,cls),injectUI(){},on:(name,fn)=>hooks.set(name,fn)});} finally {Module._load=original;}
  const setup=(page=new (routes.get('acceptedwin_student_hint') ?? class{})(), args={}, uid=42, teacher=false)=>{
    Object.assign(page,{args:{rid,level:'1',consent:'1',acceptedWinCsrf:'csrf-token',...args},session:{acceptedWinCsrf:'csrf-token'},domain:{_id:'class-a'},user:{_id:uid,hasPerm:()=>teacher},response:{body:{}},checkPriv(){if(!uid)throw new Error('login');},url(route,p){return '/'+route+'/'+(p?.rid??'');}});
    return page;
  };
  const fetcher = async (url, op) => {
    const body=JSON.parse(op.body);
    calls.push({path:new URL(url).pathname,body,headers:op.headers});
    if (seed.respond) return seed.respond(body);
    return Response.json({level:body.level,category:'logic',summary:'先核对循环范围',checkpoints:['检查首次循环','核对索引变化'],nextStep:'手动跟踪一次',creditsCharged:4,
      ...(body.level===2?{counterexample:{input:'1',expectedBehavior:'检查单元素结果'}}:{})});
  };
  return {calls,collections,hooks,record,routes,setup,fetcher,indices};
}
async function withFetch(env, fn) {
  const old=global.fetch;global.fetch=env.fetcher;
  try { await fn(); } finally {global.fetch=old;}
}

test('contest records never expose the card and even a forged POST is denied before any cloud call', async () => {
  const app=fixture({record:{contest:{id:'quiz'}}});
  assert.ok(app.routes.has('acceptedwin_student_hint'));
  const page=app.setup();
  page.response={template:'record_detail.html',body:{rdoc:app.record}};
  await app.hooks.get('handler/after/RecordDetail#get')(page);
  assert.equal(page.response.template,'record_detail.html');
  await withFetch(app,()=>page.post());
  assert.equal(page.response.status,403);
  assert.equal(app.calls.length,0);
});

test('only an opted-in owner or domain teacher with CSRF can request, with cached L1 visible before L2', async () => {
  const env=fixture({config:{hints:{enabled:true,domains:['class-a'],dailyLimit:5}}});
  await withFetch(env, async ()=>{
    for(const page of [env.setup(undefined,{},99),env.setup(undefined,{acceptedWinCsrf:'forged'}),env.setup(undefined,{consent:''})]){
      await page.post();assert.equal(page.response.status,403);
    }
    const early=env.setup(undefined,{level:'2'});
    await early.post();assert.equal(early.response.status,409);
    assert.equal(env.calls.length,0);
    const first=env.setup();
    await first.post();assert.equal(first.response.redirect,'/record_detail/'+'a'.repeat(24)+'#aw-hint-heading');
    const teacher=env.setup(undefined,{},99,true);
    await teacher.post();assert.equal(env.calls.length,1);
    const second=env.setup(undefined,{level:'2'});
    await second.post();assert.equal(env.calls.length,2);
    const [one,two]=env.calls;
    assert.equal(one.path,'/v1/student-hints');
    assert.match(one.headers['X-Accepted-Signature'],/^[a-f0-9]{64}$/);
    assert.equal(one.body.contest,false);
    assert.match(one.body.recordKey,/^[a-f0-9]{64}$/);
    assert.equal(one.body.requestKey,one.body.recordKey+':1');
    assert.equal(one.body.previousSummary,undefined);
    assert.equal(two.body.previousSummary,'先核对循环范围');
    assert.equal(two.body.requestKey,one.body.recordKey+':2');
    assert.doesNotMatch(JSON.stringify(one.body),/"uid"|"recordId"|"secretKey"/);
    const view=env.setup();view.response={template:'record_detail.html',body:{rdoc:env.record}};
    await env.hooks.get('handler/after/RecordDetail#get')(view);
    assert.equal(view.response.template,'acceptedwin_record_detail.html');
    assert.equal(view.response.body.awStudentHint.first.creditsCharged,4);
    assert.doesNotMatch(JSON.stringify(view.response.body.awStudentHint),/int x|model_name|completion_tokens|secretKey/i);
  });
});

test('parallel requests cannot overbook the daily per-student limit; confirmed upstream failure releases capacity', async () => {
  let n=0;
  const env=fixture({respond:body=>++n===1 ? Response.json({error:'hint_unavailable'},{status:503}) :
    Response.json({level:body.level,category:'logic',summary:'先核对循环范围',checkpoints:['检查首次循环','核对索引变化'],nextStep:'手动跟踪一次',creditsCharged:4})});
  await withFetch(env,async ()=>{
    const failed=env.setup();
    await failed.post();assert.equal(failed.response.status,503);
    const pages=[env.setup(),env.setup(undefined,{rid:'b'.repeat(24)})];
    await Promise.all(pages.map(x=>x.post()));
    assert.deepEqual(pages.map(x=>x.response.status??200).sort(),[200,429]);
    assert.equal(env.calls.length,2);
    assert.deepEqual(env.indices,[{name:'acceptedwin.hint_usage',f:{expiresAt:1},o:{name:'acceptedwin_hint_usage_expiry',expireAfterSeconds:0}}]);
    const stored=JSON.stringify([...env.collections].map(([name,rows])=>[name,[...rows.values()]]));
    assert.doesNotMatch(stored,/int x|Read n|compilerTexts|"uid"|"secretKey"/);
  });
});

test('missing opt-in, non-supported verdict and private material never leave the Hydro server', async () => {
  for (const seed of [
    {config:{hints:undefined}},
    {config:{hints:{enabled:false,domains:['class-a'],dailyLimit:5}}},
    {config:{hints:{enabled:true,domains:['elsewhere'],dailyLimit:5}}},
    {record:{status:1}},
    {record:{code:'// write to student@example.com'}},
  ]) {
    const env=fixture(seed);
    await withFetch(env,async()=>{
      const page=env.setup();
      await page.post();
      assert.ok([400,403].includes(page.response.status));
      assert.equal(env.calls.length,0);
      assert.equal(env.collections.has('acceptedwin.hint_usage'),false);
    });
  }
});

test('concurrent clicks on the same stage and a reload produce only one signed chargeable request', async () => {
  let start, finish;
  const started=new Promise(r=>{start=r;}), released=new Promise(r=>{finish=r;});
  const env=fixture({respond:async body=>{
    start();await released;
    return Response.json({level:body.level,category:'logic',summary:'核对循环范围',checkpoints:['检查首次循环','核对索引变化'],
      nextStep:'手动跟踪变化',creditsCharged:4,model_name:'private-test',completion_tokens:123});
  }});
  await withFetch(env,async()=>{
    const first=env.setup(), concurrent=env.setup();
    const run=first.post();
    await started;
    try {
      await concurrent.post();
      assert.equal(concurrent.response.status,409);
    } finally { finish(); }
    await run;
    const reload=env.setup();await reload.post();
    assert.equal(env.calls.length,1);
    assert.equal(reload.response.redirect,first.response.redirect);
    const persisted=JSON.stringify([...env.collections.get('acceptedwin.hint_cache').values()]);
    assert.doesNotMatch(persisted,/model_name|completion_tokens|private-test|int x/);
    assert.match(persisted,/核对循环范围/);
  });
});

test('markup is escaped, level two is earned through level one, and core record content survives the overlay', () => {
  const nunjucks=require('nunjucks');
  class RecordParent extends nunjucks.Loader {
    getSource(name) { return name==='record_detail.html'
      ? {src:'{% block content %}<section>Core Hydro record detail</section>{% endblock %}',path:name,noCache:true} : null; }
  }
  const environment=new nunjucks.Environment([new nunjucks.FileSystemLoader(require('node:path').join(__dirname,'../templates')),new RecordParent()],{autoescape:true});
  const actions={action:'/record/abc/acceptedwin-hint',csrf:'fixture-csrf'};
  const step1={level:1,category:'logic',summary:'<img src=x onerror=alert(1)>',checkpoints:['first','second'],creditsCharged:4,nextStep:'Check again'};
  const render=(hint)=>environment.render('acceptedwin_record_detail.html',{awStudentHint:hint});
  assert.match(render(null),/Core Hydro record detail/);
  assert.doesNotMatch(render(null),/aw-student-hint/);
  assert.match(render(actions),/name="level" value="1"/);
  assert.doesNotMatch(render(actions),/name="level" value="2"/);
  const revealed=render({...actions,first:step1});
  assert.match(revealed,/name="level" value="2"/);
  assert.match(revealed,/&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.doesNotMatch(revealed,/<img\b/);
  assert.match(revealed,/本次 4 积分/);
});

test('credit quotes remain model blind even with unexpected private details in the transport',async()=>{
  const config={apiBase:'https://staging.example',siteKey:'fixture',secretKey:'fixture'};
  const page=await require('../dist/billing').getBillingPage(config,async()=>Response.json({
    mode:'test',balance:100,creditRanges:{studentHint:{min:3,max:4},weeklyReport:{min:6,max:8},testdata:{min:11,max:16}},
    packages:['intro','class','school'].map(id=>({id,label:id,currency:'usd',unitAmount:500,credits:5000,model_name:'private-fixture'})),
    orders:[],ledger:[{created_at:1000,delta:4,kind:'refund',reason:'reservation_release',reference_id:'safe-ticket',completion_tokens:123}],
    model_name:'private-fixture'
  }));
  assert.equal(page.kind,'available');
  assert.deepEqual(page.account.creditRanges.studentHint,{min:3,max:4});
  assert.equal(page.account.ledger[0].label,'结算退回');
  assert.doesNotMatch(JSON.stringify(page),/private-fixture|model_name|completion_tokens/);
});

test('verified npm Hydro distributions retain the integration hook and render the exact default parent template', {
  skip:!process.env.ACCEPTEDWIN_HYDRO_COMPAT
},()=>{
  const {execFileSync}=require('node:child_process'),{join}=require('node:path'),nunjucks=require('nunjucks');
  const packages=process.env.ACCEPTEDWIN_HYDRO_COMPAT;
  const read=(archive,file)=>execFileSync('tar',['-xOf',join(packages,archive+'.tgz'),'package/'+file],{encoding:'utf8'});
  for(const [hydro,framework,ui] of [['4.19.1','0.1.5','4.57.0'],['5.1.0','0.3.2','4.59.1']]){
    const record=read('hydrooj-'+hydro,'src/handler/record.ts');
    assert.match(record,/ctx\.Route\('record_detail', '\/record\/:rid'/);
    assert.match(record,/record\.get\(domainId, rid\)/);
    assert.match(record,/this\.response\.template = 'record_detail.html'/);
    const plugin=read('hydrooj-'+hydro,'src/plugin-api.ts');
    assert.match(plugin,/default as RecordModel/);
    assert.match(plugin,/default as ProblemModel/);
    assert.match(plugin,/@hydrooj\/framework\/validator/);
    assert.match(read('hydrooj-framework-'+framework,'validator.ts'),/Types\.ObjectId\s*=\s*\[/);
    assert.match(read('hydrooj-framework-'+framework,'server.ts'),/handler\/after\/\$\{name\}#\$\{method\}/);
    const actual=read('hydrooj-ui-default-'+ui,'templates/record_detail.html');
    assert.match(actual,/{% block content %}/);
    class DefaultSource extends nunjucks.Loader {
      getSource(name){
        const src=({
          'record_detail.html':actual,
          'layout/basic.html':'<main>{% block content %}{% endblock %}</main>',
          'components/problem.html':'',
          'record_detail_status.html':'<div>Upstream status</div>',
          'record_detail_summary.html':'<div>Upstream summary</div>',
        })[name];
        return src===undefined?null:{src,path:name,noCache:true};
      }
    }
    const env=new nunjucks.Environment([new nunjucks.FileSystemLoader(join(__dirname,'../templates')),new DefaultSource()],{autoescape:true});
    const html=env.render('acceptedwin_record_detail.html',{
      rdoc:{status:2,code:'code remains visible',files:{},lang:'cc',domainId:'class-a',_id:'abc'},
      UiContext:{},typeof:(v)=>typeof v, set:(obj,k,v)=>{obj[k]=v;return '';},
      _:(key)=>key, user:{render_inline:()=>''}, handler:{user:{hasPerm:()=>false}},
      model:{setting:{langs:{cc:{highlight:'cpp',display:'C++'}}}},
      perm:{}, size:(n)=>n, datetimeSpan:()=>'',allRevs:{},
      awStudentHint:{action:'/record/abc/acceptedwin-hint',csrf:'fixture-csrf'}
    });
    assert.match(html,/Upstream status/);
    assert.match(html,/code remains visible/);
    assert.match(html,/查看排查方向/);
  }
});

test('the signed request allows the entire server deadline plus transport margin', async () => {
  const env=fixture(), timeout=AbortSignal.timeout, seen=[];
  AbortSignal.timeout=ms=>{seen.push(ms);return timeout(ms);};
  try { await withFetch(env,async()=>await env.setup().post()); }
  finally { AbortSignal.timeout=timeout; }
  assert.equal(env.calls.length,1);
  assert.deepEqual(seen,[55000]);
});

function encryptedFixture(receipt){
  const {createCipheriv}=require('node:crypto');
  const iv=Buffer.alloc(12,3);
  const cipher=createCipheriv('aes-256-gcm',Buffer.alloc(32,9),iv).setAAD(Buffer.from(receipt.id));
  const data=Buffer.concat([cipher.update(JSON.stringify({level:1,category:'logic',summary:'检查循环范围',
    checkpoints:['看起点','看终点'],nextStep:'手动模拟'})),cipher.final()]);
  return Response.json({receipt,sealed:['v1',iv,cipher.getAuthTag(),data].map(v=>v.toString('base64url')).join('.')});
}

test('persist before ACK, recover a lost ACK without forwarding code or consuming another slot',async()=>{
  const receipt={id:'a'.repeat(36),cost:3,proof:'b'.repeat(64)};
  let attempts=0;
  const env=fixture({respond:body=>{
    if(body.delivery==='confirm-v1')return encryptedFixture(receipt);
    assert.equal(body.delivery,'ack-v1');
    assert.equal(env.collections.get('acceptedwin.hint_cache').get(body.requestKey).state,'complete');
    assert.deepEqual(Object.keys(body).sort(),['cost','delivery','domainId','id','proof','requestKey']);
    if(++attempts<3) throw new Error('lost ACK');
    return Response.json({creditsCharged:3,unlock:Buffer.alloc(32,9).toString('hex')});
  }});
  await withFetch(env,async()=>{
    const first=env.setup();await first.post();
    const row=env.collections.get('acceptedwin.hint_cache').get(env.calls[0].body.requestKey);
    assert.deepEqual(row.receipt,receipt);
    assert.equal(row.hint,undefined);
    assert.equal(attempts,2);
    const confirm=env.setup(undefined,{confirmOnly:'1'});await confirm.post();
    assert.equal(attempts,3);
    assert.equal(row.receipt,undefined);
    assert.equal(row.hint.creditsCharged,3);
    await env.setup(undefined,{confirmOnly:'1'}).post();
    assert.equal(env.calls.length,4);
    assert.equal(env.calls.filter(c=>c.body.codeSnippet).length,1);
  });
});

test('lost generation response leaves no local usage or ACK and a later attempt can succeed',async()=>{
  let lost=true;
  const env=fixture({respond:body=>{
    if(lost){lost=false;throw new Error('dropped');}
    if(body.delivery==='ack-v1')return Response.json({error:'delivery_expired'},{status:409});
    return encryptedFixture({id:'a'.repeat(36),cost:2,proof:'f'.repeat(64)});
  }});
  await withFetch(env,async()=>{
    const first=env.setup();await first.post();
    assert.equal(first.response.status,503);
    assert.equal(env.calls.length,1);
    assert.equal(env.collections.get('acceptedwin.hint_cache').size,0);
    await env.setup().post();
    const row=env.collections.get('acceptedwin.hint_cache').get(env.calls[0].body.requestKey);
    assert.equal(row.expired,true);
    assert.equal(row.receipt,undefined);
    await env.setup().post();
    assert.equal(env.calls.length,3);
  });
});
