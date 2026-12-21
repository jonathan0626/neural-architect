import {inspect, maxBytes, maxSide} from "./headers.mjs";
import {render} from "./effects.mjs";

async function processImage(image, params) {
  // Only the normalized PNG produced here may exceed the upload byte cap.
  if (image.size > (params ? 12 * 1024 * 1024 : maxBytes)) throw new Error("圖片上限為 8 MiB。");
  const [w, h] = inspect(await image.arrayBuffer());
  if (params && Math.max(w, h) > maxSide) throw new Error("請重新匯入圖片。");
  const bitmap = await createImageBitmap(image, {imageOrientation: "from-image"});
  let canvas;
  try {
    const {width, height} = bitmap;
    if (!(width === w && height === h || width === h && height === w))
      throw new Error("圖片尺寸與檔頭不符。");
    const scale = Math.min(1, maxSide / Math.max(width, height));
    canvas = new OffscreenCanvas(Math.round(width * scale), Math.round(height * scale));
    const ctx = canvas.getContext("2d", {alpha: false, willReadFrequently: true});
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    if (params) {
      const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const keys = new URLSearchParams(params);
      render(pixels, keys.get("mode"), Number(keys.get("value")), Number(keys.get("opacity")));
      ctx.putImageData(pixels, 0, 0);
    }
  } finally {
    bitmap.close();
  }
  return canvas.convertToBlob({type: "image/png"});
}

self.onmessage = async ({data}) => {
  try {
    self.postMessage({png: await processImage(data.image, data.params)});
  } catch (error) {
    const message = error instanceof DOMException ? "無法解碼圖片，請確認檔案完整。" : error.message;
    self.postMessage({error: message});
  }
};
