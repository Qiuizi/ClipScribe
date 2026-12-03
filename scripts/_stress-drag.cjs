// 临时：反复导入 + 拖入点手柄，抓偶发 in=0 的现场
const fs=require('fs'),os=require('os'),path=require('path');const {execFileSync}=require('child_process');const {_electron}=require('playwright-core');
(async()=>{
 const root=path.resolve(__dirname,'..');const N=Number(process.argv[2]||20);
 const ffmpeg=path.join(root,'release/win-unpacked/resources/app.asar.unpacked/resources/ffmpeg/ffmpeg.exe');
 const work=fs.mkdtempSync(path.join(os.tmpdir(),'cs-stress-'));const fails=[];
 const src=path.join(work,'clipscribe-demo.mp4');
 execFileSync(ffmpeg,['-loglevel','error','-f','lavfi','-i','testsrc2=s=1280x720:r=30:d=30','-f','lavfi','-i','sine=f=440:r=48000:d=30','-shortest','-c:v','libx264','-pix_fmt','yuv420p','-preset','veryfast','-c:a','aac',src]);
 const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
 for(let i=0;i<N;i++){
  const app=await _electron.launch({executablePath:path.join(root,'release/win-unpacked/ClipScribe.exe'),args:['--user-data-dir='+path.join(work,'p'+i)],env,timeout:60000});
  try{
   const page=await app.firstWindow();page.setDefaultTimeout(60000);
   await app.evaluate(({BrowserWindow})=>{const w=BrowserWindow.getAllWindows()[0];w.setSize(1440,900);w.center();});
   await page.getByText('把视频或音频拖进来',{exact:true}).waitFor();
   await page.evaluate(()=>{window.__ev=[];for(const t of ['pointerdown','pointerup','pointercancel','lostpointercapture','gotpointercapture','dragstart'])document.addEventListener(t,e=>window.__ev.push(t+':'+(e.target.dataset?.testid||e.target.tagName)+'@'+Math.round(e.clientX||0)+','+Math.round(e.clientY||0)+' t='+Math.round(performance.now())),true);});
   await app.evaluate(({dialog},f)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[f]});},src);
   await page.getByRole('button',{name:'打开',exact:true}).first().click();
   await page.getByText('clipscribe-demo.mp4',{exact:true}).first().waitFor();
   await page.waitForFunction(()=>(document.querySelector('video')?.readyState??0)>=1);
   await page.waitForFunction(()=>/选中 [\d.]+ 秒/.test(document.querySelector('[data-testid="timeline-selection-summary"]')?.textContent??''));
   const track=await page.getByTestId('timeline-track').boundingBox();
   const b=await page.getByTestId('trim-start-handle').boundingBox();
   const x=b.x+b.width/2,y=b.y+b.height/2;
   const hit=await page.evaluate(([x,y])=>{const e=document.elementFromPoint(x,y);return (e?.dataset?.testid||e?.className||e?.tagName)+''},[x,y]);
   await page.mouse.move(x,y);await page.mouse.down();await page.mouse.move(track.x+track.width*0.2,y,{steps:12});await page.mouse.up();await page.waitForTimeout(150);
   const inT=Number(await page.getByTestId('trim-start-handle').getAttribute('aria-valuenow'));
   const track2=await page.getByTestId('timeline-track').boundingBox();const b2=await page.getByTestId('trim-start-handle').boundingBox();
   const ev=await page.evaluate(()=>window.__ev);
   const rec={i,inT,hit,track,track2,b,b2,ev:ev.slice(-8)};
   if(!(inT>4.5&&inT<7.5)){fails.push(rec);console.log('FAIL',JSON.stringify(rec));} else console.log('ok',i,inT,hit);
  }finally{await app.close().catch(()=>{});}
 }
 console.log('fails',fails.length,'/',N);fs.rmSync(work,{recursive:true,force:true,maxRetries:5});
})();
