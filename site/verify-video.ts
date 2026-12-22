import { strict as assert } from "node:assert";
import { readFileSync, readdirSync } from "node:fs";
import { once } from "node:events";
import manifest from "./.astro/film-size.json" with { type: "json" };
import { serve } from "./serve.ts";

export async function verifyVideo() {
  const film = readFileSync("dist/assets/scena-film.mp4");
  const playlist = readFileSync("dist" + manifest.playlist, "utf8");
  assert.match(playlist, /#EXT-X-MAP:URI="init.mp4"/);
  assert(playlist.endsWith("#EXT-X-ENDLIST\n"));
  const segments = playlist.split("\n").filter(line => line.endsWith(".m4s"));
  assert.deepEqual(segments, manifest.parts.filter(p => p.url.endsWith(".m4s")).map(p => p.url.split("/").pop()));
  const duration = [...playlist.matchAll(/#EXTINF:([\d.]+),/g)]
    .reduce((total, match) => total + Number(match[1]), 0);
  const captions = readFileSync("dist/assets/scena-film.vtt", "utf8");
  const end = [...captions.matchAll(/--> (\d+):(\d+):([\d.]+)/g)].at(-1);
  assert(end);
  assert.equal(Math.round(duration), 3600 * Number(end[1]) + 60 * Number(end[2]) + Number(end[3]));
  assert(manifest.parts.length > 1);
  for (const part of manifest.parts) {
    assert.deepEqual(readFileSync("dist" + part.url), film.subarray(part.start, part.end));
  }

  const server = serve(0);
  try {
    await once(server, "listening");
    const address = server.address();
    assert(address && typeof address !== "string");
    const origin = "http://127.0.0.1:" + address.port;
    const hls = await fetch(origin + manifest.playlist);
    assert.equal(hls.headers.get("Content-Type"), "application/vnd.apple.mpegurl");
    assert.equal(await hls.text(), playlist);
    const segment = await fetch(origin + manifest.parts[1].url);
    assert.equal(segment.headers.get("Content-Type"), "video/mp4");
    assert.deepEqual(Buffer.from(await segment.arrayBuffer()), film.subarray(manifest.parts[1].start, manifest.parts[1].end));

    const videos = ["/assets/scena-film.mp4", "/assets/show-hn-demo.mp4", ...readdirSync("dist/assets/releases")
      .filter(file => /\.(mp4|webm)$/.test(file)).map(file => "/assets/releases/" + file)];
    for (const path of videos) {
      const bytes = readFileSync("dist" + path);
      for (const [range, start, end] of [
        ["bytes=0-1", 0, 1],
        ["bytes=-64", bytes.length - 64, bytes.length - 1],
      ] as const) {
        const response = await fetch(origin + path, { headers: { Range: range } });
        assert.equal(response.status, 206);
        assert.equal(response.headers.get("Content-Range"), `bytes ${start}-${end}/${bytes.length}`);
        assert.equal(response.headers.get("Accept-Ranges"), "bytes");
        assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes.subarray(start, end + 1));
      }
      const invalid = await fetch(origin + path, { headers: { Range: `bytes=${bytes.length}-` } });
      assert.equal(invalid.status, 416);
    }
  } finally {
    server.close();
  }
}
