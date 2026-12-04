/**
 * Preload —— 通过 contextBridge 暴露最小 API 面
 */
import { contextBridge, ipcRenderer, webUtils } from 'electron';
import { IPC, type ClipscribeGlobal, type DyVideoApi, type TaskState } from '../shared/ipc.js';

const api: DyVideoApi = {
  settings: {
    get: () => ipcRenderer.invoke(IPC.settingsGet),
    set: (patch) => ipcRenderer.invoke(IPC.settingsSet, patch),
    pickOutputDir: () => ipcRenderer.invoke(IPC.settingsPickDir),
    detectFfmpeg: () => ipcRenderer.invoke(IPC.settingsDetectFfmpeg),
  },
  douyin: {
    resolve: (input) => ipcRenderer.invoke(IPC.douyinResolve, input),
    hotWords: () => ipcRenderer.invoke(IPC.douyinHotWords),
    hotVideos: (word) => ipcRenderer.invoke(IPC.douyinHotVideos, word),
  },
  link: {
    import: (input) => ipcRenderer.invoke(IPC.linkImport, input),
    cancel: () => ipcRenderer.invoke(IPC.linkCancel),
    pickCookiesFile: () => ipcRenderer.invoke(IPC.linkPickCookies),
  },
  media: {
    pickLocal: () => ipcRenderer.invoke(IPC.mediaPickLocal),
    droppedPath: (file) => webUtils.getPathForFile(file),
    chooseVideoOutput: (file) => ipcRenderer.invoke(IPC.mediaChooseVideoOutput, file),
    exportText: (format, source, content) => ipcRenderer.invoke(IPC.mediaExportText, format, source, content),
    download: (awemeId) => ipcRenderer.invoke(IPC.mediaDownload, awemeId),
    probe: (filePath) => ipcRenderer.invoke(IPC.mediaProbe, filePath),
    getWaveform: (filePath, buckets) => ipcRenderer.invoke(IPC.mediaWaveform, filePath, buckets).catch(() => null),
    getThumbnails: (filePath, opts) => ipcRenderer.invoke(IPC.mediaThumbnails, filePath, opts).catch(() => null),
    getFrameAt: (filePath, timeSec, height) => ipcRenderer.invoke(IPC.mediaFrameAt, filePath, timeSec, height).catch(() => null),
    getKeyframes: (filePath) => ipcRenderer.invoke(IPC.mediaKeyframes, filePath).catch(() => null),
    detectSilence: (filePath, opts) => ipcRenderer.invoke(IPC.mediaSilence, filePath, opts),
    render: (inputPath, outputPath, opts) => ipcRenderer.invoke(IPC.mediaRender, inputPath, outputPath, opts),
    exportMedia: (inputPath, category, preset, opts) =>
      ipcRenderer.invoke(IPC.mediaExportMedia, inputPath, category, preset, opts),
    losslessPlan: (inputPath, opts) => ipcRenderer.invoke(IPC.mediaLosslessPlan, inputPath, opts),
    exportLossless: (inputPath, opts) => ipcRenderer.invoke(IPC.mediaExportLossless, inputPath, opts),
    toPlayableUrl: (filePath) => ipcRenderer.invoke(IPC.mediaPlayableUrl, filePath),
    parseSubtitle: (filePath) => ipcRenderer.invoke(IPC.mediaParseSubtitle, filePath),
    openSubtitleFile: () => ipcRenderer.invoke(IPC.mediaOpenSubtitleFile),
  },
  project: {
    save: (filePath, json) => ipcRenderer.invoke(IPC.projectSave, filePath, json),
    open: (filePath) => ipcRenderer.invoke(IPC.projectOpen, filePath ?? null),
    recent: () => ipcRenderer.invoke(IPC.projectRecent),
    autosave: (json) => ipcRenderer.invoke(IPC.projectAutosave, json),
    readAutosave: () => ipcRenderer.invoke(IPC.projectReadAutosave),
  },
  ai: {
    suggestCuts: (cues) => ipcRenderer.invoke(IPC.aiSuggestCuts, cues),
    test: () => ipcRenderer.invoke(IPC.aiTest),
    chat: (messages) => ipcRenderer.invoke(IPC.aiChat, messages),
    generate: (task, payload) => ipcRenderer.invoke(IPC.aiGenerate, task, payload),
  },
  tasks: {
    list: () => ipcRenderer.invoke(IPC.tasksList),
    onUpdate: (listener) => {
      const handler = (_event: Electron.IpcRendererEvent, task: TaskState) => listener(task);
      ipcRenderer.on(IPC.evtTaskUpdate, handler);
      return () => ipcRenderer.removeListener(IPC.evtTaskUpdate, handler);
    },
  },
  app: {
    checkUpdate: (force) => ipcRenderer.invoke(IPC.appCheckUpdate, force === true).catch(() => null),
    openRelease: (url) => ipcRenderer.invoke(IPC.appOpenRelease, url).catch(() => false),
  },
  window: {
    minimize: () => ipcRenderer.invoke(IPC.windowMinimize),
    toggleMaximize: () => ipcRenderer.invoke(IPC.windowToggleMaximize),
    close: () => ipcRenderer.invoke(IPC.windowClose),
  },
  asr: {
    cancel: () => ipcRenderer.invoke(IPC.asrCancel),
    status: () => ipcRenderer.invoke(IPC.asrStatus),
    transcribe: (videoPath, opts) => ipcRenderer.invoke(IPC.asrTranscribe, videoPath, opts),
    downloadModel: (name) => ipcRenderer.invoke(IPC.asrDownloadModel, name),
  },
};

contextBridge.exposeInMainWorld('api', api);
const clipscribe: ClipscribeGlobal = {
  getWaveform: (filePath, buckets) => ipcRenderer.invoke(IPC.mediaWaveform, filePath, buckets).catch(() => null),
  getThumbnails: (filePath, opts) => ipcRenderer.invoke(IPC.mediaThumbnails, filePath, opts).catch(() => null),
  getFrameAt: (filePath, timeSec, height) => ipcRenderer.invoke(IPC.mediaFrameAt, filePath, timeSec, height).catch(() => null),
};
contextBridge.exposeInMainWorld('clipscribe', clipscribe);
