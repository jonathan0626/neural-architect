// Only the Flask build uses this module. The static build has its own worker adapter.
export async function transform(image, params) {
  const path = params ? "render?" + params : "prepare";
  const response = await fetch("/api/" + path, {
    method: "POST", body: image,
    headers: {"Content-Type": "application/octet-stream", "X-Workspace": "architect"},
    signal: AbortSignal.timeout(30000),
  });
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new Error(data.error || "無法處理這張圖片。");
  }
  return response.blob();
}
