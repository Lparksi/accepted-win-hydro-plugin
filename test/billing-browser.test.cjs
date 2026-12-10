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
const {render}=require('../tools/visual/fixture.cjs');

test('Chromium preserves retry intent and opens a different plan after bfcache return',
  {skip:!process.env.TEST_CHROMIUM,timeout:45000},async t=>{
  const profile=await fs.mkdtemp(join(tmpdir(),'accepted-billing-'));
  const orders=new Map();let posts=0,gets=0;
  const server=createServer(async(req,res)=>{
    if(req.url==='/billing' && req.method==='GET'){
      gets++;
      const html=render('billing','catalog');
      res.setHeader('Content-Type','text/html; charset=utf-8');
      return res.end(html+'<script>addEventListener("pageshow",e=>document.body.dataset.restored=String(e.persisted))</script>');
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
  const formSelector = 'form[data-aw-checkout]';
  const dialogSelector = 'dialog[role=dialog][aria-modal=true]';
  const buttons = (index, resume) =>
    `document.querySelectorAll('${formSelector}')[${index}].querySelector('${resume ? '[data-aw-resume]' : 'button'}')`;
  const keys = () => evaluate(`Array.from(document.querySelectorAll('${formSelector}'), f => f.elements.requestId.value)`);
  const press = async (key, code) => {
    for (const type of ['keyDown','keyUp']) {
      await call('Input.dispatchKeyEvent',{type,key,code:key,windowsVirtualKeyCode:code,nativeVirtualKeyCode:code,
        text:key==='Enter' && type==='keyDown'?'\r':''});
    }
  };
  const open = async (index, resume=false, twice=false) => {
    const button = buttons(index,resume);
    await evaluate(button+'.click()'+(twice?';'+button+'.click()':''));
    await until(()=>evaluate(`document.querySelector('${dialogSelector}').open`));
    assert.equal(await evaluate('document.activeElement.value'),'cancel');
  };
  const buy = async (index,plan,resume=false,twice=false) => {
    await open(index,resume,twice);
    const confirm = `document.querySelector('${dialogSelector} button[value=continue]')`;
    await evaluate(confirm+'.click()'+(twice?';'+confirm+'.click()':''));
    await until(()=>evaluate('location.pathname==='+JSON.stringify('/receipt/'+plan)));
  };
  await call('Page.navigate',{url:origin+'/billing'});
  await until(()=>evaluate(`document.querySelectorAll('${formSelector}').length===3`));
  const initialKeys = await keys();
  await until(()=>evaluate(buttons(2,false)+'.disabled===false'));
  await evaluate(buttons(2,false)+'.focus()');
  assert.equal(await evaluate('document.activeElement==='+buttons(2,false)),true);
  await press('Enter',13);
  await until(()=>evaluate(`document.querySelector('${dialogSelector}').open`));
  assert.equal(await evaluate('document.activeElement.value'),'cancel');
  await press('Escape',27);
  await until(()=>evaluate('document.activeElement==='+buttons(2,false)));
  assert.deepEqual(await keys(),initialKeys);
  assert.equal(posts,0);

  await buy(0,'starter',false,true);assert.equal(posts,1);
  assert.equal(orders.get(initialKeys[0]),'starter');
  await back();
  const freshKeys = await keys();
  assert.notEqual(freshKeys[0],initialKeys[0]);
  assert.deepEqual(freshKeys.slice(1),initialKeys.slice(1));
  await open(0,true);
  await evaluate(`document.querySelector('${dialogSelector} button[value=cancel]').click()`);
  await until(()=>evaluate('document.activeElement==='+buttons(0,true)));
  assert.deepEqual(await keys(),freshKeys);
  assert.equal(posts,1);
  await buy(1,'classroom');assert.equal(orders.size,2);
  assert.equal(orders.get(initialKeys[1]),'classroom');
  await back();await buy(0,'starter',true);assert.equal(orders.size,2);
  await back();await buy(0,'starter');assert.equal(orders.size,3);
  assert.equal(gets,1);assert.equal(posts,4);
  console.log('Chromium: 1 billing GET, 3 persisted returns, 4 confirmed local POSTs and 3 distinct orders.');
});

test('checkout confirmation renders its title, receipt policy and controls in both locales', () => {
  for (const [language,title,body,continueText,cancel] of [
    ['zh','付款前请确认',/美国有限责任公司[\s\S]*由 Stripe 生成的付款收据[\s\S]*不开具任何国家或地区的发票[\s\S]*使用 Stripe 收据入账/,'我知道了，继续付款','取消'],
    ['en','Before you pay',/U\.S\. limited liability company[\s\S]*only the payment receipt generated by Stripe[\s\S]*do not issue invoices for any country or region[\s\S]*accounting records/,'I understand, continue to payment','Cancel'],
  ]) {
    const html=render('billing','catalog',undefined,language);
    const dialog=html.match(/<dialog\b[\s\S]*?<\/dialog>/)[0];
    for(const text of [title,'Veloryn Labs LLC',continueText,cancel]) assert.ok(dialog.includes(text),text);
    assert.match(dialog,body);
    assert.doesNotMatch(dialog,/acceptedwin_payment_/);
  }
});

test('Chromium posts the reopened checkout on keyboard confirmation, independently of the close event',
  {skip:!process.env.TEST_CHROMIUM}, async t => {
    const { chromium } = require('playwright-core');
    const browser = await chromium.launch({
      executablePath: process.env.TEST_CHROMIUM,
      chromiumSandbox: process.env.TEST_CHROMIUM_NO_SANDBOX !== '1',
      args: ['--disable-dev-shm-usage'],
    });
    t.after(() => browser.close());
    const page = await browser.newPage();
    const posts = [];
    const billing = 'http://127.0.0.1/billing';
    await page.route('**/*', async route => {
      const req = route.request();
      if (req.url() !== billing) return route.abort();
      if (req.method() === 'POST') {
        posts.push(new URLSearchParams(req.postData()));
        return route.fulfill({status:204});
      }
      return route.fulfill({contentType:'text/html; charset=utf-8', body:render('billing','catalog')});
    });

    for (const dismissKey of ['Enter', 'Escape']) {
      await page.goto(billing);
      const form = page.locator('form[data-aw-checkout]').nth(1);
      const trigger = form.locator('button').first();
      const key = await form.locator('[name=requestId]').inputValue();
      const plan = await form.locator('[name=packageId]').inputValue();
      const before = posts.length;
      await trigger.focus();
      await page.keyboard.press('Enter');
      const dialog = page.getByRole('dialog', {name:'付款前请确认'});
      await dialog.waitFor();
      assert.equal(await page.locator(':focus').innerText(),'取消');
      await page.keyboard.press(dismissKey);
      await dialog.waitFor({state:'hidden'});
      assert.equal(await trigger.evaluate(el => el === document.activeElement),true);
      assert.equal(await form.locator('[name=requestId]').inputValue(),key);
      assert.equal(posts.length,before);

      await page.keyboard.press('Enter');
      await dialog.waitFor();
      await page.keyboard.press('Tab');
      assert.equal(await page.locator(':focus').innerText(),'我知道了，继续付款');
      await page.evaluate(() => {
        window.checkoutEvents = [];
        document.addEventListener('close', () => window.checkoutEvents.push('close'), {capture:true, once:true});
        document.addEventListener('submit', event => {
          if (event.target.matches('[data-aw-checkout]') && !event.defaultPrevented) window.checkoutEvents.push('post');
        });
      });
      const response = page.waitForResponse(r => r.request().method() === 'POST' && r.url() === billing);
      await page.keyboard.press('Enter');
      assert.equal((await response).status(),204);
      await page.waitForFunction(() => window.checkoutEvents.includes('close'));
      assert.deepEqual(await page.evaluate(() => window.checkoutEvents),['post','close']);
      assert.equal(posts.length,before+1);
      assert.equal(posts[before].get('requestId'),key);
      assert.equal(posts[before].get('packageId'),plan);
    }
  });
