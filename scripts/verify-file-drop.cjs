const assert=require('node:assert/strict'); const fs=require('fs'),os=require('os'),path=require('path'); const {execFileSync}=require('child_process'); const {_electron}=require('playwright-core');
(async()=>{
 const root=path.resolve(__dirname,'..'); const ffmpeg=path.join(root,'release/win-unpacked/resources/app.asar.unpacked/resources/ffmpeg/ffmpeg.exe');
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'cs-drag-')); const file=path.join(dir,'drag-test.mp4');
 execFileSync(ffmpeg,['-loglevel','error','-f','lavfi','-i','testsrc2=s=1280x720:r=30:d=12','-f','lavfi','-i','sine=f=440:r=48000:d=12','-shortest','-c:v','libx264','-pix_fmt','yuv420p','-preset','veryfast','-c:a','aac',file]);
 const env={...process.env}; delete env.ELECTRON_RUN_AS_NODE;
 const app=await _electron.launch({executablePath:path.join(root,'release/win-unpacked/ClipScribe.exe'),args:['--user-data-dir='+path.join(dir,'profile')],env,timeout:60000});
 try{
  const page=await app.firstWindow(); page.setDefaultTimeout(30000);
  await page.getByText('把视频或音频拖进来',{exact:true}).waitFor();
  await app.evaluate(async ({BrowserWindow},f)=>{const wc=BrowserWindow.getAllWindows()[0].webContents; wc.debugger.attach('1.3'); const data={items:[],files:[f],dragOperationsMask:1};
    for(const type of ['dragEnter','dragOver','drop']) await wc.debugger.sendCommand('Input.dispatchDragEvent',{type,x:400,y:300,data});},file);
  await page.getByText('drag-test.mp4',{exact:true}).first().waitFor();
  await page.waitForFunction(()=>/选中 [\d.]+ 秒/.test(document.querySelector('[data-testid="timeline-selection-summary"]')?.textContent??''));
  console.log(JSON.stringify({chromiumFileDropOk:true,summary:(await page.getByTestId('timeline-selection-summary').textContent()).trim()}));
 } finally { await app.close().catch(()=>{}); fs.rmSync(dir,{recursive:true,force:true,maxRetries:5}); }
})().catch(e=>{console.error('FAIL',e.message);process.exit(1)});
