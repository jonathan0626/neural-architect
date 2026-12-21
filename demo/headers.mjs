// Check dimensions in the container before asking the browser to allocate pixels.
// The browser decoder still validates the encoded image itself.
const invalid = "無法讀取圖片，請使用完整的 JPEG、PNG 或 WebP 圖片。";
const animated = "請使用單張靜態圖片。";
export const maxBytes = 8 * 1024 * 1024;
export const maxSide = 1536;

function dimensions(w, h) {
  if (w * h > 16000000 || Math.max(w, h) > 8192)
    throw new Error("圖片上限為 1,600 萬像素，單邊不得超過 8,192 px。");
  if (Math.min(w, h) < 16 || Math.max(w, h) > Math.min(w, h) * 24)
    throw new Error("圖片短邊至少 16 px，長寬比不得超過 24:1。");
  return [w, h];
}

function png(data) {
  if (data.getUint32(8) !== 13 || data.getUint32(12) !== 0x49484452) throw new Error(invalid);
  const size = dimensions(data.getUint32(16), data.getUint32(20));
  let pixels = false;
  for (let i = 33; i + 12 <= data.byteLength;) {
    const length = data.getUint32(i);
    const type = data.getUint32(i + 4);
    i += length + 12;
    if (i > data.byteLength) break;
    if (type === 0x6163544c) throw new Error(animated); // acTL
    if (type === 0x49444154) pixels = true; // IDAT
    if (type === 0x49454e44 && !length && pixels) return size; // IEND
  }
  throw new Error(invalid);
}

function jpeg(data) {
  let i = 2;
  while (i + 4 <= data.byteLength && data.getUint8(i) === 0xff) {
    while (i < data.byteLength && data.getUint8(i) === 0xff) i++;
    if (i + 3 > data.byteLength) break;
    const marker = data.getUint8(i++);
    const length = data.getUint16(i);
    if (length < 2 || i + length > data.byteLength || marker === 0xda) break;
    if ([0xc0, 0xc1, 0xc2].includes(marker) && length >= 8)
      return dimensions(data.getUint16(i + 5), data.getUint16(i + 3));
    i += length;
  }
  throw new Error(invalid);
}

function webp(data) {
  if (data.getUint32(4, true) + 8 !== data.byteLength) throw new Error(invalid);
  let size;
  for (let i = 12; i + 8 <= data.byteLength;) {
    const type = data.getUint32(i);
    const n = data.getUint32(i + 4, true);
    const start = i + 8;
    if (start + n > data.byteLength) throw new Error(invalid);
    if (type === 0x56503858 && n === 10) { // VP8X canvas
      if (data.getUint8(start) & 2) throw new Error(animated);
      const uint24 = pos => data.getUint16(pos, true) + (data.getUint8(pos + 2) << 16);
      size = dimensions(uint24(start + 4) + 1, uint24(start + 7) + 1);
    }
    if (type === 0x414e494d || type === 0x414e4d46) throw new Error(animated);
    let frame;
    if (type === 0x56503820 && n >= 10) { // VP8
      frame = dimensions(data.getUint16(start + 6, true) & 16383, data.getUint16(start + 8, true) & 16383);
    } else if (type === 0x5650384c && n >= 5) { // VP8L
      const bits = data.getUint32(start + 1, true);
      frame = dimensions(1 + (bits & 16383), 1 + ((bits >> 14) & 16383));
    }
    if (frame) {
      if (size && (size[0] !== frame[0] || size[1] !== frame[1])) throw new Error(invalid);
      return frame;
    }
    i = start + n + (n & 1);
  }
  throw new Error(invalid);
}

export function inspect(buffer) {
  const data = new DataView(buffer);
  if (data.byteLength < 24) throw new Error(invalid);
  if (data.getUint32(0) === 0x89504e47 && data.getUint32(4) === 0x0d0a1a0a) return png(data);
  if (data.getUint16(0) === 0xffd8) return jpeg(data);
  if (data.getUint32(0) === 0x52494646 && data.getUint32(8) === 0x57454250) return webp(data);
  throw new Error(invalid);
}
