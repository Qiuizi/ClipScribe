/**
 * ElectronBrowserSession —— 使用 Electron 内置 Chromium
 *
 * 生产环境首选：无需用户额外安装浏览器，且随应用打包。
 * 实现方式与 ChromeBrowserSession 相同：打开抖音页面 → 在页面上下文执行 fetch。
 */

import { BrowserWindow, session as electronSession } from 'electron';
import {
  DETAIL_FN,
  DOUYIN_BASE_PARAMS,
  DOUYIN_UA,
  HOT_LIST_FN,
  HOT_LIST_URL,
  HOTWORD_FN,
  wrapCall,
  extractAwemeIdFromUrl,
} from './browser-session.js';

export class ElectronBrowserSession {
  private win?: BrowserWindow;
  private ready = false;
  /** 页面加载后的稳定等待（毫秒） */
  constructor(private readonly settleMs = 4500) {}

  private async ensure(): Promise<BrowserWindow> {
    if (this.ready && this.win && !this.win.isDestroyed()) return this.win;

    const win = new BrowserWindow({
      width: 1280,
      height: 860,
      show: false,
      webPreferences: {
        partition: 'persist:douyin',
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
      },
    });
    this.win = win;

    // 设置 UA（必须在窗口创建后、加载前设置）
    win.webContents.setUserAgent(DOUYIN_UA);

    // 去掉自动化指纹
    await electronSession.fromPartition('persist:douyin').webRequest.onBeforeSendHeaders(
      { urls: ['*://*.douyin.com/*'] },
      (details, callback) => {
        const h = { ...details.requestHeaders };
        delete h['X-Requested-With'];
        callback({ requestHeaders: h });
      }
    );

    await win.loadURL(HOT_LIST_URL).catch((e) => {
      // 慢网络下可能超时，但页面通常已就位（同源即可发相对路径 fetch）
      const onDouyin = win.webContents.getURL().includes('douyin.com');
      if (!onDouyin) throw e;
      console.warn('[browser] 页面加载超时但已在 douyin 域内，继续使用');
    });
    await new Promise((r) => setTimeout(r, this.settleMs));
    this.ready = true;
    return win;
  }

  async evaluateInDouyin<T>(fn: string, arg: unknown): Promise<T> {
    const win = await this.ensure();
    return (await win.webContents.executeJavaScript(wrapCall(fn, arg), true)) as T;
  }

  async resolveShortLink(url: string): Promise<string | null> {
    await this.ensure();
    const win = new BrowserWindow({
      width: 800,
      height: 600,
      show: false,
      webPreferences: {
        partition: 'persist:douyin',
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
      },
    });
    win.webContents.setUserAgent(DOUYIN_UA);
    try {
      await win.loadURL(url);
      for (let i = 0; i < 8; i++) {
        const id = extractAwemeIdFromUrl(win.webContents.getURL());
        if (id) return id;
        await new Promise((r) => setTimeout(r, 700));
      }
      const href = await win.webContents
        .executeJavaScript('document.querySelector(\'a[href*="/video/"]\')?.getAttribute("href") ?? ""', true)
        .catch(() => '');
      return typeof href === 'string' && href ? extractAwemeIdFromUrl(href) : null;
    } catch {
      return null;
    } finally {
      if (!win.isDestroyed()) win.destroy();
    }
  }

  async fetchDetail(awemeId: string) {
    return this.evaluateInDouyin<any>(DETAIL_FN, { id: awemeId, base: DOUYIN_BASE_PARAMS });
  }

  async fetchHotVideos(word: string) {
    return this.evaluateInDouyin<any>(HOTWORD_FN, { base: DOUYIN_BASE_PARAMS, word });
  }

  async fetchHotWords() {
    return this.evaluateInDouyin<any>(HOT_LIST_FN, { base: DOUYIN_BASE_PARAMS });
  }

  async close(): Promise<void> {
    if (this.win && !this.win.isDestroyed()) this.win.destroy();
    this.win = undefined;
    this.ready = false;
  }
}
