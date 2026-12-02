import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';

export const mediaTypes: Record<string, string> = {
  mp4: 'video/mp4', mov: 'video/quicktime', m4v: 'video/mp4', webm: 'video/webm',
  mkv: 'video/x-matroska', avi: 'video/x-msvideo', mp3: 'audio/mpeg', m4a: 'audio/mp4',
  wav: 'audio/wav', flac: 'audio/flac', ogg: 'audio/ogg', opus: 'audio/ogg', aac: 'audio/aac',
  wma: 'audio/x-ms-wma', aiff: 'audio/aiff', flv: 'video/x-flv',
};

export class MediaLibrary {
  private paths = new Map<string, string>();
  private tokens = new Map<string, string>();

  add(file: string): string {
    const fullPath = fs.realpathSync(file);
    const ext = path.extname(fullPath).slice(1).toLowerCase();
    if (!Object.hasOwn(mediaTypes, ext) || !fs.statSync(fullPath).isFile()) throw new Error('文件格式不支持');
    let token = this.paths.get(fullPath);
    if (!token) {
      token = randomUUID();
      this.paths.set(fullPath, token);
      this.tokens.set(token, fullPath);
    }
    return 'media://local/' + token;
  }

  url(file: string): string {
    const token = this.paths.get(fs.realpathSync(file));
    if (!token) throw new Error('请先打开素材');
    return 'media://local/' + token;
  }

  async serve(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const file = this.tokens.get(url.pathname.slice(1));
    if (url.host !== 'local' || !file) return new Response(null, { status: 404 });
    try {
      const { size } = await fs.promises.stat(file);
      const headers = new Headers({ 'Content-Type': mediaTypes[path.extname(file).slice(1).toLowerCase()],
        'Accept-Ranges': 'bytes' });
      let start = 0;
      let end = size - 1;
      const range = request.headers.get('range');
      if (range !== null) {
        const m = /^bytes=(\d*)-(\d*)$/.exec(range);
        if (m && (m[1] || m[2])) {
          start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
          end = m[1] && m[2] ? Math.min(Number(m[2]), end) : end;
        } else {
          start = size;
        }
        if (start > end || start >= size) {
          return new Response(null, { status: 416, headers: { 'Content-Range': 'bytes */' + size } });
        }
        headers.set('Content-Range', `bytes ${start}-${end}/${size}`);
      }
      headers.set('Content-Length', String(end - start + 1));
      const body = size && request.method !== 'HEAD'
        ? Readable.toWeb(fs.createReadStream(file, { start, end })) as ReadableStream<Uint8Array>
        : null;
      return new Response(body, { status: range !== null ? 206 : 200, headers });
    } catch {
      return new Response(null, { status: 404 });
    }
  }
}
