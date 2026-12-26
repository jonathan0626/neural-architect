"""Deterministic image transformations. All arrays use RGB channel order."""

from io import BytesIO
from struct import error as StructError

import cv2
import numpy as np
from PIL import Image, ImageOps

MAX_SIDE = 1536
MAX_PIXELS = 16_000_000
FORMATS = ("PNG", "JPEG", "WEBP")


class ImageError(ValueError):
    """A validation error that can be shown in the workspace."""


def _prepare_png(image: Image.Image) -> Image.Image:
    """Resolve exact transparency keys before interpolation changes the samples."""
    if image.mode == "I;16":
        # Pillow's direct RGB conversion clips values above 255. Round the full
        # 16-bit range with a small lookup table, not a full-size float array.
        levels = ((np.arange(65536, dtype=np.uint32) + 128) // 257).astype(np.uint8)
        key = image.info.get("transparency")
        if isinstance(key, int) and 0 <= key < len(levels):
            levels[key] = 255
        gray = Image.fromarray(levels[np.asarray(image)])
        if "exif" in image.info:
            gray.info["exif"] = image.info["exif"]
        return gray
    if max(image.size) <= MAX_SIDE:
        return image
    if "transparency" in image.info:
        # Pillow resizes RGBA using premultiplied alpha, so hidden colors
        # cannot bleed into visible pixels at the boundary.
        return image.convert("RGBA")
    # Pillow forces nearest-neighbor for 1 and P, even with LANCZOS selected.
    # Filter actual intensities and colors, never the bit or palette indices.
    if image.mode in ("1", "P"):
        return image.convert("L" if image.mode == "1" else "RGB")
    return image


def decode(data: bytes) -> np.ndarray:
    """Bound image dimensions before decoding, then normalize orientation and alpha."""
    try:
        with Image.open(BytesIO(data), formats=FORMATS) as source:
            w, h = source.size
            if w * h > MAX_PIXELS or max(w, h) > 8192:
                raise ImageError("圖片上限為 1,600 萬像素，單邊不得超過 8,192 px。")
            if min(w, h) < 16 or max(w, h) > min(w, h) * 24:
                raise ImageError("圖片短邊至少 16 px，長寬比不得超過 24:1。")
            if getattr(source, "is_animated", False):
                raise ImageError("請使用單張靜態圖片。")
            if source.format == "PNG":
                source.verify()
        with Image.open(BytesIO(data), formats=FORMATS) as image:
            if image.format == "PNG":
                image = _prepare_png(image)
            image.thumbnail((MAX_SIDE, MAX_SIDE), Image.Resampling.LANCZOS)
            image = ImageOps.exif_transpose(image)
            if image.has_transparency_data:
                white = Image.new("RGBA", image.size, "white")
                image = Image.alpha_composite(white, image.convert("RGBA"))
            return np.asarray(image.convert("RGB"))
    except ImageError:
        raise
    except (
        OSError,
        EOFError,
        ValueError,
        SyntaxError,
        StructError,
        Image.DecompressionBombError,
    ) as exc:
        raise ImageError("無法讀取圖片，請確認 PNG、JPEG 或 WebP 檔案完整。") from exc


def encode(image: np.ndarray) -> bytes:
    """Write only the processed pixels, with no metadata or original filename."""
    stream = BytesIO()
    Image.fromarray(image).save(stream, "PNG", compress_level=2)
    return stream.getvalue()


def linework(rgb, sensitivity):
    gray = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY)
    blurred = cv2.GaussianBlur(gray, (5, 5), 0)
    upper = 164 - sensitivity * 1.5
    edges = cv2.Canny(blurred, upper * 0.4, upper, L2gradient=True)
    if max(gray.shape) >= 1000:
        edges = cv2.dilate(edges, cv2.getStructuringElement(cv2.MORPH_CROSS, (3, 3)))
    output = np.full_like(rgb, (249, 249, 245))
    output[edges != 0] = (22, 53, 108)
    return cv2.GaussianBlur(output, (3, 3), 0.55)


def _turbo_scales():
    """Precompute all 101 RGB palettes in 76 KiB instead of scaling whole frames."""
    gray = np.arange(256, dtype=np.float32) - 128
    gain = (0.5 + np.arange(101) / 100).astype(np.float32)
    values = np.clip(gray * gain[:, None] + 128, 0, 255)
    mapped = cv2.applyColorMap(values.astype(np.uint8), cv2.COLORMAP_TURBO)
    # OpenCV's custom palettes are continuous 256 x 1 images, copied as-is.
    return cv2.cvtColor(mapped, cv2.COLOR_BGR2RGB).reshape(101, 256, 1, 3)


_TURBO_SCALES = _turbo_scales()


def luminance(rgb, contrast):
    gray = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY)
    return cv2.applyColorMap(gray, _TURBO_SCALES[contrast])


def color_regions(rgb, count):
    """Run weighted k-means over at most 32³ occupied bins, never pixels × K."""
    pixels = rgb.reshape(-1, 3)
    r, g, b = (pixels >> 3).astype(np.uint16).T
    codes = (r << 10) | (g << 5) | b
    sizes = np.bincount(codes, minlength=32768)
    occupied = sizes.nonzero()[0]
    weights = sizes[occupied]
    colors = np.column_stack(
        [
            np.bincount(codes, weights=channel)[occupied] / weights
            for channel in pixels.T
        ]
    )

    def distance(center):
        delta = colors - center
        return np.einsum("ij,ij->i", delta, delta)

    # Choose a frequent first color, then favor distant, well-represented bins.
    centers = [colors[weights.argmax()]]
    closest = distance(centers[0])
    while len(centers) < min(count, len(colors)):
        center = colors[(closest * weights).argmax()]
        centers.append(center)
        closest = np.minimum(closest, distance(center))

    previous = None
    for _ in range(16):
        labels = np.argmin([distance(c) for c in centers], axis=0)
        if np.array_equal(labels, previous):
            break
        previous = labels
        for i in range(len(centers)):
            members = labels == i
            if members.any():
                centers[i] = np.average(
                    colors[members], axis=0, weights=weights[members]
                )
    lookup = np.zeros((32768, 3), np.uint8)
    lookup[occupied] = np.rint(np.asarray(centers)[labels]).astype(np.uint8)
    return lookup[codes].reshape(rgb.shape)


MODES = {
    "structure": (linework, 0, 100),
    "luminance": (luminance, 0, 100),
    "regions": (color_regions, 2, 12),
}


def render(image: np.ndarray, mode: str, value: int | None, opacity: int | None):
    if mode not in MODES:
        raise ImageError("請選擇處理方式。")
    transform, low, high = MODES[mode]
    if value is None or not low <= value <= high:
        raise ImageError("參數超出範圍。")
    if opacity is None or not 0 <= opacity <= 100:
        raise ImageError("不透明度應介於 0 與 100。")
    if not opacity:
        return image
    result = transform(image, value)
    if opacity == 100:
        return result
    alpha = opacity / 100
    return cv2.addWeighted(result, alpha, image, 1 - alpha, 0)
