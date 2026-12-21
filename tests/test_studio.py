import unittest
from io import BytesIO
from pathlib import Path
from unittest.mock import patch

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
