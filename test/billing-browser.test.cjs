// Local Chromium and a receipt stub. No networked Stripe or Hydro server is required.
const { test } = require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const {join}=require('node:path');
const {tmpdir}=require('node:os');
const {createServer}=require('node:http');
const {spawn}=require('node:child_process');
const {once}=require('node:events');
const {setTimeout:sleep}=require('node:timers/promises');
const {checkoutCards}=require('../dist/billing.js');

test('Chromium preserves retry intent and opens a different plan after bfcache return',
  {skip:!process.env.TEST_CHROMIUM,timeout:45000},async t=>{
  const profile=await fs.mkdtemp(join(tmpdir(),'accepted-billing-'));
  const component=await fs.readFile(join(__dirname,'../templates/partials/acceptedwin_checkout.html'),'utf8');
  const template=await fs.readFile(join(__dirname,'../templates/acceptedwin_billing.html'),'utf8');
  const form=template.match(/<form method="post" data-aw-checkout>[\s\S]*?<\/form>/)[0];
  const orders=new Map();let posts=0,gets=0;
  const server=createServer(async(req,res)=>{
    if(req.url==='/billing' && req.method==='GET'){
      gets++;
      const cards=checkoutCards(['trial','standard','school'].map(id=>({id,label:id,currency:'usd',unitAmount:500,credits:5})));
      const html=cards.map(plan=>form.replace(/{{ plan\.(\w+) }}/g,(_,field)=>plan[field])
        .replace('{{ account.mode }}','test').replace('{{ acceptedWinCsrf }}','fixture')).join('');
      res.setHeader('Content-Type','text/html; charset=utf-8');
      return res.end(html+component+'<script>addEventListener("pageshow",e=>document.body.dataset.restored=String(e.persisted))</script>');
    }
    if(req.url==='/billing' && req.method==='POST'){
      let body='';for await(const chunk of req)body+=chunk;
      const p=new URLSearchParams(body),id=p.get('requestId'),plan=p.get('packageId');posts++;
      if(orders.has(id)&&orders.get(id)!==plan){res.writeHead(409);return res.end('conflict');}
      orders.set(id,plan);
      res.writeHead(303,{location:'/receipt/'+plan});return res.end();
    }
    res.end('synthetic receipt');
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const origin='http://127.0.0.1:'+server.address().port;
  const browser=spawn(process.env.TEST_CHROMIUM,['--headless','--disable-dev-shm-usage','--disable-gpu','--disable-background-networking',
    '--disable-component-update','--no-first-run','--no-proxy-server','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1','--remote-debugging-port=0','--user-data-dir='+profile,
    ...(process.env.TEST_CHROMIUM_NO_SANDBOX==='1'?['--no-sandbox']:[]),'about:blank'],{stdio:'ignore',env:{...process.env,XDG_CONFIG_HOME:profile,XDG_CACHE_HOME:profile}});
  let ws;
  t.after(async()=>{
    ws?.close();browser.kill('SIGTERM');
    if(browser.exitCode===null && browser.signalCode===null)await once(browser,'exit');
    server.closeAllConnections();await new Promise(r=>server.close(r));
    await fs.rm(profile,{recursive:true,force:true,maxRetries:3,retryDelay:100});
  });
  async function until(fn){const end=Date.now()+8000;while(Date.now()<end){const x=await fn();if(x)return x;await sleep(40);}throw Error('browser condition timed out');}
  const port=await until(async()=>{try{return (await fs.readFile(join(profile,'DevToolsActivePort'),'utf8')).split('\n')[0];}catch{return false;}});
  const [tab]=await (await fetch('http://127.0.0.1:'+port+'/json/list')).json();
  ws=new WebSocket(tab.webSocketDebuggerUrl);await new Promise(r=>ws.addEventListener('open',r,{once:true}));
  const requests=new Map();let sequence=0;
  ws.onmessage=e=>{const m=JSON.parse(e.data);if(m.id){const p=requests.get(m.id);requests.delete(m.id);m.error?p.reject(Error(m.error.message)):p.resolve(m.result);}};
  function call(method,params={}){return new Promise((resolve,reject)=>{const id=++sequence;requests.set(id,{resolve,reject});ws.send(JSON.stringify({id,method,params}));});}
  async function evaluate(expression){const r=await call('Runtime.evaluate',{expression,returnByValue:true});if(r.exceptionDetails)throw Error('browser script error');return r.result.value;}
  const back=async()=>{await evaluate('history.back()');await until(()=>evaluate('location.pathname==="/billing" && document.body?.dataset.restored==="true"'));};
  const buy=async(i,plan,resume=false,twice=false)=>{
    await evaluate(`(()=>{const f=document.querySelectorAll("form")[${i}],b=f.querySelector("${resume?'[data-aw-resume]':'button'}");b.click();${twice?'b.click();':''}})()`);
    await until(()=>evaluate('location.pathname==='+JSON.stringify('/receipt/'+plan)));
  };
  await call('Page.navigate',{url:origin+'/billing'});
  await until(()=>evaluate('document.querySelectorAll("form").length===3'));
  await buy(0,'trial',false,true);assert.equal(posts,1);
  await back();await buy(1,'standard');assert.equal(orders.size,2);
  await back();await buy(0,'trial',true);assert.equal(orders.size,2);
  await back();await buy(0,'trial');assert.equal(orders.size,3);
  assert.equal(gets,1);assert.equal(posts,4);
  console.log('Chromium: one billing GET, three persisted returns, four submitted POSTs, three distinct orders; double click and resume deduplicated.');
});
