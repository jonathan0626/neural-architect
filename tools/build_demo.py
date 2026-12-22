"""Render the GitHub Pages workbench without the Python API or a JS bundler."""

from pathlib import Path
from shutil import copyfile

from jinja2 import Environment, FileSystemLoader, StrictUndefined

ROOT = Path(__file__).resolve().parents[1]
ASSETS = {
    "static": (
        "mark.svg",
        "pavilion.webp",
        "structure.webp",
        "regions.webp",
        "luminance.webp",
        "studio.css",
        "studio.js",
        "turbo.js",
    ),
    "demo": ("processor.js", "worker.js", "headers.mjs", "effects.mjs"),
}


def build(output: Path) -> None:
    templates = Environment(
        loader=FileSystemLoader(ROOT / "templates"),
        autoescape=True,
        undefined=StrictUndefined,
    )
    html = templates.get_template("index.html").render(browser=True)
    static = output / "static"
    static.mkdir(parents=True, exist_ok=True)
    for folder, names in ASSETS.items():
        for name in names:
            copyfile(ROOT / folder / name, static / name)
    (output / "index.html").write_text(html, encoding="utf-8")
    (output / ".nojekyll").touch()


if __name__ == "__main__":
    build(ROOT / "dist")
    print("Built dist/index.html")
