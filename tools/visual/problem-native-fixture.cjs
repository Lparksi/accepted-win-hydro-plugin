const { execFileSync }=require('node:child_process');
const { join }=require('node:path');
const {readFileSync}=require('node:fs');
const translations=new Map(readFileSync(join(__dirname,'../../locales/zh.yaml'),'utf8').split('\n').filter(l=>l.startsWith('acceptedwin_problem_')).map(l=>{const at=l.indexOf(':');return [l.slice(0,at),JSON.parse(l.slice(at+1).trim())];}));
const nunjucks=require('nunjucks');
const upstreamNames=new Set(['problem_edit.html','problem_detail.html','problem_files.html']);
const base='<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>HydroOJ · 题目工具（合成样例）</title><main class="main">{% block content %}{% endblock %}</main></html>';
const stubParts={
  'layout/basic.html':base,
  'components/nothing.html':'{% macro render(message) %}{{ message }}{% endmacro %}',
  'components/md_hint.html':'',
  'partials/problem_default.md':'## 题目描述',
  'partials/category.html':'',
  'partials/problem_description.html':'<p>在给定的整数序列中求最大值。</p>',
  'partials/problem_files.html':'<div class="section__body typo">原生文件列表</div>',
  'partials/problem_sidebar.html':'<section class="section side"><div class="section__header"><h2 class="section__title">题目导航</h2></div><div class="section__body"><a href="/p/P73/submit">提交代码</a></div></section>',
};
function upstreamFixture(archive,version){
  const read=name=>execFileSync('tar',['-xOf',archive,'package/'+name],{encoding:'utf8',maxBuffer:8_000_000});
  const raw=Object.fromEntries([...upstreamNames].map(name=>[name,read('templates/'+name)]));
  class HydroTemplates extends nunjucks.Loader {
    getSource(name) {
      const src=raw[name]??stubParts[name];
      return src===undefined?null:{src,path:name,noCache:true};
    }
  }
  const env=new nunjucks.Environment([new nunjucks.FileSystemLoader(join(__dirname,'../../templates')),new HydroTemplates()],{autoescape:true});
  env.addFilter('contentLang',()=>['zh']);
  env.addFilter('problemPreview',x=>String(x??''));
  env.addFilter('statementRender',()=> '示例题面。');
  env.addFilter('toString',x=>String(x??''));
  const url=(route,params)=>'/upstream/'+route+'/'+(params?.pid??'');
  function render(view,extra={}){
    const panel={pid:'P73',title:'序列最大值',constraints:'n ≤ 1000；每个整数的绝对值不超过 1000000。',requestId:'fixture',
      csrf:'fixture',formProof:'fixture-proof',postUrl:'/p/73/acceptedwin-testdata',refreshUrl:'/p/P73/acceptedwin-testdata?acceptedWinTask=fixture',
      filesUrl:'/p/P73/files',canImport:false,...extra};
    const pdoc={pid:'P73',title:'序列最大值',domainId:'class-a',docId:73,content:'读取一组整数。',tag:[],nSubmit:12,nAccept:5,difficulty:3,config:{type:'default',subType:'',timeMax:1000,timeMin:1000,memoryMax:256,memoryMin:256}};
    const handler={args:{domainId:'class-a'},request:{query:{}},session:{},user:{_id:7,hasPriv:()=>false,hasPerm:()=>true,own:()=>false}};
    return env.render(view==='context'?'acceptedwin_problem_testdata.html':'acceptedwin_problem_'+view+'_native.html',{
      pdoc:view==='create'?undefined:pdoc,handler,perm:{},PRIV:{},STATUSES:{},STATUS:{},
      psdoc:{},UiContext:{},set:()=>'',url,
      _:(k)=> k.startsWith('problem_type.')?{format:()=>'常规题'}:(translations.get(k)??k),
      model:{builtin:{STATUS_CODES:{}},setting:{SETTINGS_BY_KEY:{viewLang:{range:{zh:'中文'}}}},system:{get:()=> 'HydroOJ'}},lib:{difficulty:()=>3},
      user:{render_inline:()=> '合成账号'},form:{form_text:p=>new nunjucks.runtime.SafeString('<label>'+p.name+'<input name="'+p.name+'"></label>')},
      noscript_note:{render:()=>''},additional_file:[],statements:[],stmtLangs:['zh'],preferredLang:'zh',
      page_name:'problem_'+view,
      awProblemCreateCsrf:view==='create'?'fixture-csrf':undefined,
      awProblemTestdataLink:view==='detail'?panel.postUrl:undefined,
      awProblemTestdata:panel,
    });
  }
  return {render,css:()=>read('public/theme-'+version+'.css')};
}
module.exports={upstreamFixture};
