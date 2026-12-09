const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { join } = require('node:path');
const { render } = require('../tools/visual/fixture.cjs');
const file = path => fs.readFileSync(join(__dirname, '..', path),'utf8');

test('record help uses native Hydro components and no separate theme',()=>{
  const template=file('templates/partials/acceptedwin_student_hint.html');
  const style=file('templates/partials/acceptedwin_student_hint_styles.html');
  const result=file('templates/acceptedwin_hint_result.html');
  assert.match(template,/class="section aw-student-hint"/);
  assert.match(template,/class="section__header"/);
  assert.match(template,/class="section__title"[^>]*>调试提示</);
  assert.match(template,/class="section__body typo"/);
  assert.match(template,/卡住时先看排查方向，需要时再看一个小反例，帮你自己找出问题。/);
  assert.match(template,/发送本次代码与题目信息获取提示/);
  assert.match(template,/查看排查方向/);
  assert.match(template,/再看一个小反例/);
  assert.match(template,/每次约 3–4 积分，失败不扣费/);
  assert.match(template,/class="primary rounded button"/);
  assert.match(style,/#e5e7eb/);
  assert.doesNotMatch(template+style+result,/ACCEPTED\.WIN|@font-face|box-shadow:\s*(?!none\b)[^;]+|background[^;]*gradient/i);
  assert.match(result,/class="section aw-student-hint"/);
});
test('management and domain task pages sit in native sidebars; core actions and tables stay accessible',()=>{
  const admin=file('templates/acceptedwin_settings.html');
  const billing=file('templates/acceptedwin_billing.html');
  const teacher=file('templates/acceptedwin_teacher.html');
  const zh=file('locales/zh.yaml');
  assert.match(admin,/extends "manage_base.html"/);
  assert.match(admin,/比赛提交自动停用调试提示/);
  assert.match(billing,/extends "manage_base.html"/);
  assert.match(teacher,/extends "domain_base.html"/);
  assert.doesNotMatch(zh,/accepted\.win|额度/i);
  for (const [view,state] of [['settings','connected'],['billing','catalog'],['workbench','mixed']]){
    const html=render(view,state);
    assert.match(html,/class="section__title/);
    assert.match(html,/rounded button/);
    assert.doesNotMatch(html,/aw-brand-name|aw-brand-icon|ACCEPTED\.WIN ·|@font-face/i);
    if(view!=='settings')assert.match(html,/<table class="data-table aw-table"/);
  }
});

test('both published default Hydro sidebars render settings, billing and workbench blocks', {
  skip:!process.env.ACCEPTEDWIN_HYDRO_COMPAT,
},()=>{
  const {execFileSync}=require('node:child_process');
  const nunjucks=require('nunjucks');
  const pack=process.env.ACCEPTEDWIN_HYDRO_COMPAT;
  for(const version of ['4.57.0','4.59.1']){
    const bases=Object.fromEntries(['manage_base.html','domain_base.html'].map(name=>[name,execFileSync('tar',['-xOf',join(pack,'hydrooj-ui-default-'+version+'.tgz'),'package/templates/'+name],{encoding:'utf8'})]));
    class HydroBase extends nunjucks.Loader {
      getSource(name) {
        const src=bases[name]??(name==='layout/basic.html'?'{% block content %}{% endblock %}':undefined);
        return src===undefined?null:{src,path:name,noCache:true};
      }
    }
    const env=new nunjucks.Environment([new nunjucks.FileSystemLoader(join(__dirname,'../templates')),new HydroBase()],{autoescape:true});
    env.addGlobal('_',value=>value);
    env.addGlobal('sidemenu',{render_item:(_icon,name)=>'Menu: '+name});
    env.addGlobal('ui',{getNodes(name){return name==='ControlPanel'?[{name:'站点积分',icon:'info'}]:[{name:'教师工作台',args:{family:'Properties',icon:'info'},checker:()=>true}];}});
    const setup=env.render('acceptedwin_settings.html',{settingsUrl:'/settings'});
    const billing=env.render('acceptedwin_billing.html',{settingsUrl:'/settings'});
    const teacher=env.render('acceptedwin_teacher.html',{view:'workbench',taskCounts:{total:0,active:0,failed:0,completed:0},navUrls:{}});
    for(const html of [setup,billing,teacher]){
      assert.match(html,/class="medium-9 columns"/);
      assert.match(html,/class="section side"/);
    }
    assert.match(setup,/教研服务设置/);
    assert.match(billing,/Menu: 站点积分/);
    assert.match(teacher,/Menu: 教师工作台/);
  }
});
