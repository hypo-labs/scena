import film from "./.astro/film-size.json" with { type: "json" };
import { videoRange } from "./video.ts";

type Assets = { fetch(request: Request): Promise<Response> };
declare const FixedLengthStream: new (size: number) => TransformStream<Uint8Array, Uint8Array>;

let size = 0;
const parts = film.parts.map(({ url, size: length }) => {
  const start = size;
  size += length;
  return { url, start, end: size - 1 };
});

async function readPart(assets: Assets, url: URL) {
  // Fetch the whole part without forwarding the browser's file-relative range.
  const response = await assets.fetch(new Request(url));
  if (response.status === 200 && response.body) return response.body;
  await response.body?.cancel();
  throw new Error("Missing film part " + url.pathname);
}

// Static assets can ignore Range. Serve small videos with explicit byte ranges.
async function assetVideo(request: Request, assets: Assets) {
  const response = await assets.fetch(new Request(request.url, { method: request.method }));
  if (response.status !== 200) return response;
  const headers = new Headers(response.headers);
  headers.set("Accept-Ranges", "bytes");
  const requestedRange = request.headers.get("Range");
  const validator = request.headers.get("If-Range");
  if (request.method === "HEAD" || !requestedRange ||
      (validator && validator !== headers.get("ETag")))
    return new Response(response.body, { status: 200, headers });
  // The asset binding may omit Content-Length even when the edge adds it.
  const bytes = await response.arrayBuffer();
  const range = videoRange(requestedRange, bytes.byteLength);
  if (!range) {
    headers.set("Content-Length", String(bytes.byteLength));
    return new Response(bytes, { status: 200, headers });
  }
  headers.set("Content-Range", range.contentRange);
  if (range.status === 416) {
    headers.set("Content-Length", "0");
    return new Response(null, { status: 416, headers });
  }
  const selected = bytes.slice(range.start, range.end + 1);
  headers.set("Content-Length", String(selected.byteLength));
  return new Response(selected, { status: 206, headers });
}

export default {
  async fetch(request: Request, env: { ASSETS: Assets }) {
    const url = new URL(request.url);
    if ((url.pathname === "/assets/show-hn-demo.mp4" ||
        /^\/assets\/releases\/[^/]+\.(mp4|webm)$/.test(url.pathname)) &&
        ["GET", "HEAD"].includes(request.method)) {
      return assetVideo(request, env.ASSETS);
    }
    if (url.pathname !== "/assets/scena-film.mp4" || !["GET", "HEAD"].includes(request.method)) {
      return env.ASSETS.fetch(request);
    }
    const headers = new Headers({
      "Content-Type": "video/mp4",
      "Accept-Ranges": "bytes",
      "Content-Length": String(size),
      "Cache-Control": "public, max-age=0, must-revalidate",
      ETag: film.etag,
    });
    if (request.method === "HEAD") return new Response(null, { headers });

    const validator = request.headers.get("If-Range");
    const range = validator === null || validator === film.etag
      ? videoRange(request.headers.get("Range"), size)
      : null;
    if (range) headers.set("Content-Range", range.contentRange);
    if (range?.status === 416) {
      headers.set("Content-Length", "0");
      return new Response(null, { status: 416, headers });
    }

    const { start = 0, end = size - 1 } = range ?? {};
    const selected = parts.filter(part => part.start <= end && part.end >= start);
    const load = (part: typeof parts[number]) => readPart(env.ASSETS, new URL(part.url, url));
    // Check the first part before committing the response status.
    const first = await load(selected[0]).catch(() => null);
    if (!first) return new Response(null, { status: 502 });

    const length = end - start + 1;
    headers.set("Content-Length", String(length));
    const output = new FixedLengthStream(length);
    const writer = output.writable.getWriter();
    async function stream(initial: ReadableStream<Uint8Array>) {
      for (const part of selected) {
        const body = part === selected[0] ? initial : await load(part);
        const reader = body.getReader();
        let offset = part.start;
        const stop = Math.min(end, part.end) + 1;
        try {
          while (offset < stop) {
            const { done, value } = await reader.read();
            if (done) throw new Error("Truncated film part " + part.url);
            const from = Math.max(0, start - offset);
            const to = Math.min(value.byteLength, stop - offset);
            if (from < to) await writer.write(value.subarray(from, to));
            offset += value.byteLength;
          }
        } finally {
          // Release a partial response on a seek or at the end of the range.
          await reader.cancel().catch(() => {});
        }
      }
      await writer.close();
    }
    void stream(first).catch(error => writer.abort(error)).catch(() => {});
    return new Response(output.readable, { status: range ? 206 : 200, headers });
  },
};
