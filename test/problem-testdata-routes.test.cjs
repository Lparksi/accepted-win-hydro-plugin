const assert=require('node:assert/strict');
const test=require('node:test');
const {readFileSync}=require('node:fs');
const {join}=require('node:path');
const {initialProblemConstraints,signedProblemArchive,registerProblemTestdata}=require('../dist/problem-testdata-routes');
const id='f68f1775-c6e9-4942-8c5f-98ce6581ffc9', tenant='6ede3c31-b397-472f-8a9d-4e60d056625a';
const cfg={domains:['demo'],siteKey:'testFixture',secretKey:Buffer.alloc(32,1).toString('base64'),apiBase:'https://synthetic.invalid',identityKey:Buffer.alloc(32,2).toString('base64')};
const archive=readFileSync(join(__dirname,'fixtures/acceptedwin-20-points.zip'));
const coupon=(url=`${cfg.apiBase}/download/${tenant}/${id}?expires=${Math.floor(Date.now()/1000)+300}&sig=${'a'.repeat(64)}`)=>({url,expiresIn:300,domainId:'demo',source:'manual'});
function setup() {
  let registered;
  const spec={problem:{domainId:'demo',docId:19,pid:'P2419',title:'训练题',content:'输入范围：1 ≤ n ≤ 2000'}, stored: null, domain:true, problemEdit:true, available:true, zip:archive, writes:[], saves:[], http:[]};
  const ui=registerProblemTestdata({
    Handler:class{},editDomainPerm:1n,editProblemPerm:2n,config:async()=>spec.config??cfg,csrf:()=> 'csrf',
    getProblem:async(_d,pid)=>spec.canView===false?null:typeof pid==='number'&&pid!==spec.problem.docId?null:spec.problem,findTask:async()=>spec.stored,saveTask:async v=>{if(spec.saveFails)throw new Error('synthetic persistence interruption');spec.saves.push(v);spec.stored=v;},
    route:(name,path,handler)=>{registered={name,path,handler};},
  });
  const page=(args={})=>Object.assign(new registered.handler(),{args:{pid:'19',acceptedWinCsrf:'csrf',...args},session:{acceptedWinCsrf:'csrf'},user:{_id:42,hasPerm:(m)=>m===1n?spec.domain:spec.problemEdit},
    domain:{_id:'demo'},response:{body:{},headers:{},addHeader(name,v){this.headers[name]=v;}},
    url(name,p){return '/d/demo/p/'+p.pid+'/'+name+(p.query?'?'+new URLSearchParams(p.query):'');}});
  const fetch=async(raw,opts={})=>{
    const url=new URL(raw);spec.http.push({url,opts});
    if(url.pathname==='/v1/tasks/testdata')return Response.json({id,status:'pending'},{status:202});
    if(url.pathname==='/v1/tasks/'+id)return Response.json({id,status:'completed',domainId:'demo',source:'manual'});
    if(url.pathname==='/v1/tasks/'+id+'/download')return Response.json(spec.coupon??coupon());
    if(url.pathname==='/download/'+tenant+'/'+id){
      if(spec.revoke)spec.problemEdit=false;
      await spec.beforeArtifact?.();
      return new Response(spec.zip,{status:200,headers:{'content-type':'application/zip',...(spec.zipLength?{'content-length':String(spec.zipLength)}:{})}});
    }
    throw new Error('unexpected fixture');
  };
  spec.stored={_id:id,domainId:'demo',uid:42,apiBase:cfg.apiBase,siteKey:cfg.siteKey,taskType:'testdata',problemDocId:19,problemId:'19',createdAt:new Date()};
  return {ui,registered,page,spec,fetch};
}
async function withFetch(f,fn){const old=global.fetch;global.fetch=f.fetch;try{return await fn();}finally{global.fetch=old;}}
test('problem context prefills only the authorized native problem, with bounded multibyte statement extraction',async()=>{
  const f=setup();assert.equal(f.registered.name,'acceptedwin_problem_testdata');assert.equal(f.registered.path,'/p/:pid/acceptedwin-testdata');
  const p=await f.ui.panel(f.page(),'P2419');
  assert.equal(p.pid,'P2419');assert.equal(p.title,'训练题');assert.match(p.constraints,/输入范围：1 ≤ n ≤ 2000/);
  assert.match(p.postUrl,/\/p\/19\//);assert.equal(f.spec.http.length,0);
  const page=f.page();await page.get();assert.deepEqual(page.response.headers,{'Cache-Control':'private, no-store','Referrer-Policy':'no-referrer'});
  const prefill=initialProblemConstraints('多字节'.repeat(180),JSON.stringify({zh:'头部'+('中'.repeat(5000))+'末尾数据范围'}));
  assert.ok(Buffer.byteLength(prefill)<12000);assert.match(prefill,/头部/);assert.match(prefill,/末尾数据范围/);
  f.spec.problem.domainId='other';assert.equal(await f.ui.panel(f.page(),'P2419'),null);
});
test('both native permissions and CSRF are necessary before generation or import',async()=>{
  const f=setup();await withFetch(f,async()=>{
    for(const mode of ['domain','problemEdit','csrf']){
      f.spec.domain=true;f.spec.problemEdit=true;
      if(mode!=='csrf')f.spec[mode]=false;
      const p=f.page({action:'import',taskId:id,confirmImport:'1',...(mode==='csrf'?{acceptedWinCsrf:'wrong'}:{})});
      await p.post();assert.equal(p.response.status,403);assert.equal(p.response.headers['Cache-Control'],'private, no-store');
    }
  });
  assert.equal(f.spec.http.length,0);assert.equal(f.spec.writes.length,0);
});
test('native generation binds canonical doc id, ignores body problem overrides, and returns to native files',async()=>{
  const f=setup();await withFetch(f,async()=>{
    const form=await f.ui.panel(f.page(),19);
    const p=f.page({action:'generate',requestId:form.requestId,formProof:form.formProof,problemId:'OTHER/P9999',constraints:'1 ≤ n ≤ 10'});
    await p.post();
    assert.match(p.response.redirect,/problem_files\?acceptedWinTask=.*#acceptedwin-testdata$/);
    const body=JSON.parse(f.spec.http[0].opts.body);
    assert.equal(body.problemId,'19');assert.equal(body.domainId,'demo');assert.equal(body.constraints,'1 ≤ n ≤ 10');
    assert.equal(f.spec.saves[0].problemDocId,19);assert.equal(f.spec.saves[0].uid,42);
  });
});
test('stock Hydro declines direct import and binds authorized signed ZIP links to this problem',async()=>{
  const f=setup();await withFetch(f,async()=>{
    const p=f.page({action:'import',taskId:id,confirmImport:'1'});await p.post();assert.equal(p.response.status,409);
    assert.equal(f.spec.http.length,0);
    f.spec.stored.problemDocId=20;
    const off=f.page({action:'download',taskId:id});await off.post();assert.equal(off.response.status,403);
    f.spec.stored.problemDocId=19;
    const download=f.page({action:'download',taskId:id});await download.post();
    assert.match(download.response.redirect,/\/download\//);
    f.spec.coupon=coupon(coupon().url.replace('synthetic.invalid','wrong.invalid'));
    const bad=f.page({action:'download',taskId:id});await bad.post();assert.equal(bad.response.status,503);
    assert.equal(signedProblemArchive(coupon(coupon().url+'&sig='+'a'.repeat(64)),cfg,'demo',id),null);
  });
});
test('stale alias, rotated site config and invisible problems never submit a task',async()=>{
  const f=setup();await withFetch(f,async()=>{
    const form=await f.ui.panel(f.page(),19);
    const input={action:'generate',requestId:form.requestId,formProof:form.formProof,constraints:'n ≤ 10'};
    const stale=f.page({...input,pid:'P2419'});await stale.post();assert.equal(stale.response.status,409);
    f.spec.config={...cfg,secretKey:Buffer.alloc(32,3).toString('base64')};
    const changed=f.page(input);await changed.post();assert.equal(changed.response.status,409);
    f.spec.config=cfg;f.spec.canView=false;
    const denied=f.page(input);await denied.get();assert.equal(denied.response.status,403);
    await denied.post();assert.equal(denied.response.status,403);assert.equal(f.spec.http.length,0);
  });
});
test('if cloud generation succeeded but local binding could not be saved, reuse the same request',async()=>{
  const f=setup();await withFetch(f,async()=>{
    f.spec.saveFails=true;
    const form=await f.ui.panel(f.page(),19);
    const payload={action:'generate',requestId:form.requestId,formProof:form.formProof,constraints:'n≤10'};
    const failed=f.page(payload);await failed.post();assert.equal(failed.response.status,503);
    assert.equal(failed.response.body.awProblemTestdata.requestId,form.requestId);
    f.spec.saveFails=false;
    const retry=f.page(payload);await retry.post();
    assert.equal(JSON.parse(f.spec.http[0].opts.body).requestId,JSON.parse(f.spec.http[1].opts.body).requestId);
    assert.equal(f.spec.saves.length,1);
  });
});
