<picture>
  <source media="(max-width: 640px)" srcset="./docs/images/cover-mobile.webp">
  <img src="./docs/images/cover.webp" width="100%" alt="Neural Architect · OpenCV Image Lab">
</picture>

<p align="center">
  <a href="https://jonathan0626.github.io/neural-architect/"><img src="./docs/images/demo.svg" width="232" alt="Open the Neural Architect image editor"></a>
  <br>
  <sub>The live demo processes images in your browser. Your files stay on your device.</sub>
</p>

Trace edges, map brightness and group colors in an architectural photograph. Drag the divider across the sample courtyard or import your own image, then export the result as a PNG.

<p align="center">
  <a href="#run-locally">Quick start</a> &nbsp;·&nbsp;
  <a href="./docs/desktop.webp">Desktop</a> &nbsp;·&nbsp;
  <a href="./docs/mobile.webp">Mobile</a> &nbsp;·&nbsp;
  <a href="https://github.com/jonathan0626/neural-architect/archive/refs/heads/main.zip">Download ZIP</a>
</p>

<picture>
  <source media="(max-width: 640px)" srcset="./docs/mobile.webp">
  <img src="./docs/desktop.webp" width="100%" alt="A courtyard illustration and its Canny linework, with a draggable divider, effect controls and PNG export">
</picture>

## Run locally

Use Python 3.12. Create a virtual environment with `python -m venv .venv` and activate it with `source .venv/bin/activate` or `.\.venv\Scripts\Activate.ps1` in PowerShell.

```sh
python -m pip install --only-binary=:all: -r requirements.txt
python app.py
```

Open [127.0.0.1:5050](http://127.0.0.1:5050). The interface is in Traditional Chinese. After installation, all processing and assets work offline.

## Three ways to read a photograph

| Tool | What it shows | Control |
| --- | --- | --- |
| 結構線稿 | Canny edges on a light background | Increase sensitivity to pick up finer details |
| 亮度假彩 | Grayscale intensity mapped through OpenCV’s Turbo palette | Adjust contrast before mapping |
| 色彩分區 | Similar colors grouped with weighted k-means | Choose 2–12 target colors |

In **亮度假彩**, the scale maps the original grayscale intensity (0–255) to its color at full strength. It updates as you change contrast. A color region can span unrelated objects. The methods estimate neither scene depth nor object identity.

Use **效果強度** to blend the effect with the source. **下載 PNG** saves the entire processed image, independent of the divider position.

## Image handling

The [browser demo](demo/worker.js) uses a Web Worker and OffscreenCanvas. We sampled the [Turbo scale](static/turbo.js) by passing all 256 gray levels through OpenCV 4.14’s `cv2.applyColorMap` with `COLORMAP_TURBO` and converting BGR to RGB. At full strength, identical RGB inputs produce matching false colors in both editors. Decoding, resizing, edge detection and partial blending can still differ between engines.

- Import one static JPEG, PNG or WebP up to 8 MiB and 16 megapixels. Dimensions must be 16–8,192 px with an aspect ratio up to 24:1.
- [The local server](app.py) reads bytes in memory. The browser keeps the current image until replacement or reload. The app writes no uploads to disk.
- [The image pipeline](imaging.py) applies EXIF orientation, flattens transparency onto white and limits the long side to 1,536 px. Exports contain only the rendered 8-bit RGB pixels.
- The local editor expands bilevel and indexed PNGs before downsampling to preserve fine patterns. It maps 16-bit grayscale PNGs from 0–65,535 to 0–255 before applying effects.
- Each request computes one effect. Color grouping clusters at most 32,768 occupied RGB bins with deterministic initialization.
- The local editor precomputes a 256-color RGB palette for each contrast setting. Adjusting false color needs only a grayscale conversion and a lookup, with no full-frame floating-point buffer.

## Tests

Build the browser version with `python tools/build_demo.py` and serve `dist/` over HTTP. The build only needs Jinja2, included with Flask. Use Node.js 22 or newer to test the browser algorithms.

```sh
python -m unittest discover -s tests -v
node --check static/studio.js
node --test tests/demo.test.mjs
```

The tests use synthetic images and the bundled pavilion illustration. With Node.js on your path, the Python suite also compares the browser’s false colors with OpenCV across all 101 contrast settings.
