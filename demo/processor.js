// The shared UI serializes jobs. Reuse one worker until it fails or times out.
let worker;

export function transform(image, params) {
  if (!window.Worker || !window.OffscreenCanvas || !window.createImageBitmap) {
    throw new Error("此瀏覽器不支援背景影像處理，請改用新版瀏覽器。");
  }
  worker ??= new Worker(new URL("worker.js", import.meta.url), {type: "module"});
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => stop("處理逾時，請改用較小的圖片。"), 30000);
    function stop(message) {
      clearTimeout(timeout);
      worker.terminate();
      worker = null;
      reject(new Error(message));
    }
    worker.onerror = () => stop("無法啟動影像處理，請重新載入頁面。");
    worker.onmessageerror = () => stop("無法讀取處理結果，請重新匯入圖片。");
    worker.onmessage = ({data}) => {
      clearTimeout(timeout);
      if (data.error) reject(new Error(data.error));
      else resolve(data.png);
    };
    worker.postMessage({image, params});
  });
}
