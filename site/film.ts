import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// One fragmented MP4 backs both native HLS and progressive playback. Split
// only at movie fragments, never inside a keyframe or an audio packet.
export function prepareFilm() {
  const film = readFileSync(new URL("./public/assets/scena-film.mp4", import.meta.url));
  const digest = createHash("sha256").update(film).digest("hex");
  const folder = "assets/film/" + digest.slice(0, 12);
  const parts: { url: string; start: number; end: number }[] = [];
  const segments: number[] = [];
  let index = 0;
  let trailer = film.length;
  for (let offset = 0; offset < film.length;) {
    const size = film.readUInt32BE(offset);
    const type = film.toString("ascii", offset + 4, offset + 8);
    if (size < 8 || offset + size > film.length) throw new Error("Invalid MP4 box");
    if (type === "sidx" && !index) index = offset;
    if (type === "moof") segments.push(offset);
    if (type === "mfra") trailer = offset;
    offset += size;
  }
  if (!index || !segments.length || index >= segments[0]) {
    throw new Error("Encode the film with global_sidx and frag_keyframe");
  }

  // The first segment index describes the video track.
  const timescale = film.readUInt32BE(index + 16);
  const entries = index + (film[index + 8] === 1 ? 40 : 32);
  if (film.readUInt16BE(entries - 2) !== segments.length) throw new Error("Unexpected fragment count");
  const seconds = segments.map((_, i) => film.readUInt32BE(entries + 12 * i + 4) / timescale);
  const playlist = [
    "#EXTM3U", "#EXT-X-VERSION:7", "#EXT-X-PLAYLIST-TYPE:VOD",
    "#EXT-X-TARGETDURATION:" + Math.ceil(Math.max(...seconds)),
    "#EXT-X-INDEPENDENT-SEGMENTS", '#EXT-X-MAP:URI="init.mp4"',
  ];
  const add = (name: string, start: number, end: number) =>
    parts.push({ url: "/" + folder + "/" + name, start, end });
  add("init.mp4", 0, index);
  segments.forEach((start, i) => {
    const name = i + ".m4s";
    add(name, start, segments[i + 1] ?? trailer);
    playlist.push("#EXTINF:" + seconds[i].toFixed(6) + ",", name);
  });
  playlist.push("#EXT-X-ENDLIST", "");
  const metadata = { etag: '"' + digest + '"', parts, playlist: "/" + folder + "/index.m3u8" };
  mkdirSync(new URL("./.astro/", import.meta.url), { recursive: true });
  writeFileSync(new URL("./.astro/film-size.json", import.meta.url), JSON.stringify(metadata));

  return ({ dir }: { dir: URL }) => {
    const root = fileURLToPath(dir);
    mkdirSync(join(root, folder), { recursive: true });
    for (const part of parts) {
      writeFileSync(join(root, part.url), film.subarray(part.start, part.end));
    }
    writeFileSync(join(root, folder, "index.m3u8"), playlist.join("\n"));
  };
}
