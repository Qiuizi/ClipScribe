/**
 * 浏览器降级适配层
 *
 * 应用主体跑在 Electron 中，window.api 由 preload 注入。
 * 但为了让渲染层能在普通浏览器中独立打开、调试与冒烟验证，
 * 这里在缺失 preload 时提供一个只读桩，保证 UI 不因缺少 API 而白屏。
 */

import type { DyVideoApi } from '@shared/ipc';

function stubApi(): DyVideoApi {
  const fail = (msg: string) => Promise.resolve({ ok: false as const, error: msg });

  return {
    settings: {
      get: () =>
        Promise.resolve({
          ai: {
            apiKey: '',
            baseUrl: 'https://api.deepseek.com',
            model: 'deepseek-chat',
            temperature: 0.7,
            maxTokens: 4096,
          },
          pythonPath: '', modelPath: '', asrEngine: 'cpp',
          outputDir: '',
          ffmpegPath: '',
          browserEngine: 'auto' as const,
          linkCookies: { mode: 'none' as const, browser: 'firefox' as const, file: '' },
          checkUpdates: true,
        }),
      set: async (patch) => ({ ...(await stubApi().settings.get()), ...patch }),
      pickOutputDir: () => Promise.resolve(null),
      detectFfmpeg: () => Promise.resolve(null),
    },
    douyin: {
      resolve: () => fail('浏览器预览模式下无法访问抖音接口，请在桌面应用中使用'),
      hotWords: () => fail('浏览器预览模式下无法访问抖音接口'),
      hotVideos: () => fail('浏览器预览模式下无法访问抖音接口'),
    },
    link: {
      import: () => fail('浏览器预览模式下无法下载链接'),
      cancel: async () => {},
      pickCookiesFile: async () => null,
    },
    media: {
      pickLocal: async () => null,
      droppedPath: () => '',
      chooseVideoOutput: async () => null,
      exportText: () => fail('请在桌面应用中导出'),
      download: () => fail('浏览器预览模式下无法下载'),
      probe: () => fail('浏览器预览模式下无法探测媒体'),
      render: () => fail('浏览器预览模式下无法渲染'),
      exportMedia: () => fail('浏览器预览模式下无法导出媒体'),
      toPlayableUrl: (p) => Promise.resolve(p),
      parseSubtitle: () => fail('浏览器预览模式下无法解析字幕'),
      openSubtitleFile: () => Promise.resolve(null),
    },
    project: {
      save: () => fail('浏览器预览模式下无法保存项目'),
      open: () => fail('浏览器预览模式下无法打开项目'),
      recent: () => Promise.resolve([]),
      autosave: async () => {},
      readAutosave: () => Promise.resolve(null),
    },
    ai: {
      suggestCuts: () => fail('浏览器预览模式下无法调用 AI 接口'),
      test: () => fail('浏览器预览模式下无法调用 AI 接口'),
      chat: () => fail('浏览器预览模式下无法调用 AI 接口'),
      generate: () => fail('浏览器预览模式下无法调用 AI 接口'),
    },
    tasks: {
      list: () => Promise.resolve([]),
      onUpdate: () => () => {},
    },
    app: {
      checkUpdate: async () => null,
      openRelease: async () => false,
    },
    window: {
      minimize: async () => {},
      toggleMaximize: async () => {},
      close: async () => {},
    },
    asr: {
      cancel: async () => {},
      status: () =>
        Promise.resolve({
          cliReady: false,
          modelReady: false,
          cliPath: null,
          modelPath: null,
          models: [],
          available: [],
          modelsDir: '',
        }),
      transcribe: () => fail('浏览器预览模式下无法转写'),
      downloadModel: () => fail('浏览器预览模式下无法下载模型'),
    },
  };
}

if (typeof window !== 'undefined' && !window.api) {
  window.api = stubApi();
  console.info('[preview] 未检测到 Electron preload，已启用浏览器预览桩');
}
