import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import worker from "./worker.ts";

// Reproduce the production asset binding: Range is ignored and the worker
// receives the whole file without a Content-Length header.
export async function verifyVideo() {
  const film = readFileSync("dist/assets/scena-film.mp4");
  const url = "https://scena.marcos.id/assets/scena-film.mp4";
  const ASSETS = {
    async fetch() {
      return new Response(new Blob([film]).stream(), {
        headers: { "Content-Type": "video/mp4" },
      });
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
    const get = (range: string) => worker.fetch(
      new Request(url, { headers: { Range: "bytes=" + range } }),
      { ASSETS },
    );
    const last = film.length - 1;
    for (const [range, start, end] of [
      ["0-1", 0, 1],
      ["65530-65540", 65530, 65540],
      ["-64", last - 63, last],
      [last + "-", last, last],
    ] as const) {
      const response = await get(range);
      assert.equal(response.status, 206);
      assert.equal(response.headers.get("Content-Range"), `bytes ${start}-${end}/${film.length}`);
      assert.deepEqual(Buffer.from(await response.arrayBuffer()), film.subarray(start, end + 1));
    }
    assert.equal((await get(film.length + "-")).status, 416);
  } finally {
    Reflect.deleteProperty(globalThis, "FixedLengthStream");
  }
}
