import {transform} from "./processor.js";
import {colorScale} from "./turbo.js";

const $ = id => document.getElementById(id);
const modes = {
  structure: {control: "邊緣靈敏度", value: 64, opacity: 94,
    description: "沿著明暗交界描出建築輪廓，靈敏度越高，線條越細密。"},
  luminance: {control: "明暗對比", value: 50, opacity: 100},
  regions: {control: "色彩數量", value: 6, opacity: 100,
    description: "把相近的顏色合併成色塊，查看畫面中的主要配色與比例。"},
};
const defaults = structuredClone(modes);
const choices = [...document.querySelectorAll("[data-mode]")];
const views = [...document.querySelectorAll("button[data-view]")];
const stage = $("stage");
const art = stage.querySelector(".art");
const about = document.querySelector("dialog");
let mode = "structure";
let source;
let resultUrl;
let renderedSettings;
let pending;
let timer;
let revision = 0;
let running = false;

function feedback(id, message = "") {
  $(id).hidden = !message;
  $(id).textContent = message;
}

let sampleBlob;
async function sample() {
  if (!sampleBlob) {
    const response = await fetch(new URL("pavilion.webp", import.meta.url));
    if (!response.ok) throw new Error("無法取得範例，請重新載入頁面。");
    sampleBlob = await response.blob();
  }
  return sampleBlob;
}

function fit() {
  const ratio = $("original").naturalWidth / $("original").naturalHeight;
  if (!ratio) return;
  const width = Math.min(stage.clientWidth, stage.clientHeight * ratio);
  art.style.width = width + "px";
  art.style.height = width / ratio + "px";
}
new ResizeObserver(fit).observe(stage);
$("original").addEventListener("load", fit);

function split() {
  const value = $("compare").value;
  art.style.setProperty("--split", value + "%");
  $("compare").setAttribute("aria-valuetext", "原圖 " + value + "%，效果 " + (100 - value) + "%");
}

function setView(name) {
  stage.dataset.view = name;
  $("compare").disabled = name !== "split";
  for (const button of views) button.setAttribute("aria-pressed", button.dataset.view === name);
  $("hint").hidden = name !== "split" || Boolean(source && !source.sample);
}

function showControls() {
  for (const button of choices) button.setAttribute("aria-pressed", button.dataset.mode === mode);
  const settings = modes[mode];
  $("control").textContent = settings.control;
  $("legend").hidden = mode !== "luminance";
  $("description").hidden = mode === "luminance";
  if (mode === "luminance") {
    const strip = new ImageData(colorScale(settings.value), 256, 1);
    $("scale").getContext("2d").putImageData(strip, 0, 0);
  } else {
    $("description").textContent = settings.description;
  }
  $("value").min = mode === "regions" ? 2 : 0;
  $("value").max = mode === "regions" ? 12 : 100;
  for (const key of ["value", "opacity"]) {
    const input = $(key);
    input.value = settings[key];
    input.style.setProperty("--level", 100 * (input.value - input.min) / (input.max - input.min) + "%");
    $(key + "Out").value = input.value + (key === "value" && mode === "regions" ? " 色" : "%");
  }
}

function settingsKey() {
  const {value, opacity} = modes[mode];
  return new URLSearchParams({mode, value, opacity}).toString();
}

async function preload(data) {
  const image = new Image();
  image.src = URL.createObjectURL(data);
  try {
    await image.decode();
    return image;
  } catch (error) {
    URL.revokeObjectURL(image.src);
    throw error;
  }
}

// Serialize processing and skip superseded frames. The download always matches
// the last acknowledged settings, even when a large image is still decoding.
async function run() {
  timer = null;
  if (running) return;
  running = true;
  const task = revision;
  let prepared;
  let output;
  try {
    // Normalization belongs to the file selection, not the slider revision.
    // A replacement gets a fresh pending object, so it cannot reuse this blob.
    if (pending && !pending.blob) {
      const next = pending;
      const file = next.sample ? await sample() : next.file;
      if (next !== pending) return;
      next.blob = await transform(file);
      if (task !== revision) return;
    }
    const picture = pending || source;
    if (!picture) return;
    const params = settingsKey();
    const rendered = await transform(picture.blob, params);
    if (task !== revision) return;
    if (pending) {
      const {name, sample, blob} = picture;
      prepared = {name, sample, blob, image: await preload(blob)};
      if (task !== revision) return;
    }
    output = await preload(rendered);
    if (task !== revision) return;
    if (prepared) {
      if (source) URL.revokeObjectURL(source.image.src);
      source = prepared;
      pending = prepared = null;
      $("original").src = source.image.src;
      $("title").textContent = source.name;
      $("title").title = source.name;
      $("badge").hidden = !source.sample;
      $("restore").hidden = source.sample;
      $("dimensions").textContent = source.image.naturalWidth + " × " + source.image.naturalHeight + " px";
      $("compare").value = 53;
      split();
      setView("split");
    }
    if (resultUrl) URL.revokeObjectURL(resultUrl);
    resultUrl = output.src;
    renderedSettings = params;
    output = null;
    $("processed").src = resultUrl;
    $("processed").hidden = false;
    $("effect").textContent = choices.find(btn => btn.dataset.mode === mode).querySelector("b").textContent;
    $("download").disabled = false;
  } catch (error) {
    if (task === revision) {
      pending = null;
      $("download").disabled = !resultUrl || renderedSettings !== settingsKey();
      feedback("alert", error instanceof TypeError || error instanceof DOMException
        ? "處理中斷，請按重設或重新載入頁面。" : error.message);
    }
  } finally {
    if (prepared) URL.revokeObjectURL(prepared.image.src);
    if (output) URL.revokeObjectURL(output.src);
    running = false;
    if (task !== revision) {
      // Respect an outstanding debounce. If it already fired, drain the queue now.
      if (timer === null) run();
    } else {
      stage.setAttribute("aria-busy", "false");
      feedback("feedback");
    }
  }
}

function schedule(delay = 0) {
  revision++;
  clearTimeout(timer);
  $("download").disabled = true;
  stage.setAttribute("aria-busy", "true");
  feedback("alert");
  feedback("feedback", "處理中…");
  timer = setTimeout(run, delay);
}

function loadFile(file) {
  if (file?.size > 8 * 1024 * 1024) return feedback("alert", "圖片上限為 8 MiB。");
  pending = file ? {file, name: file.name, sample: false} : {name: "映池住宅", sample: true};
  schedule();
}

$("import").onclick = () => $("file").click();
$("file").onchange = () => {
  if ($("file").files.length) loadFile($("file").files[0]);
  $("file").value = "";
};
$("restore").onclick = () => loadFile();
$("helpButton").onclick = () => about.showModal();
$("compare").oninput = split;
for (const button of views) button.onclick = () => setView(button.dataset.view);
for (const button of choices) button.onclick = () => {
  mode = button.dataset.mode;
  if (stage.dataset.view === "before") setView("split");
  showControls();
  schedule();
};
for (const key of ["value", "opacity"]) {
  $(key).oninput = () => {
    modes[mode][key] = $(key).valueAsNumber;
    if (stage.dataset.view === "before") setView("split");
    showControls();
    schedule(160);
  };
}
$("resetButton").onclick = () => {
  Object.assign(modes, structuredClone(defaults));
  mode = "structure";
  $("compare").value = 53;
  split();
  showControls();
  setView("split");
  if (!source && !pending) loadFile();
  else schedule();
};
$("download").onclick = () => {
  if (!resultUrl || $("download").disabled) return;
  const link = document.createElement("a");
  link.href = resultUrl;
  link.download = "neural-architect-" + mode + ".png";
  link.click();
};

function expand(on) {
  stage.classList.toggle("expanded", on);
  $("zoom").title = on ? "縮小預覽" : "放大預覽";
  $("zoom").setAttribute("aria-label", $("zoom").title);
  $("zoom").querySelector("use").setAttribute("href", on ? "#cross" : "#expand");
  document.querySelector("header").inert = on;
  document.querySelector("aside").inert = on;
  document.querySelector(".toolbar").inert = on;
  document.querySelector(".caption").inert = on;
  document.body.classList.toggle("zoomed", on);
  $("zoom").focus({preventScroll:true});
}
$("zoom").onclick = () => expand(!stage.classList.contains("expanded"));
document.addEventListener("keydown", event => {
  if (event.key === "Escape" && stage.classList.contains("expanded")) expand(false);
});
window.addEventListener("dragover", event => {
  if (!event.dataTransfer.types.includes("Files")) return;
  event.preventDefault();
  stage.querySelector(".drop").hidden = !stage.contains(event.target);
});
window.addEventListener("dragleave", event => {
  if (!event.relatedTarget) stage.querySelector(".drop").hidden = true;
});
window.addEventListener("drop", event => {
  event.preventDefault();
  stage.querySelector(".drop").hidden = true;
  if (!stage.contains(event.target)) return;
  if (stage.classList.contains("expanded")) expand(false);
  if (event.dataTransfer.files.length !== 1) return feedback("alert", "請一次匯入一張圖片。");
  loadFile(event.dataTransfer.files[0]);
});
split();
showControls();
loadFile();
