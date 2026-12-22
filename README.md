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

False color represents brightness. A color region can span unrelated objects. The methods estimate neither scene depth nor object identity.

Use **效果強度** to blend the effect with the source. **下載 PNG** saves the entire processed image, independent of the divider position.

## Image handling

The [browser demo](demo/worker.js) uses a Web Worker and OffscreenCanvas. Its JavaScript edge detector and approximate Turbo palette can produce slightly different pixels from the local Python and OpenCV pipeline. For exact OpenCV output, run the app locally.


- Import one static JPEG, PNG or WebP up to 8 MiB and 16 megapixels. Dimensions must be 16–8,192 px with an aspect ratio up to 24:1.
- [The local server](app.py) reads bytes in memory. The browser keeps the current image until replacement or reload. The app writes no uploads to disk.
- [The image pipeline](imaging.py) applies EXIF orientation, flattens transparency onto white and limits the long side to 1,536 px. The local editor maps 16-bit grayscale PNGs from 0–65,535 to 0–255 before applying effects. Exports contain only the rendered 8-bit RGB pixels.
- Each request computes one effect. Color grouping clusters at most 32,768 occupied RGB bins with deterministic initialization.

## Tests

Build the browser version with `python tools/build_demo.py` and serve `dist/` over HTTP. The build only needs Jinja2, included with Flask. Use Node.js 22 or newer to test the browser algorithms.

```sh
python -m unittest discover -s tests -v
node --check static/studio.js
node --test tests/demo.test.mjs
```

The tests use synthetic images and the original pavilion illustration bundled with the app.
