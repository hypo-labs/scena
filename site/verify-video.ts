import { strict as assert } from "node:assert";
import { readFileSync, readdirSync } from "node:fs";
import manifest from "./.astro/film-size.json" with { type: "json" };
import worker from "./worker.ts";

export async function verifyVideo() {
  const film = readFileSync("dist/assets/scena-film.mp4");
  const url = "https://scena.marcos.id/assets/scena-film.mp4?v=test";
  const { parts, etag } = manifest;
  const playlist = readFileSync("dist" + manifest.playlist, "utf8");
  assert.match(playlist, /#EXT-X-MAP:URI="init.mp4"/);
  assert(playlist.endsWith("#EXT-X-ENDLIST\n"));
  const segments = playlist.split("\n").filter(line => line.endsWith(".m4s"));
  assert.deepEqual(segments, parts.filter(p => p.url.endsWith(".m4s")).map(p => p.url.split("/").pop()));
  const duration = [...playlist.matchAll(/#EXTINF:([\d.]+),/g)]
    .reduce((total, match) => total + Number(match[1]), 0);
  const captions = readFileSync("dist/assets/scena-film.vtt", "utf8");
  const end = [...captions.matchAll(/--> (\d+):(\d+):([\d.]+)/g)].at(-1);
  assert(end);
  assert.equal(Math.round(duration), 3600 * Number(end[1]) + 60 * Number(end[2]) + Number(end[3]));
  assert(parts.length > 1);
  assert.equal(parts.reduce((n, part) => n + part.size, 0), film.length);
  const requests: string[] = [];
  let cancelled = 0;
  const ASSETS = {
    async fetch(request: Request) {
      assert.equal(request.method, "GET");
      assert.equal(request.headers.get("Range"), null);
      const path = new URL(request.url).pathname;
      requests.push(path);
      const part = parts.find(p => p.url === path);
      if (!part) return new Response(null, { status: 404 });
      const data = readFileSync("dist" + path);
      assert.equal(data.length, part.size);
      let offset = 0;
      return new Response(new ReadableStream<Uint8Array>({
        pull(controller) {
          if (offset >= data.length) return controller.close();
          controller.enqueue(data.subarray(offset, offset + 16384));
          offset += 16384;
        },
        cancel() { cancelled++; },
      }));
    },
  };
  class TestStream extends TransformStream<Uint8Array, Uint8Array> {
    constructor(size: number) {
      let written = 0;
      super({
        transform(chunk, controller) {
          written += chunk.length;
          controller.enqueue(chunk);
        },
        flush() { assert.equal(written, size); },
      });
    }
  }
  Object.assign(globalThis, { FixedLengthStream: TestStream });
  try {
    const get = (range?: string, validator?: string, method = "GET") => {
      requests.length = 0;
      const headers = new Headers();
      if (range) headers.set("Range", "bytes=" + range);
      if (validator) headers.set("If-Range", validator);
      return worker.fetch(new Request(url, { method, headers }), { ASSETS });
    };
    const last = film.length - 1;
    const head = await get("0-1", undefined, "HEAD");
    assert.equal(head.status, 200);
    assert.equal(head.body, null);
    assert.equal(head.headers.get("Content-Length"), String(film.length));
    assert.equal(head.headers.get("Accept-Ranges"), "bytes");
    assert.equal(head.headers.get("ETag"), etag);
    assert.deepEqual(requests, []);
    const invalid = await get(film.length + "-");
    assert.equal(invalid.status, 416);
    assert.equal(invalid.headers.get("Content-Range"), `bytes */${film.length}`);
    assert.deepEqual(requests, []);

    const split = parts[0].size;
    for (const [range, start, end] of [
      ["0-1", 0, 1],
      ["65530-65540", 65530, 65540],
      [`${split - 2}-${split + 2}`, split - 2, split + 2],
      [`${split}-${split + 1}`, split, split + 1],
      ["-64", last - 63, last],
      [last + "-", last, last],
    ] as const) {
      const response = await get(range, start === 0 ? undefined : etag);
      assert.equal(response.status, 206);
      assert.equal(response.headers.get("Content-Range"), `bytes ${start}-${end}/${film.length}`);
      assert.equal(response.headers.get("Content-Length"), String(end - start + 1));
      assert.deepEqual(Buffer.from(await response.arrayBuffer()), film.subarray(start, end + 1));
      if (start === 0) assert.deepEqual(requests, [parts[0].url]);
      if (start === split) assert.deepEqual(requests, [parts[1].url]);
      if (start === last) assert.deepEqual(requests, [parts.at(-1)!.url]);
    }
    assert(cancelled > 0);
    for (const [range, validator] of [
      [undefined, undefined], ["0-1", '"stale"'], ["0-1,10-12", undefined],
    ]) {
      const response = await get(range, validator);
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("Content-Range"), null);
      assert.equal(response.headers.get("Content-Length"), String(film.length));
      assert.deepEqual(Buffer.from(await response.arrayBuffer()), film);
      assert.deepEqual(requests, parts.map(p => p.url));
    }
    const missing = await worker.fetch(new Request(url), {
      ASSETS: { async fetch() { return new Response(null, { status: 404 }); } },
    });
    assert.equal(missing.status, 502);
    const interrupted = await worker.fetch(new Request(url), {
      ASSETS: {
        async fetch(request) {
          if (new URL(request.url).pathname === parts[0].url) return ASSETS.fetch(request);
          return new Response(null, { status: 404 });
        },
      },
    });
    await assert.rejects(interrupted.arrayBuffer(), /Missing film part/);
  } finally {
    Reflect.deleteProperty(globalThis, "FixedLengthStream");
  }

  const assetVideos = ["/assets/show-hn-demo.mp4", ...readdirSync("dist/assets/releases")
    .filter(file => /\.(mp4|webm)$/.test(file)).map(file => "/assets/releases/" + file)];
  for (const path of assetVideos) {
    const bytes = readFileSync("dist" + path);
    const headers = {
      "Content-Length": String(bytes.length),
      "Content-Type": path.endsWith(".mp4") ? "video/mp4" : "video/webm",
      ETag: '"release-video"',
    };
    const ASSETS = {
      async fetch(request: Request) {
        assert.equal(new URL(request.url).pathname, path);
        assert.equal(request.headers.get("Range"), null);
        const assetHeaders = new Headers(headers);
        if (request.method !== "HEAD") assetHeaders.delete("Content-Length");
        return new Response(request.method === "HEAD" ? null : bytes, { headers: assetHeaders });
      },
    };
    const fetch = (range?: string, method = "GET") =>
      worker.fetch(new Request("https://scena.marcos.id" + path, {
        method, headers: range ? { Range: range } : {},
      }), { ASSETS });
    const head = await fetch(undefined, "HEAD");
    assert.equal(head.headers.get("Accept-Ranges"), "bytes");
    assert.equal(head.headers.get("Content-Length"), String(bytes.length));
    for (const [range, start, end] of [
      ["bytes=0-1", 0, 1],
      ["bytes=-64", bytes.length - 64, bytes.length - 1],
    ] as const) {
      const response = await fetch(range);
      assert.equal(response.status, 206);
      assert.equal(response.headers.get("Content-Range"), `bytes ${start}-${end}/${bytes.length}`);
      assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes.subarray(start, end + 1));
    }
    const invalid = await fetch(`bytes=${bytes.length}-`);
    assert.equal(invalid.status, 416);
    const full = await fetch();
    assert.equal(full.status, 200);
    assert.deepEqual(Buffer.from(await full.arrayBuffer()), bytes);
  }
}
