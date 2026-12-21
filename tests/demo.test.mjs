import assert from "node:assert/strict";
import {resolveObjectURL} from "node:buffer";
import {readFileSync} from "node:fs";
import test from "node:test";
import {render} from "../demo/effects.mjs";
import {inspect} from "../demo/headers.mjs";

function bands(values) {
  const width = values.length * 20, height = 32;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const color = values[Math.floor((i % width) / 20)];
    data.set([color, color, color, 255], i * 4);
  }
  return {width, height, data};
}

function rgb(frame, x, y = 10) {
  const start = 4 * (frame.width * y + x);
  return Array.from(frame.data.subarray(start, start + 3));
}

test("linework follows the boundary and sensitivity brings out a faint edge", () => {
  const low = bands([0, 34, 255]);
  const high = structuredClone(low);
  render(low, "structure", 0, 100);
  render(high, "structure", 100, 100);
  assert.deepEqual(rgb(low, 10), [249, 249, 245]);
  assert.deepEqual(rgb(low, 19), rgb(low, 10));
  assert.deepEqual(rgb(high, 19), [22, 53, 108]);
  assert.deepEqual(rgb(low, 39), rgb(high, 19));
});

test("contrast changes false colors and equal intensities map to equal colors", () => {
  const frame = bands([0, 80, 80, 255]);
  const alt = structuredClone(frame);
  render(frame, "luminance", 50, 100);
  render(alt, "luminance", 10, 100);
  assert.deepEqual(rgb(frame, 22), rgb(frame, 42));
  assert.notDeepEqual(rgb(frame, 22), rgb(alt, 22));
  assert.notDeepEqual(rgb(frame, 0), rgb(frame, 70));
});

test("weighted regions are deterministic and respect the requested palette size", () => {
  const a = bands([0, 0, 30, 255]);
  const b = structuredClone(a);
  for (const image of [a, b]) render(image, "regions", 2, 100);
  assert.ok(a.data.every((v, i) => v === b.data[i]));
  assert.deepEqual(rgb(a, 0), [10, 10, 10]);
  assert.deepEqual(rgb(a, 45), rgb(a, 0));
  assert.deepEqual(rgb(a, 72), [255, 255, 255]);
  const solid = bands([81]);
  render(solid, "regions", 12, 100);
  assert.deepEqual(rgb(solid, 0), [81, 81, 81]);
});

test("zero opacity preserves the original and 50 percent blends the pixels", () => {
  for (const [mode, value] of [["structure", 60], ["luminance", 70], ["regions", 2]]) {
    const src = bands([50, 70, 200]);
    const original = src.data.slice();
    render(src, mode, value, 0);
    assert.ok(original.every((v, i) => v === src.data[i]));
    const half = structuredClone(src);
    render(src, mode, value, 100);
    render(half, mode, value, 50);
    assert.ok(half.data.every((v, i) => Math.abs(v - (original[i] + src.data[i]) / 2) <= 1));
  }
});

test("bad effect parameters fail before processing", () => {
  for (const args of [["unknown", 2, 50], ["structure", 101, 90], ["regions", 1, 60],
    ["luminance", -1, 100], ["regions", 5.1, 100], ["structure", 20, NaN]]) {
    assert.throws(() => render(bands([0]), ...args), /參數/);
  }
});

test("the built-in still WebP has the expected dimensions", () => {
  const bytes = readFileSync(new URL("../static/pavilion.webp", import.meta.url));
  assert.deepEqual(inspect(Uint8Array.from(bytes).buffer), [1536, 1024]);
});

test("the header check rejects truncated or unsupported images and oversized JPEGs", () => {
  for (const size of [0, 3, 24, 300]) assert.throws(() => inspect(new ArrayBuffer(size)));
  const jpeg = new DataView(new ArrayBuffer(36));
  jpeg.setUint32(0, 0xffd8ffc2);
  jpeg.setUint16(4, 17);
  jpeg.setUint16(7, 4000);
  jpeg.setUint16(9, 4000);
  assert.deepEqual(inspect(jpeg.buffer), [4000, 4000]);
  jpeg.setUint16(7, 4001);
  assert.throws(() => inspect(jpeg.buffer), /1,600/);
});

test("animated PNG and WebP are refused before decoding", () => {
  const png = new DataView(new ArrayBuffer(61));
  [0x89504e47, 0x0d0a1a0a, 13, 0x49484452, 256, 192].forEach((n, i) => png.setUint32(i * 4, n));
  png.setUint32(37, 0x6163544c);
  assert.throws(() => inspect(png.buffer), /靜態/);
  const webp = new DataView(new ArrayBuffer(30));
  webp.setUint32(0, 0x52494646);
  webp.setUint32(4, 22, true);
  webp.setUint32(8, 0x57454250);
  webp.setUint32(12, 0x56503858);
  webp.setUint32(16, 10, true);
  webp.setUint8(20, 2);
  assert.throws(() => inspect(webp.buffer), /靜態/);
});

test("moving sliders during import and rendering prepares once and publishes only the latest frame",
  {timeout: 4000}, async t => {
    // Exercise the shared controller with a delayed response at each processing step.
    const nodes = new Map();
    function element(id) {
      if (!nodes.has(id)) nodes.set(id, {
        dataset: {}, style: {setProperty() {}}, addEventListener() {},
        querySelector: element, setAttribute() {},
      });
      return nodes.get(id);
    }
    const mode = element("structure");
    mode.dataset.mode = "structure";
    const decoded = [];
    const browser = {
      document: {
        createElement: element, getElementById: element, querySelector: element, addEventListener() {},
        querySelectorAll: selector => selector === "[data-mode]" ? [mode] : [],
      },
      window: {addEventListener() {}},
      ResizeObserver: class { observe() {} },
      Image: class { async decode() { decoded.push(this.src); } },
    };
    Object.assign(globalThis, browser);
    t.after(() => {
      for (const name in browser) delete globalThis[name];
      for (const url of decoded) URL.revokeObjectURL(url);
    });
    const preparing = Promise.withResolvers();
    const rendering = Promise.withResolvers();
    const finished = Promise.withResolvers();
    const requests = [];
    t.mock.method(globalThis, "fetch", async path => {
      if (path instanceof URL) return new Response("sample");
      requests.push(path);
      if (requests.length === 1 || path.includes("value=40")) {
        const wait = Promise.withResolvers();
        const stage = requests.length === 1 ? preparing : rendering;
        stage.resolve(wait.resolve);
        await wait.promise;
      }
      return new Response(path);
    });
    element("stage").setAttribute = (key, value) => {
      if (key === "aria-busy" && value === "false") finished.resolve();
    };
    await import("../static/studio.js");
    for (const [step, value] of [[preparing, 40], [rendering, 85]]) {
      const resume = await step.promise;
      element("value").valueAsNumber = value;
      element("value").oninput();
      assert.equal(element("download").disabled, true);
      resume();
    }
    await finished.promise;
    assert.deepEqual(requests, [
      "/api/prepare", "/api/render?mode=structure&value=40&opacity=94",
      "/api/render?mode=structure&value=85&opacity=94",
    ]);
    assert.equal(element("download").disabled, false);
    assert.equal(element("alert").hidden, true);
    assert.deepEqual(decoded, [element("original").src, element("processed").src]);
    const link = element("a");
    link.click = t.mock.fn();
    element("download").onclick();
    assert.equal(link.click.mock.callCount(), 1);
    assert.equal(link.href, element("processed").src);
    assert.equal(await resolveObjectURL(link.href).text(), requests.at(-1));
  });
