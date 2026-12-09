const test=require('node:test');
const assert=require('node:assert/strict');
const {registerNativeProblemTestdata}=require('../dist/problem-testdata-hooks');
const route='acceptedwin_problem_testdata';
function fixture(allowed=true) {
  const hooks=new Map(), seen=[];
  registerNativeProblemTestdata({createPerm:1n,on:(e,fn)=>hooks.set(e,fn),active:async()=>allowed,
    resolveCreatedPid:async(_,id)=>typeof id==='number'?id:73,panel:async(_page,pid)=>{seen.push(pid);return {pid};},csrf:()=> 'test-csrf'});
  const page=(template='problem_edit.html',body={page_name:'problem_create'})=>({
    args:{},request:{body:{}},user:{_id:9,hasPerm:()=>true},domain:{_id:'class-a'},
    session:{acceptedWinCsrf:'test-csrf'},response:{template,body,redirect:''},
    url:(name,params)=>'/'+name+'/'+(params?.pid??'')
  });
  return {hooks,seen,page};
}
test('native create offers opt-in only, then routes after success with Hydro’s actual PID',async()=>{
  const {hooks,page}=fixture();
  const get=page();await hooks.get('handler/after/ProblemCreate#get')(get);
  assert.equal(get.response.template,'acceptedwin_problem_create_native.html');
  assert.equal(get.response.body.awProblemCreateCsrf,'test-csrf');
  const p=page('',{pid:1037});
  p.request.body={pid:'forged-form-pid',acceptedWinGenerateAfterCreate:'1',acceptedWinCsrf:'test-csrf'};
  p.response.redirect='/problem_files/1037';
  await hooks.get('handler/after/ProblemCreate#post')(p);
  assert.equal(p.response.redirect,'/'+route+'/1037');
});
test('create opt-in cannot be inferred from query, missing CSRF, error or failed authorization',async()=>{
  for(const invalid of ['query','csrf','status','redirect','disabled','permission']){
    const {hooks,page}=fixture(invalid!=='disabled');
    const p=page('',{pid:'T4'});
    p.request.body={acceptedWinGenerateAfterCreate:'1',acceptedWinCsrf:'test-csrf'};
    p.response.redirect='/problem_files/T4';
    if(invalid==='query'){p.args={...p.request.body};p.request.body={};}
    if(invalid==='csrf')p.session={};
    if(invalid==='status')p.response.status=400;
    if(invalid==='redirect')p.response.redirect='/another';
    if(invalid==='permission')p.user.hasPerm=()=>false;
    const initial=p.response.redirect;
    await hooks.get('handler/after/ProblemCreate#post')(p);
    assert.equal(p.response.redirect,initial,invalid);
  }
});
test('native details/sidebar and edit/files use authoritative problem context and fail closed on contest, references and other domains',async()=>{
  const {hooks,page,seen}=fixture();
  for(const name of ['detail','edit','files']){
    const p=page('problem_'+name+'.html',{});
    p.args.pid='untrusted-form-alias';
    p.pdoc={domainId:'class-a',docId:73,pid:'P73'};
    await hooks.get('handler/after/Problem'+name[0].toUpperCase()+name.slice(1)+'#get')(p);
    assert.equal(p.response.template,'acceptedwin_problem_'+name+'_native.html');
    assert.equal(p.response.body.page_name,'problem_'+name);
    if(name==='detail')assert.equal(p.response.body.awProblemTestdataLink,'/'+route+'/73');
    else assert.deepEqual(p.response.body.awProblemTestdata,{pid:73});
  }
  assert.deepEqual(seen,[73,73]);
  for(const invalid of ['contest','reference','domain','pjax']){
    const p=page('problem_files.html',{});
    p.pdoc={domainId:'class-a',docId:73,pid:'P73'};
    if(invalid==='contest')p.tdoc={};
    if(invalid==='reference')p.pdoc.reference={pid:'P41'};
    if(invalid==='domain')p.pdoc.domainId='other';
    if(invalid==='pjax')p.args.pjax=true;
    await hooks.get('handler/after/ProblemFiles#get')(p);
    assert.equal(p.response.template,'problem_files.html',invalid);
  }
});

test('actual published native problem templates keep their forms and files alongside the scoped hooks', {
  skip:!process.env.ACCEPTEDWIN_HYDRO_COMPAT,
},()=>{
  const {upstreamFixture}=require('../tools/visual/problem-native-fixture.cjs');
  const {join}=require('node:path');
  for(const version of ['4.57.0','4.59.1']){
    const fixture=upstreamFixture(join(process.env.ACCEPTEDWIN_HYDRO_COMPAT,'hydrooj-ui-default-'+version+'.tgz'),version);
    const create=fixture.render('create');
    assert.match(create,/name="title"/);
    assert.match(create,/name="content"/);
    assert.match(create,/name="acceptedWinGenerateAfterCreate" value="1">/);
    assert.match(create,/创建题目后直接生成 20 组测试数据/);
    assert.match(fixture.render('detail'),/题目导航/);
    assert.match(fixture.render('detail'),/\/p\/73\/acceptedwin-testdata/);
    assert.match(fixture.render('edit'),/name="content"/);
    assert.match(fixture.render('edit'),/生成 20 组测试数据/);
    assert.match(fixture.render('files'),/原生文件列表/);
    assert.match(fixture.render('files'),/id="acceptedwin-testdata"/);
    const archive={id:'fixture',status:'completed',statusLabel:'已完成'};
    const unsupported=fixture.render('context',{task:archive,canImport:false});
    assert.match(unsupported,/下载 ZIP/);
    assert.doesNotMatch(unsupported,/name="action" value="import"/);

  }
});

test('browser places one non-default checkbox in the real native POST form and embeds file/details panels in their native columns',{
  skip:!process.env.ACCEPTEDWIN_HYDRO_COMPAT||!process.env.TEST_CHROMIUM,
},async t=>{
  const {upstreamFixture}=require('../tools/visual/problem-native-fixture.cjs');
  const {join}=require('node:path');
  const {chromium}=require('playwright-core');
  const browser=await chromium.launch({executablePath:process.env.TEST_CHROMIUM,chromiumSandbox:process.env.TEST_CHROMIUM_NO_SANDBOX!=='1',args:['--disable-dev-shm-usage']});
  t.after(()=>browser.close());
  for(const version of ['4.57.0','4.59.1']){
    const fixture=upstreamFixture(join(process.env.ACCEPTEDWIN_HYDRO_COMPAT,'hydrooj-ui-default-'+version+'.tgz'),version);
    const page=await browser.newPage({viewport:{width:390,height:844}});
    await page.setContent(fixture.render('create'));
    const zero=await page.locator('form[method=post]').evaluate(form=>new FormData(form).has('acceptedWinGenerateAfterCreate'));
    assert.equal(zero,false);
    await page.locator('form[method=post] input[name=acceptedWinGenerateAfterCreate]').check();
    assert.equal(await page.locator('form[method=post]').evaluate(form=>new FormData(form).get('acceptedWinGenerateAfterCreate')),'1');
    await page.setContent(fixture.render('detail'));
    assert.equal(await page.locator('[data-sticky=large] a[href="/p/73/acceptedwin-testdata"]').count(),1);
    await page.setContent(fixture.render('files'));
    const inside=page.locator('.medium-5.columns #acceptedwin-testdata');
    assert.equal(await inside.count(),1);
    await page.addStyleTag({content:fixture.css()});
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),390);
    await page.close();
  }
});

test('official Framework dispatch uses handler classes, not router keys', {skip:!process.env.ACCEPTEDWIN_HYDRO_COMPAT},()=>{
  const {execFileSync}=require('node:child_process');
  const {join}=require('node:path');
  const read=(name,path)=>execFileSync('tar',['-xOf',join(process.env.ACCEPTEDWIN_HYDRO_COMPAT,name+'.tgz'),'package/'+path],{encoding:'utf8'});
  const {hooks}=fixture();
  for(const [hydro,framework] of [['4.19.1','0.1.5'],['5.1.0','0.3.2']]){
    const dispatch=read('hydrooj-framework-'+framework,'server.ts');
    assert.match(dispatch,/HandlerClass\.name\)\.replace\(\/Handler\$\//);
    assert.ok(dispatch.includes('handler/after/${name}#${method}'));
    const upstream=read('hydrooj-'+hydro,'src/handler/problem.ts');
    for(const [name,methods] of [['problem_create',['get','post']],['problem_detail',['get']],['problem_edit',['get']],['problem_files',['get']]]){
      const match=upstream.match(new RegExp("ctx\\.Route\\('"+name+"', '[^']+', (\\w+)"));
      assert.ok(match,name);
      for(const method of methods)assert.ok(hooks.has('handler/after/'+match[1].replace(/Handler$/,'')+'#'+method),name);
    }
    const record=read('hydrooj-'+hydro,'src/handler/record.ts').match(/ctx\.Route\('record_detail', '[^']+', (\w+)/);
    assert.ok(record);
    const index=require('node:fs').readFileSync('src/index.ts','utf8');
    assert.ok(index.includes('handler/after/'+record[1].replace(/Handler$/,'')+'#get'));
  }
});
