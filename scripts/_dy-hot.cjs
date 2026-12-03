const {_electron}=require('playwright-core');const fs=require('fs'),os=require('os'),path=require('path');
(async()=>{
 const root=process.cwd();const work=fs.mkdtempSync(path.join(os.tmpdir(),'cs-hot-'));
 const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
 const app=await _electron.launch({executablePath:path.join(root,'release/win-unpacked/ClipScribe.exe'),args:['--user-data-dir='+path.join(work,'p')],env,timeout:60000});
 const res=await app.evaluate(async({app:a})=>{
  const bs=process.mainModule.require(a.getAppPath()+'/dist/main/core/browser-session.js');
  const es=process.mainModule.require(a.getAppPath()+'/dist/main/core/electron-session.js');
  const s=new es.ElectronBrowserSession();
  const w=await s.evaluateInDouyin(bs.HOT_LIST_FN,{base:bs.DOUYIN_BASE_PARAMS});
  const out={words:w.words&&w.words.slice(0,5),items:[]};
  for(const word of (w.words||[]).slice(0,4)){
   const r=await s.evaluateInDouyin(bs.HOTWORD_FN,{base:bs.DOUYIN_BASE_PARAMS,word});
   for(const it of (r.items||[])) out.items.push({word,id:it.awemeId,dur:it.duration,desc:it.desc.slice(0,30),author:it.author});
  }
  return out;
 });
 await app.close();fs.rmSync(work,{recursive:true,force:true});
 fs.writeFileSync(path.join(os.tmpdir(),'cs-hot.json'),JSON.stringify(res,null,1));
 console.log(JSON.stringify(res,null,1));
})().catch(e=>{console.error(e);process.exit(1)});
