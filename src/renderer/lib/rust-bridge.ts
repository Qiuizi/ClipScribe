import type { ApiResult, DyVideoApi, TaskState } from '@shared/ipc';

type Native = {
  core: { invoke<T>(command: string, args?: Record<string, unknown>): Promise<T>; convertFileSrc(path: string): string };
  event: { listen<T>(event: string, cb: (event: { payload: T })=>void):Promise<()=>void> };
};
const native = (window as Window & { __TAURI__?: Native }).__TAURI__;
export const rustDesktop = Boolean(native);
const failure = '这项功能还没有迁移到 Rust 预览。';
const msg = (e: unknown) => e instanceof Error ? e.message : String(e);
const fail = async () => ({ok:false as const,error:failure});
export const chooseRustModel = () => native?.core.invoke<string|null>('pick_model') ?? Promise.resolve(null);
export function listenRustDrop(handler: (path: string) => void) {
  if (!native) return () => {};
  return subscribe('clipscribe-drop', handler);
}
function subscribe<T>(event:string, handler:(value:T)=>void) {
  let removed=false;
  let unlisten: (()=>void)|undefined;
  void native?.event.listen<T>(event, e=>{if(!removed)handler(e.payload);}).then(stop=>{
    if(removed)stop();else unlisten=stop;
  }).catch(console.error);
  return ()=>{removed=true;unlisten?.();};
}
if (native) {
  const call = <T>(command:string, args?:Record<string,unknown>)=>native.core.invoke<T>(command,args);
  const result = async <T>(command:string,args?:Record<string,unknown>):Promise<ApiResult<T>>=>{
    try{return {ok:true,data:await call<T>(command,args)};}
    catch(e){return {ok:false,error:msg(e)};}
  };
  const api:DyVideoApi={
    settings:{
      get:()=>call('settings_get'),set:(patch)=>call('settings_set',{patch}),
      pickOutputDir:()=>call('pick_output_dir'),detectFfmpeg:()=>call('ffmpeg_status'),
    },
    douyin:{resolve:fail,hotVideos:fail,hotWords:fail},
    link:{import:fail,cancel:async()=>{},pickCookiesFile:async()=>null},
    media:{
      pickLocal:()=>call('pick_media'),droppedPath:()=>'',chooseVideoOutput:async()=>null,
      download:fail,render:fail,
      probe:(path)=>result('probe_media',{path}),
      getWaveform:(path,buckets)=>call<Awaited<ReturnType<NonNullable<DyVideoApi['media']['getWaveform']>>>>('waveform',{path,buckets}).catch(()=>null),
      toPlayableUrl:async(path)=>native.core.convertFileSrc(await call('media_path',{path})),
      openSubtitleFile:()=>call('pick_subtitle'),parseSubtitle:(path)=>result('read_subtitle',{path}),
      exportText:(format,name,content)=>result('export_text',{format,name,content}),
      exportMedia:(path,category,preset,options)=>result('media_export',{path,category,preset,options}),
    },
    project:{
      save:(path,text)=>result('project_save',{path,text}),
      open:(path)=>result('project_open',{path:path??null}),
      recent:()=>call('project_recent'),
      autosave:async(text)=>{try{await call('autosave',{text});}catch(e){console.error('Rust autosave:',e);}},
      readAutosave:()=>call('read_autosave').catch(()=>null) as ReturnType<DyVideoApi['project']['readAutosave']>,
    },
    tasks:{list:()=>call('tasks'),onUpdate:(handler)=>subscribe<TaskState>('clipscribe-task',handler)},
    ai:{suggestCuts:fail,test:fail,chat:fail,generate:fail},
    app:{checkUpdate:async()=>null,openRelease:async()=>false},
    asr:{
      status:()=>call('asr_status'),cancel:()=>call('asr_cancel'),
      transcribe:(path,opts)=>result('asr_start',{path,language:opts?.language??null,threads:opts?.threads??null}),
      downloadModel:fail,
    },
    window:{
      minimize:()=>call('window_minimize'),toggleMaximize:()=>call('window_toggle'),close:()=>call('window_close'),
    },
  };
  window.api=api;
}
