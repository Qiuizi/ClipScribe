const {_electron}=require('playwright-core');const fs=require('fs'),os=require('os'),path=require('path');
(async()=>{
 const root=process.cwd();const work=fs.mkdtempSync(path.join(os.tmpdir(),'cs-dyp-'));
 const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
 const app=await _electron.launch({executablePath:path.join(root,'release/win-unpacked/ClipScribe.exe'),args:['--user-data-dir='+path.join(work,'p')],env,timeout:60000});
 const res=await app.evaluate(async({app:a,session},id)=>{
  const bs=process.mainModule.require(a.getAppPath()+'/dist/main/core/browser-session.js');
  const es=process.mainModule.require(a.getAppPath()+'/dist/main/core/electron-session.js');
  const s=new es.ElectronBrowserSession();
  const T=Date.now();const t=()=>Date.now()-T;
  const ses=session.fromPartition('persist:douyin');
  const starts=new Map();const slow=[];const pending=new Set();
  ses.webRequest.onBeforeRequest({urls:['*://*/*']},(d,cb)=>{const block=/douyin_web\/async\/|recharge_web_vmok|\.(png|jpe?g|webp|gif|svg|woff2?|ttf|mp4|image)(\?|$)|\/aweme\/v1\/play\/|tos-cn-.*~tplv|\.awebp/i.test(d.url)||d.resourceType==='image'||d.resourceType==='media'||d.resourceType==='font';if(block){cb({cancel:true});return;}starts.set(d.id,{t:t(),u:d.url});pending.add(d.id);cb({});});
  const fin=(d,r)=>{const s0=starts.get(d.id);pending.delete(d.id);if(s0&&t()-s0.t>8000)slow.push((t()-s0.t)+'ms '+r+' '+s0.u.slice(0,110));};
  ses.webRequest.onCompleted({urls:['*://*/*']},d=>fin(d,'ok'+d.statusCode));
  ses.webRequest.onErrorOccurred({urls:['*://*/*']},d=>fin(d,d.error));
  await s.ensure();const te=t();
  console.log('ensure',te);const p=s.evaluateInDouyin(bs.HOT_LIST_FN,{base:bs.DOUYIN_BASE_PARAMS});
  let done=false;p.then(()=>done=true);
  const snaps=[];
  for(let i=0;i<60&&!done;i++){await new Promise(r=>setTimeout(r,5000)); if(i%4==3)snaps.push(t()+' pending: '+[...pending].map(id=>starts.get(id).u.slice(0,90)).join(' | '));}
  await p.catch(()=>{});
  return {te,total:t(),slow:slow.slice(0,8),snaps:snaps.slice(-1)};
 },0);
 await app.close();fs.rmSync(work,{recursive:true,force:true});
 console.log(JSON.stringify(res,null,1));
})().catch(e=>{console.error(e);process.exit(1)});

