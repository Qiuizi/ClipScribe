/**
 * 支持的平台：数据在 platforms.json（唯一来源），这里只做类型和查找。
 * 文档 docs/supported-platforms.md 由 scripts/gen-platforms-doc.cjs 从同一份 JSON 生成。
 */
import data from './platforms.json';

export type PlatformStatus = 'verified' | 'experimental' | 'login' | 'unsupported';
export type PlatformVia = 'yt-dlp' | 'douyin' | 'kuaishou';

export interface PlatformInfo {
  id: string;
  name: string;
  region: 'cn' | 'global';
  /** 主域名，子域名自动算上（如 kuaishou.com 包含 v.kuaishou.com） */
  hosts: string[];
  via: PlatformVia;
  status: PlatformStatus;
  note: string;
}

export const PLATFORMS: readonly PlatformInfo[] = data.platforms as PlatformInfo[];
export const PLATFORM_STATUS_TEXT: Record<PlatformStatus, string> = data.statusText as Record<PlatformStatus, string>;
export const YTDLP_VERSION: string = data.ytDlpVersion;

function hostIs(host: string, domain: string): boolean {
  return host === domain || host.endsWith('.' + domain);
}

export function platformInfoByHost(host: string): PlatformInfo | null {
  const h = host.toLowerCase();
  for (const p of PLATFORMS) if (p.hosts.some((d) => hostIs(h, d))) return p;
  return null;
}

export function platformInfoById(id: string): PlatformInfo | null {
  return PLATFORMS.find((p) => p.id === id) ?? null;
}

/** 所有主域名，给链接识别正则用 */
export function allPlatformHosts(): string[] {
  return PLATFORMS.flatMap((p) => p.hosts);
}
