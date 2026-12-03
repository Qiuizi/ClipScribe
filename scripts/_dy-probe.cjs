const {_electron}=require('playwright-core');const fs=require('fs'),os=require('os'),path=require('path');
(async()=>{
 const root=process.cwd();const work=fs.mkdtempSync(path.join(os.tmpdir(),'cs-dyp-'));
 const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
 const app=await _electron.launch({executablePath:path.join(root,'release/win-unpacked/ClipScribe.exe'),args:['--user-data-dir='+path.join(work,'p')],env,timeout:60000});
 const id=process.argv[2];
 const res=await app.evaluate(async({app:a},id)=>{
  const bs=process.mainModule.require(a.getAppPath()+'/dist/main/core/browser-session.js');
  const es=process.mainModule.require(a.getAppPath()+'/dist/main/core/electron-session.js');
  const s=new es.ElectronBrowserSession();
  const t00=Date.now();await s.ensure();const tEnsure=Date.now()-t00;const t0=Date.now();
  const d=await s.evaluateInDouyin(bs.DETAIL_FN,{id,base:bs.DOUYIN_BASE_PARAMS});
  return {tEnsure,ms:Date.now()-t0,ok:d&&d.ok,err:d&&d.error,dur:d&&d.duration,cands:(d&&d.candidates||[]).map(c=>({q:c.quality,br:c.bitrate,w:c.width,h:c.height,codec:c.codec,url:c.url}))};
 },id);
 await app.close();fs.rmSync(work,{recursive:true,force:true});
 fs.writeFileSync(path.join(os.tmpdir(),'dyp-'+id+'.json'),JSON.stringify(res,null,1));
 console.log(JSON.stringify({...res,cands:res.cands.map(c=>({...c,url:c.url.slice(0,90)}))},null,1));
})().catch(e=>{console.error(e);process.exit(1)});


