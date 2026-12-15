import filmSize from "./.astro/film-size.json" with { type: "json" };
import { videoRange } from "./video.ts";

type Assets = { fetch(request: Request): Promise<Response> };
declare const FixedLengthStream: new (size: number) => TransformStream<Uint8Array, Uint8Array>;

export default {
  async fetch(request: Request, env: { ASSETS: Assets }) {
    const asset = await env.ASSETS.fetch(request);
    if (new URL(request.url).pathname !== "/assets/scena-film.mp4" || asset.status !== 200) {
      return asset;
    }
    const headers = new Headers(asset.headers);
    headers.set("Accept-Ranges", "bytes");
    const size = Number(headers.get("Content-Length") ?? filmSize);
    const range = videoRange(request.headers.get("Range"), size);
    if (!size || !range || !asset.body || request.method !== "GET") {
      return new Response(asset.body, { headers });
    }

    headers.set("Content-Range", range.contentRange);
    headers.delete("Content-Length");
    if (range.status === 416) {
      await asset.body.cancel();
      return new Response(null, { status: 416, headers });
    }

    // Stream only the requested bytes. Stop reading the asset at the end of the range.
    const output = new FixedLengthStream(range.end - range.start + 1);
    let offset = 0;
    const slice = new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        const from = Math.max(0, range.start - offset);
        const to = Math.min(chunk.length, range.end + 1 - offset);
        if (from < to) controller.enqueue(chunk.subarray(from, to));
        offset += chunk.length;
        if (offset > range.end) controller.terminate();
      },
    });
    void asset.body.pipeThrough(slice).pipeTo(output.writable).catch(() => {
      // A seek can cancel the response while the stream is still in flight.
    });
    return new Response(output.readable, { status: 206, headers });
  },
};
