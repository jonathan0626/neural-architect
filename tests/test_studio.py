import shutil
import subprocess
import unittest
from io import BytesIO
from pathlib import Path
from unittest.mock import patch

import cv2
import numpy as np
from PIL import Image

from app import app
from imaging import MAX_SIDE, decode, encode, render


def save(image, fmt="PNG", **options):
    buffer = BytesIO()
    image.save(buffer, fmt, **options)
    return buffer.getvalue()


def swatches():
    image = np.zeros((32, 64, 3), np.uint8)
    image[:, 16:32] = (45, 105, 154)
    image[:, 32:48] = (231, 123, 23)
    image[:, 48:] = (255, 255, 255)
    return image


class TransformTests(unittest.TestCase):
    def test_edges_follow_vertical_boundaries(self):
        lines = render(swatches(), "structure", 75, 100)
        self.assertTrue(np.all(lines[:, 4] > 240))
        for x in (16, 32, 48):
            self.assertLess(lines[:, x - 2 : x + 2, 0].min(), 140)

    def test_false_color_changes_with_luminance_and_contrast(self):
        image = swatches()
        vivid = render(image, "luminance", 75, 100)
        self.assertFalse(np.array_equal(vivid, render(image, "luminance", 5, 100)))
        self.assertEqual(len(np.unique(vivid[0], axis=0)), 4)
        np.testing.assert_array_equal(vivid[0], vivid[-1])

    def test_false_color_matches_opencv_for_every_gray_level_and_contrast(self):
        levels = np.arange(256, dtype=np.uint8).reshape(16, 16)
        image = cv2.cvtColor(levels, cv2.COLOR_GRAY2RGB)
        for contrast in range(101):
            with self.subTest(contrast=contrast):
                gain = 0.5 + contrast / 100
                values = np.clip((levels.astype(np.float32) - 128) * gain + 128, 0, 255)
                expected = cv2.applyColorMap(values.astype(np.uint8), cv2.COLORMAP_TURBO)
                np.testing.assert_array_equal(
                    render(image, "luminance", contrast, 100),
                    cv2.cvtColor(expected, cv2.COLOR_BGR2RGB),
                )

    @unittest.skipUnless(shutil.which("node"), "Node.js required for the browser engine")
    def test_browser_false_color_matches_opencv_at_all_contrast_settings(self):
        # A full gray ramp exercises every Turbo entry. The remaining colors
        # also exercise RGB-to-gray rounding near lookup boundaries.
        rgba = np.random.default_rng(0).integers(0, 256, (16, 256, 4), dtype=np.uint8)
        rgba[0, :, :3] = np.arange(256, dtype=np.uint8)[:, None]
        rgba[:, :, 3] = 255
        script = """
            import {readFileSync} from "node:fs";
            import {render} from "./demo/effects.mjs";
            const original = readFileSync(0);
            for (let contrast = 0; contrast <= 100; contrast++) {
              const data = new Uint8ClampedArray(original);
              render({data, width: 256, height: 16}, "luminance", contrast, 100);
              process.stdout.write(data);
            }
        """
        result = subprocess.run(
            ["node", "--input-type=module", "-e", script],
            cwd=Path(__file__).resolve().parents[1],
            input=rgba.tobytes(),
            stdout=subprocess.PIPE,
            check=True,
            timeout=15,
        )
        frames = np.frombuffer(result.stdout, dtype=np.uint8).reshape(101, *rgba.shape)
        for contrast, frame in enumerate(frames):
            with self.subTest(contrast=contrast):
                expected = render(rgba[:, :, :3], "luminance", contrast, 100)
                np.testing.assert_array_equal(frame[:, :, :3], expected)
                self.assertTrue((frame[:, :, 3] == 255).all())

    def test_regions_use_a_bounded_reproducible_palette(self):
        image = swatches()
        reduced = render(image, "regions", 2, 100)
        self.assertEqual(len(np.unique(reduced[0], axis=0)), 2)
        np.testing.assert_array_equal(reduced, render(image, "regions", 2, 100))
        np.testing.assert_array_equal(image, render(image, "regions", 12, 100))

    def test_solid_color_never_creates_extra_clusters(self):
        image = np.full((64, 64, 3), (119, 213, 9), np.uint8)
        np.testing.assert_array_equal(image, render(image, "regions", 8, 100))

    def test_opacity_blends_against_source_without_mutating_it(self):
        image = swatches()
        for mode, value in (("structure", 70), ("luminance", 30), ("regions", 2)):
            with self.subTest(mode=mode):
                original = render(image, mode, value, 0)
                blended = render(image, mode, value, 50)
                full = render(image, mode, value, 100)
                np.testing.assert_array_equal(original, swatches())
                np.testing.assert_allclose(
                    blended, (full + image.astype(float)) / 2, atol=0.5
                )
                np.testing.assert_array_equal(image, swatches())


class StudioTests(unittest.TestCase):
    def setUp(self):
        self.client = app.test_client()

    def send(self, data, path="prepare", **kwargs):
        return self.client.post(
            "/api/" + path,
            data=data,
            content_type="application/octet-stream",
            headers={"X-Workspace": "architect"},
            **kwargs,
        )

    def test_sample_is_ready_to_render(self):
        page = self.client.get("/")
        self.assertIn(b"Neural Architect", page.data)
        self.assertNotIn(b"https://", page.data)
        source = Path(app.static_folder, "pavilion.webp").read_bytes()
        prepared = self.send(source)
        response = self.send(prepared.data, "render?mode=structure&value=64&opacity=94")
        for result in (prepared, response):
            self.assertEqual(result.status_code, 200)
            self.assertEqual(result.mimetype, "image/png")
            self.assertTrue(result.cache_control.no_store)
            self.assertEqual(decode(result.data).shape, (1024, 1536, 3))
        self.assertNotEqual(prepared.data, response.data)

    def test_exif_orientation_is_applied_once_and_metadata_removed(self):
        photo = Image.new("RGB", (2400, 1200), "blue")
        tags = Image.Exif()
        tags[274] = 6
        tags[315] = "Example author"
        result = self.send(save(photo, "JPEG", exif=tags))
        self.assertEqual(result.status_code, 200)
        with Image.open(BytesIO(result.data)) as decoded:
            self.assertEqual(decoded.size, (MAX_SIDE // 2, MAX_SIDE))
            self.assertFalse(decoded.getexif())

    def test_alpha_becomes_white(self):
        response = self.send(save(Image.new("RGBA", (24, 24), (255, 0, 0, 0))))
        self.assertTrue((decode(response.data) == 255).all())

    def test_reduced_palette_and_bilevel_pngs_preserve_fine_detail(self):
        # A 2:1 reduction using nearest-neighbor samples only one checker color.
        checks = np.tile(np.array([[0, 1], [1, 0]], dtype=np.uint8), (64, MAX_SIDE))
        indexed = Image.fromarray(checks)
        indexed.putpalette([255, 32, 0, 0, 64, 255])
        bilevel = Image.fromarray(checks * 255).convert("1")
        for image in (indexed, bilevel):
            with self.subTest(mode=image.mode):
                prepared = self.send(save(image))
                self.assertEqual(prepared.status_code, 200)
                expected = decode(save(image.convert("RGB")))
                np.testing.assert_array_equal(decode(prepared.data), expected)

    def test_palette_alpha_matches_explicit_rgba_before_and_after_resizing(self):
        for width in (256, 2 * MAX_SIDE):
            with self.subTest(width=width):
                indexed = Image.new("P", (width, 128))
                indexed.putpalette([255, 0, 0, 0, 0, 255])
                indexed.paste(1, (width // 2, 0, width, 128))
                indexed.info["transparency"] = bytes([0, 128])
                expected = decode(save(indexed.convert("RGBA")))
                actual = decode(save(indexed))
                np.testing.assert_array_equal(actual, expected)
                self.assertTrue((actual[:, 0] == 255).all())
                self.assertTrue((actual[:, -1] == [127, 127, 255]).all())

    def test_full_gray16_range_matches_8_bit_through_the_workbench(self):
        ramp = np.arange(65536, dtype=np.uint16).reshape(256, 256)
        expected = np.rint(ramp / 257).astype(np.uint8)
        prepared = self.send(save(Image.fromarray(ramp)))
        reference = self.send(save(Image.fromarray(expected)))
        self.assertEqual(prepared.status_code, 200)
        np.testing.assert_array_equal(
            decode(prepared.data), np.repeat(expected[:, :, None], 3, axis=2)
        )
        for mode, value in (("structure", 75), ("luminance", 50), ("regions", 6)):
            with self.subTest(mode=mode):
                endpoint = f"render?mode={mode}&value={value}&opacity=100"
                result = self.send(prepared.data, endpoint)
                self.assertEqual(result.status_code, 200)
                self.assertEqual(result.data, self.send(reference.data, endpoint).data)

    def test_gray16_transparency_matches_the_exact_sample_before_rounding(self):
        tags = Image.Exif()
        tags[274] = 6
        tags[315] = "Example author"
        for key in (1, 32768, 65278):
            with self.subTest(key=key):
                pixels = np.full((16, 32), key + 1, np.uint16)
                pixels[:, :16] = key
                data = save(Image.fromarray(pixels), transparency=key, exif=tags)
                result = self.send(data)
                self.assertEqual(result.status_code, 200)
                with Image.open(BytesIO(result.data)) as image:
                    self.assertEqual(image.size, (16, 32))
                    self.assertFalse(image.getexif())
                    self.assertEqual(image.getpixel((0, 0)), (255, 255, 255))
                    gray = round((key + 1) / 257)
                    self.assertEqual(image.getpixel((0, 31)), (gray, gray, gray))

    def test_resizing_keyed_transparency_cannot_create_false_edges(self):
        for mode, key, white in (
            ("L", 0, 255),
            ("RGB", (255, 0, 0), (255, 255, 255)),
            ("I;16", 32768, 65535),
        ):
            with self.subTest(mode=mode):
                image = Image.new(mode, (2 * MAX_SIDE, 128), key)
                image.paste(white, (MAX_SIDE, 0, 2 * MAX_SIDE, 128))
                result = self.send(save(image, transparency=key))
                self.assertEqual(result.status_code, 200)
                rgb = decode(result.data)
                self.assertEqual(rgb.shape, (64, MAX_SIDE, 3))
                self.assertTrue((rgb == 255).all())

    def test_bad_files_and_animations_fail_cleanly(self):
        frame = Image.new("RGB", (32, 32), "red")
        animation = save(
            frame, save_all=True, append_images=[Image.new("RGB", frame.size)]
        )
        for data in (b"", b"bad file", save(frame, "GIF"), save(frame)[:49], animation):
            with self.subTest(size=len(data)):
                result = self.send(data)
                self.assertEqual(result.status_code, 400)
                self.assertTrue(result.json["error"])

    def test_dimensions_are_checked_before_resizing(self):
        for size in [(15, 40), (8193, 360), (800, 30), (4001, 4000)]:
            source = save(Image.new("1", size))
            with (
                self.subTest(size=size),
                patch.object(Image.Image, "thumbnail") as resize,
            ):
                self.assertEqual(self.send(source).status_code, 400)
                resize.assert_not_called()

    def test_over_limit_body_never_reaches_decoder(self):
        with patch("app.decode") as decoder:
            result = self.send(b"0" * (app.config["MAX_CONTENT_LENGTH"] + 1))
        self.assertEqual(result.status_code, 413)
        self.assertTrue(result.is_json)
        decoder.assert_not_called()

    def test_missing_and_invalid_options_are_rejected(self):
        image = encode(swatches())
        for options in [
            "mode=regions&value=1&opacity=75",
            "mode=other&value=2&opacity=50",
            "mode=structure&opacity=10",
            "mode=luminance&value=no&opacity=20",
            "mode=regions&value=6&opacity=101",
        ]:
            with self.subTest(options=options):
                result = self.send(image, "render?" + options)
                self.assertEqual(result.status_code, 400)
                self.assertTrue(result.is_json)

    def test_requests_are_limited_to_the_local_workspace(self):
        self.assertEqual(
            self.client.get("/", base_url="http://example.invalid").status_code, 403
        )
        self.assertEqual(
            self.client.post("/api/prepare", data=b"file").status_code, 403
        )
        unsupported = self.client.post(
            "/api/prepare", headers={"X-Workspace": "architect"}, data={}
        )
        self.assertEqual(unsupported.status_code, 415)


if __name__ == "__main__":
    unittest.main()
