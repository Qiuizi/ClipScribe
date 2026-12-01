/**
 * ChromeBrowserSession —— 用系统已安装的 Chrome/Edge 通过 CDP 驱动
 *
 * 用途：
 *  - 开发期无 Electron 二进制时的验证通道
 *  - 生产环境作为 Electron 内置 Chromium 不可用时的降级路径
 */

import { chromium, type Browser, type BrowserContext, type Page } from 'playwright-core';
import { HOT_LIST_URL, DOUYIN_UA, wrapCall, extractAwemeIdFromUrl } from './browser-session.js';

const CANDIDATE_PATHS = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
];

export function findSystemBrowser(): string | null {
  const fs = require('node:fs') as typeof import('node:fs');
  for (const p of CANDIDATE_PATHS) {
    try {
      if (fs.existsSync(p)) return p;
    } catch {
      /* ignore */
    }
  }
  return null;
}

export class ChromeBrowserSession {
  private browser?: Browser;
  private ctx?: BrowserContext;
  private page?: Page;
  private ready = false;

  constructor(private readonly headless = false) {}

  private async ensure(): Promise<Page> {
    if (this.ready && this.page) return this.page;
    const executablePath = findSystemBrowser();
    if (!executablePath) throw new Error('未找到系统 Chrome / Edge');

    this.browser = await chromium.launch({
      executablePath,
      headless: this.headless,
      args: ['--disable-blink-features=AutomationControlled', '--no-sandbox'],
    });
    this.ctx = await this.browser.newContext({
      userAgent: DOUYIN_UA,
      viewport: { width: 1440, height: 900 },
      locale: 'zh-CN',
    });
    await this.ctx.addInitScript(() => {
      Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
      Object.defineProperty(navigator, 'languages', { get: () => ['zh-CN', 'zh'] });
      Object.defineProperty(navigator, 'plugins', { get: () => [1, 2, 3, 4, 5] });
    });
    this.page = await this.ctx.newPage();
    await this.gotoDouyin(this.page);
    await this.page.waitForTimeout(4500);
    this.ready = true;
    return this.page;
  }

  /**
   * 带重试地打开抖音页面。
   * 慢网络下 goto 常超时，但页面往往已到位（同源即可发相对路径 fetch），
   * 因此失败后重试一次，并接受「URL 已在 douyin.com」的半加载状态。
   */
  private async gotoDouyin(page: Page): Promise<void> {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        await page.goto(HOT_LIST_URL, { waitUntil: 'domcontentloaded', timeout: 45000 });
        return;
      } catch (e) {
        const onDouyin = page.url().includes('douyin.com');
        if (onDouyin) {
          console.warn('[browser] 页面加载超时但已在 douyin 域内，继续使用');
          return;
        }
        console.warn(`[browser] 打开抖音页面失败（第 ${attempt + 1} 次）: ${(e as Error).message}`);
      }
    }
    throw new Error('无法打开抖音页面');
  }

  async evaluateInDouyin<T>(fn: string, arg: unknown): Promise<T> {
    const page = await this.ensure();
    return (await page.evaluate(wrapCall(fn, arg))) as T;
  }

  async resolveShortLink(url: string): Promise<string | null> {
    await this.ensure();
    const page = await this.ctx!.newPage();
    try {
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
      // 抖音短链可能先落到一个中转页，再由 JS 跳转；等一下最终地址
      for (let i = 0; i < 8; i++) {
        const id = extractAwemeIdFromUrl(page.url());
        if (id) return id;
        await page.waitForTimeout(700);
      }
      // 兜底：从页面 DOM 里找视频链接
      const href = await page
        .evaluate(() => document.querySelector('a[href*="/video/"]')?.getAttribute('href') ?? '')
        .catch(() => '');
      return href ? extractAwemeIdFromUrl(href) : null;
    } catch {
      return null;
    } finally {
      await page.close().catch(() => undefined);
    }
  }

  async close(): Promise<void> {
    await this.browser?.close().catch(() => undefined);
    this.ready = false;
  }
}
