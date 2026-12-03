const {_electron}=require('playwright-core');const fs=require('fs'),os=require('os'),path=require('path');const {spawnSync}=require('child_process');
(async()=>{
 const root=process.cwd();const work=fs.mkdtempSync(path.join(os.tmpdir(),'cs-ck-'));
 const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
 const app=await _electron.launch({executablePath:path.join(root,'release/win-unpacked/ClipScribe.exe'),args:['--user-data-dir='+path.join(work,'p')],env,timeout:60000});
 const cookies=await app.evaluate(async({BrowserWindow,session})=>{
  const win=new BrowserWindow({show:false,webPreferences:{partition:'persist:douyin'}});
  win.webContents.setUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36');
  await win.loadURL('https://www.douyin.com/').catch(()=>{});
  await new Promise(r=>setTimeout(r,6000));
  return await session.fromPartition('persist:douyin').cookies.get({});
 });
 await app.close();
 console.log('cookies',cookies.length,cookies.map(c=>c.name+'@'+c.domain).join(' ').slice(0,400));
 const lines=['# Netscape HTTP Cookie File'];
 for(const c of cookies){const d=c.domain;lines.push([d,d.startsWith('.')?'TRUE':'FALSE',c.path||'/',c.secure?'TRUE':'FALSE',Math.floor(c.expirationDate||0),c.name,c.value].join('\t'));}
 const cf=path.join(work,'cookies.txt');fs.writeFileSync(cf,lines.join('\n')+'\n');
 for(const url of process.argv.slice(2)){
  const r=spawnSync(path.join(root,'release/win-unpacked/resources/yt-dlp/yt-dlp.exe'),['--ignore-config','--no-playlist','--cookies',cf,'--socket-timeout','20','-F',url],{encoding:'utf8',timeout:120000,env:{...process.env,PYTHONIOENCODING:'utf-8'}});
  console.log(url,'rc',r.status,(r.stdout||'').slice(-600),(r.stderr||'').slice(-500));
 }
 fs.rmSync(work,{recursive:true,force:true});
})().catch(e=>{console.error(e);process.exit(1)});
