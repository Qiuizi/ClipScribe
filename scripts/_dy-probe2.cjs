const {_electron}=require('playwright-core');const fs=require('fs'),os=require('os'),path=require('path');
(async()=>{
 const root=process.cwd();const work=fs.mkdtempSync(path.join(os.tmpdir(),'cs-dyp-'));
 const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
 const app=await _electron.launch({executablePath:path.join(root,'release/win-unpacked/ClipScribe.exe'),args:['--user-data-dir='+path.join(work,'p')],env,timeout:60000});
 const id=process.argv[2];
 const res=await app.evaluate(async({app:a,session},id)=>{
  const bs=process.mainModule.require(a.getAppPath()+'/dist/main/core/browser-session.js');
  const es=process.mainModule.require(a.getAppPath()+'/dist/main/core/electron-session.js');
  const s=new es.ElectronBrowserSession();
  const log=[];const T=Date.now();const t=()=>Date.now()-T;
  const ses=session.fromPartition('persist:douyin');
  const reqs=new Map();
  ses.webRequest.onBeforeRequest({urls:['*://*/*']},(d,cb)=>{if(/aweme\/v1\/web\/aweme\/detail/.test(d.url))log.push(t()+' REQ '+d.url.slice(0,80));cb({});});
  ses.webRequest.onCompleted({urls:['*://*/*']},(d)=>{if(/aweme\/v1\/web\/aweme\/detail/.test(d.url))log.push(t()+' DONE '+d.statusCode+' '+d.url.slice(0,60));});
  ses.webRequest.onErrorOccurred({urls:['*://*/*']},(d)=>{if(/aweme\/v1\/web\/aweme\/detail/.test(d.url)) log.push(t()+' ERR '+d.error);});
  await s.ensure(); log.push(t()+' ensured');
  const a1=await s.evaluateInDouyin(bs.HOT_LIST_FN,{base:bs.DOUYIN_BASE_PARAMS}); log.push(t()+' hotlist ok='+a1.ok);
  const d1=await s.evaluateInDouyin(bs.DETAIL_FN,{id,base:bs.DOUYIN_BASE_PARAMS}); log.push(t()+' detail1 ok='+d1.ok+' '+(d1.error||''));
  const d2=await s.evaluateInDouyin(bs.DETAIL_FN,{id,base:bs.DOUYIN_BASE_PARAMS}); log.push(t()+' detail2 ok='+d2.ok);
  return log;
 },id);
 await app.close();fs.rmSync(work,{recursive:true,force:true});
 console.log(res.join('\n'));
})().catch(e=>{console.error(e);process.exit(1)});
