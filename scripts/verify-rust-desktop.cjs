const { chromium } = require('playwright-core');
const { spawn, execFile } = require('node:child_process');
const net = require('node:net');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { promisify } = require('node:util');
const run = promisify(execFile);
const root = path.resolve(__dirname, '..');
const fixture = path.join(root,'tests','fixtures','English sample.wav');
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'clipscribe-rust-e2e-'));
const exe = process.env.CLIPSCRIBE_TEST_EXE || path.join(root,'release','rust-preview','ClipScribe-Rust.exe');
const env = { ...process.env, CLIPSCRIBE_RUST_PROFILE: path.join(work,'profile'), WEBVIEW2_USER_DATA_FOLDER: path.join(work,'webview') };
delete env.WEBVIEW2_PIPE_FOR_SCRIPT_DEBUGGER;
const sleep = (ms)=>new Promise(r=>setTimeout(r,ms));
async function port() {
  const s=net.createServer(); await new Promise((r,j)=>s.once('error',j).listen(0,'127.0.0.1',r));
  const p=s.address().port; await new Promise(r=>s.close(r)); return p;
}
async function main() {
  assert.ok(fs.existsSync(fixture)); assert.ok(fs.existsSync(exe)); assert.ok(env.CLIPSCRIBE_MODELS_DIR);
  const p=await port();
  // Process-scoped, loopback-only inspector in a disposable profile, never passed by the user launcher.
  env.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS='--remote-debugging-port='+p+' --remote-debugging-address=127.0.0.1 --mute-audio';
  const child=spawn(exe,[],{env,windowsHide:false,stdio:'ignore'});
  let browser;
  try {
    let endpoint;
    for(let i=0;i<100;i++){
      if(child.exitCode!==null)throw Error('Tauri exited: '+child.exitCode);
      try{const rsp=await fetch('http://127.0.0.1:'+p+'/json/version',{signal:AbortSignal.timeout(400)});
          if(rsp.ok){endpoint=await rsp.json();break;}
      }catch{}
      await sleep(250);
    }
    assert.ok(endpoint,'WebView2 debugging endpoint missing');
    browser=await chromium.connectOverCDP('http://127.0.0.1:'+p);
    const ctx=browser.contexts()[0];
    const page=ctx.pages()[0]||await ctx.waitForEvent('page');
    page.setDefaultTimeout(30000);
    page.on('console', message=>{if (message.type()==='error') console.log('web-error',message.text());});
    page.on('requestfailed', request=>console.log('failed',request.url(),request.failure()));
    const toolbar=page.getByRole('tab',{name:'导出',exact:true});
    await toolbar.waitFor();
    const state=await page.evaluate(()=>({rust:!!window.__TAURI__,api:!!window.api,scale:devicePixelRatio}));
    assert.ok(state.rust&&state.api, JSON.stringify(state));
    for (const label of ['粘贴链接', 'AI 助手', '字幕样式']) assert.equal(await page.getByText(label,{exact:true}).filter({visible:true}).count(),0,label);
    assert.equal(await page.getByRole('button',{name:'选择本地转写模型'}).count(),1);
    const ungranted=path.join(work,'ungranted.wav'); fs.copyFileSync(fixture,ungranted);
    const denied=await page.evaluate(p=>window.api.media.probe(p), ungranted);
    assert.equal(denied.ok, false, 'ungranted local media must not be accepted');
    const asr=await page.evaluate(()=>window.api.asr.status());
    assert.ok(asr.cliReady&&asr.modelReady, JSON.stringify(asr));

    async function picker(button,file) {
      await button.click();
      try { await run('powershell.exe',['-NoProfile','-ExecutionPolicy','Bypass','-File',path.join(root,'scripts','rust-preview-picker.ps1'),'-AppPid',String(child.pid),'-PathToEnter',file],{windowsHide:true,timeout:25000}); } catch(e) { console.log((await page.locator('body').innerText()).slice(0,900)); throw e; }
    }
    await toolbar.click();
    const exportPane=page.getByRole('region',{name:'导出'});
    const button=(name)=>exportPane.getByRole('button',{name,exact:true});
    await exportPane.getByRole('radio',{name:'TXT 纯文本',exact:true}).click();
    await picker(button('打开音视频'),fixture);
    await page.getByText('English sample.wav',{exact:true}).first().waitFor();
    try { await page.waitForFunction(()=>[...document.querySelectorAll('video, audio')].some(el=>el.readyState>=1), null, {timeout:8000}); } catch(e) { const diagnostic=await page.evaluate(async()=>{const nodes=[...document.querySelectorAll('video, audio')];const url=nodes[0]?.currentSrc||nodes[0]?.src;let response;try{const resp=await fetch(url);response={status:resp.status,mime:resp.headers.get('content-type'),len:resp.headers.get('content-length')};await resp.body?.cancel();}catch(err){response=String(err);}return {nodes:nodes.map(el=>({src:el.currentSrc,attribute:el.getAttribute('src'),pageUrl:location.href,error:el.error?.code,msg:el.error?.message,ready:el.readyState,network:el.networkState})),response,text:document.body.innerText.slice(0,1200)};});console.log(JSON.stringify(diagnostic));throw e;}
    const a=await page.evaluate(()=>{const node=[...document.querySelectorAll('video, audio')].find(el=>el.readyState>=1);return {duration:node.duration,url:node.currentSrc};});
    assert.ok(a.duration>2&&a.url.includes('asset'),JSON.stringify(a));

    await button('语音转文字').click();
    await exportPane.getByRole('progressbar',{name:'转写进度'}).waitFor();
    await button('取消转写').click();
    await button('语音转文字').waitFor();
    await page.getByText('转写已取消',{exact:true}).first().waitFor();
    await exportPane.getByRole('radio',{name:'SRT 字幕',exact:true}).click();
    await button('语音转文字').click();
    await exportPane.getByRole('progressbar',{name:'转写进度'}).waitFor();
    await button('导出文稿…').waitFor({timeout:90000});
    assert.ok(await button('导出文稿…').isEnabled());
    const dest=path.join(work,'rust-preview.srt');
    await picker(button('导出文稿…'),dest);
    await page.getByText('已导出至 '+dest,{exact:true}).waitFor();
    const srt=fs.readFileSync(dest,'utf8');
    assert.match(srt,/ --> /);
    assert.match(srt,/[a-z]{3,}/i);
    await toolbar.click();
    await exportPane.getByRole('radio',{name:'WAV',exact:true}).click();
    const waveOut=path.join(work,'rust-preview.wav');
    await picker(button('导出 WAV…'),waveOut);
    for(let attempt=0;attempt<80 && !fs.existsSync(waveOut);attempt++)await sleep(250);
    const wav=fs.readFileSync(waveOut);
    assert.equal(wav.subarray(0,4).toString('ascii'),'RIFF');
    assert.equal(wav.subarray(8,12).toString('ascii'),'WAVE');
    const saved = path.join(work,'rust-preview.clipscribe');
    const projectJson=JSON.stringify({app:'ClipScribe',version:1,source:{path:fixture}});
    const ipc = page.evaluate(text=>window.api.project.save(null,text),projectJson);
    await run('powershell.exe',['-NoProfile','-ExecutionPolicy','Bypass','-File',path.join(root,'scripts','rust-preview-picker.ps1'),'-AppPid',String(child.pid),'-PathToEnter',saved],{windowsHide:true,timeout:25000});
    const sr=await ipc; assert.equal(sr.ok,true,JSON.stringify(sr));
    const project=await page.evaluate(p=>window.api.project.open(p),saved);
    assert.equal(project.ok,true,JSON.stringify(project));assert.equal(JSON.parse(project.data.text).source.path,fixture);
    console.log(JSON.stringify({window:state,player:a.duration,tests:['available-only UI','ungranted file denial','native open','WebView2 playback','real whisper','progress','cancel/retry','native SRT save','native WAV render','project save/reopen'],subtitleBytes:Buffer.byteLength(srt),waveBytes:wav.length,output:dest}));
  } finally {
    if (browser) {
      try { await Promise.all(browser.contexts().flatMap(ctx=>ctx.pages().map(page=>page.evaluate(()=>window.api.window.close()).catch(()=>null)))); } catch {}
      await browser.close().catch(()=>undefined);
    }
    if(child.exitCode===null){child.kill();}
  }
}
main().catch(e=>{console.error(e);process.exitCode=1;});
