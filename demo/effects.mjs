// All effects consume an opaque RGBA buffer. Only the RGB channels are changed.
function luminance(data) {
  const gray = new Uint8Array(data.length / 4);
  for (let i = 0; i < gray.length; i++) {
    const p = 4 * i;
    gray[i] = (77 * data[p] + 150 * data[p + 1] + 29 * data[p + 2] + 128) >> 8;
  }
  return gray;
}

function smooth(gray, width, height) {
  // Separable 5 × 5 binomial kernel. Replicate the border in both directions.
  const tmp = new Uint16Array(gray.length);
  for (let i = 0; i < gray.length; i++) {
    const left = i - i % width;
    const right = left + width - 1;
    tmp[i] = gray[Math.max(left, i - 2)] + gray[Math.min(right, i + 2)]
      + 4 * (gray[Math.max(left, i - 1)] + gray[Math.min(right, i + 1)]) + 6 * gray[i];
  }
  for (let i = 0; i < gray.length; i++) {
    const top = i % width;
    const bottom = top + (height - 1) * width;
    gray[i] = (tmp[Math.max(top, i - 2 * width)] + tmp[Math.min(bottom, i + 2 * width)]
      + 4 * (tmp[Math.max(top, i - width)] + tmp[Math.min(bottom, i + width)])
      + 6 * tmp[i] + 128) >> 8;
  }
}

function edges(gray, width, height, sensitivity) {
  smooth(gray, width, height);
  const size = gray.length;
  const magnitude = new Uint32Array(size);
  const normal = new Int16Array(size);
  const high = (164 - 1.5 * sensitivity) ** 2;
  const low = high * 0.16;
  // Sobel gradients and the closest of four directions for non-maximum suppression.
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const i = y * width + x;
      const top = i - width, bottom = i + width;
      const gx = gray[top + 1] + 2 * gray[i + 1] + gray[bottom + 1]
        - gray[top - 1] - 2 * gray[i - 1] - gray[bottom - 1];
      const gy = gray[bottom - 1] + 2 * gray[bottom] + gray[bottom + 1]
        - gray[top - 1] - 2 * gray[top] - gray[top + 1];
      magnitude[i] = gx * gx + gy * gy;
      normal[i] = Math.abs(gx) > 2.414 * Math.abs(gy) ? 1
        : Math.abs(gy) > 2.414 * Math.abs(gx) ? width : width + (gx * gy < 0 ? -1 : 1);
    }
  }
  // Hysteresis keeps a weak edge only when it connects to a strong one.
  const mask = new Uint8Array(size);
  const stack = new Uint32Array(size);
  let n = 0;
  for (let i = 0; i < size; i++) {
    const s = magnitude[i], step = normal[i];
    if (s < low || s <= magnitude[i - step] || s < magnitude[i + step]) continue;
    mask[i] = s >= high ? 2 : 1;
    if (mask[i] === 2) stack[n++] = i;
  }
  const neighbors = [-width - 1, -width, -width + 1, -1, 1, width - 1, width, width + 1];
  while (n) {
    const i = stack[--n];
    for (const offset of neighbors) {
      const j = i + offset;
      if (mask[j] !== 1) continue;
      mask[j] = 2;
      stack[n++] = j;
    }
  }
  return mask;
}

function linework({data, width, height}, value, alpha) {
  const mask = edges(luminance(data), width, height, value);
  const wide = Math.max(width, height) >= 1000;
  const ink = [22, 53, 108], paper = [249, 249, 245];
  for (let i = 0; i < mask.length; i++) {
    const stroke = mask[i] === 2 || wide && (
      mask[i - width] === 2 || mask[i + width] === 2 || mask[i - 1] === 2 || mask[i + 1] === 2);
    const color = stroke ? ink : paper;
    for (let c = 0; c < 3; c++) {
      const j = 4 * i + c;
      data[j] += (color[c] - data[j]) * alpha;
    }
  }
}

// A short interpolated ramp approximates the desktop edition's Turbo color map.
const ramp = [
  [48,18,59], [64,65,168], [70,107,227], [56,156,251], [28,209,205],
  [33,235,151], [97,252,108], [161,253,61], [204,237,52], [240,199,58],
  [254,159,43], [245,99,21], [218,55,6], [173,21,1], [122,4,3],
];

function falseColor({data}, value, alpha) {
  const gray = luminance(data);
  const gain = 0.5 + value / 100;
  for (let i = 0; i < gray.length; i++) {
    const level = Math.max(0, Math.min(255, (gray[i] - 128) * gain + 128)) / 255;
    const position = level * (ramp.length - 1);
    const a = Math.min(Math.floor(position), ramp.length - 2);
    for (let c = 0; c < 3; c++) {
      const color = ramp[a][c] + (ramp[a + 1][c] - ramp[a][c]) * (position - a);
      const j = i * 4 + c;
      data[j] += (color - data[j]) * alpha;
    }
  }
}

function code(data, i) {
  return ((data[i] >> 3) << 10) | ((data[i + 1] >> 3) << 5) | (data[i + 2] >> 3);
}

function regions({data}, count, alpha) {
  // Collapse similar colors to weighted bins before fitting, as in imaging.py.
  const bins = 32 ** 3;
  const weights = new Uint32Array(bins);
  const colors = new Float64Array(bins * 3);
  for (let i = 0; i < data.length; i += 4) {
    const bin = code(data, i);
    weights[bin]++;
    for (let c = 0; c < 3; c++) colors[bin * 3 + c] += data[i + c];
  }
  let first = 0;
  const used = [];
  for (let bin = 0; bin < bins; bin++) {
    if (!weights[bin]) continue;
    used.push(bin);
    if (weights[bin] > weights[first]) first = bin;
    for (let c = 0; c < 3; c++) colors[3 * bin + c] /= weights[bin];
  }
  function distance(bin, center) {
    const j = bin * 3;
    return (colors[j] - center[0]) ** 2 + (colors[j + 1] - center[1]) ** 2
      + (colors[j + 2] - center[2]) ** 2;
  }
  const closest = new Float64Array(bins).fill(Infinity);
  const centers = [];
  let next = first;
  while (centers.length < Math.min(count, used.length)) {
    const center = colors.slice(next * 3, next * 3 + 3);
    centers.push(center);
    let best = -1;
    for (const bin of used) {
      closest[bin] = Math.min(closest[bin], distance(bin, center));
      const score = closest[bin] * weights[bin];
      if (score > best) { next = bin; best = score; }
    }
  }
  const labels = new Int8Array(bins).fill(-1);
  for (let round = 0; round < 16; round++) {
    const sums = centers.map(() => [0, 0, 0, 0]);
    let changed = false;
    for (const bin of used) {
      let choice = 0, minimum = Infinity;
      for (let k = 0; k < centers.length; k++) {
        const d = distance(bin, centers[k]);
        if (d < minimum) { minimum = d; choice = k; }
      }
      if (choice !== labels[bin]) changed = true;
      labels[bin] = choice;
      const row = sums[choice];
      row[3] += weights[bin];
      for (let c = 0; c < 3; c++) row[c] += colors[3 * bin + c] * weights[bin];
    }
    if (!changed) break;
    sums.forEach((sum, k) => {
      if (sum[3]) for (let c = 0; c < 3; c++) centers[k][c] = sum[c] / sum[3];
    });
  }
  for (let i = 0; i < data.length; i += 4) {
    const color = centers[labels[code(data, i)]];
    for (let c = 0; c < 3; c++) data[i + c] += (color[c] - data[i + c]) * alpha;
  }
}

const modes = new Map([
  ["structure", [linework, 0, 100]],
  ["luminance", [falseColor, 0, 100]],
  ["regions", [regions, 2, 12]],
]);

export function render(pixels, mode, value, opacity) {
  const [effect, min, max] = modes.get(mode) || [];
  if (!effect || !Number.isInteger(value) || value < min || value > max ||
      !Number.isInteger(opacity) || opacity < 0 || opacity > 100)
    throw new Error("無效的效果參數。");
  if (opacity) effect(pixels, value, opacity / 100);
}
