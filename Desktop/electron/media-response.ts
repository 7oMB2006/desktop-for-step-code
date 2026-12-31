import { Readable } from 'node:stream';

export async function mediaResponse(request: Request, mime: string, size: number,
  stream: (start: number, end: number) => Promise<Readable>) {
  const headers = new Headers({ 'Content-Type': mime, 'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff', 'Accept-Ranges': 'bytes' });
  if (request.method !== 'GET' && request.method !== 'HEAD') return new Response(null, { status: 405, headers });
  let start = 0, end = size - 1, status = 200;
  const range = request.headers.get('range');
  if (range !== null) {
    const pair = /^bytes=(\d{0,15})-(\d{0,15})$/u.exec(range);
    if (pair?.[1]) {
      start = Number(pair[1]);
      if (pair[2]) end = Math.min(end, Number(pair[2]));
    } else if (pair?.[2]) start = Math.max(0, size - Number(pair[2]));
    if (!pair || !(pair[1] || pair[2]) || start > end) {
      headers.set('Content-Range', `bytes */${size}`);
      return new Response(null, { status: 416, headers });
    }
    status = 206;
    headers.set('Content-Range', `bytes ${start}-${end}/${size}`);
  }
  headers.set('Content-Length', String(end - start + 1));
  if (request.method === 'HEAD' || !size) return new Response(null, { status, headers });
  try {
    const body = await stream(start, end);
    return new Response(Readable.toWeb(body, { strategy: { highWaterMark: 2 } }) as ReadableStream<Uint8Array>, { status, headers });
  } catch { return new Response(null, { status: 404 }); }
}
