"""Serve the local image workbench on loopback."""

from threading import BoundedSemaphore

from flask import Flask, Response, jsonify, render_template, request
from werkzeug.exceptions import HTTPException

from imaging import ImageError, decode, encode, render

app = Flask(__name__)
app.config["MAX_CONTENT_LENGTH"] = 8 * 1024 * 1024
workers = BoundedSemaphore(2)


@app.before_request
def local_only():
    # Only this page should initiate image requests to the loopback server.
    if request.host.split(":")[0] not in {"localhost", "127.0.0.1"}:
        return jsonify(error="僅供本機使用。"), 403
    if request.method == "POST" and request.headers.get("X-Workspace") != "architect":
        return jsonify(error="請從本機工作區操作。"), 403


@app.after_request
def headers(response):
    response.headers["Content-Security-Policy"] = (
        "default-src 'self'; img-src 'self' blob:; object-src 'none'; "
        "base-uri 'none'; frame-ancestors 'none'; form-action 'none'"
    )
    response.headers["X-Content-Type-Options"] = "nosniff"
    if request.path.startswith("/api/"):
        response.headers["Cache-Control"] = "no-store"
    return response


@app.errorhandler(HTTPException)
def invalid_request(error):
    message = "圖片上限為 8 MiB。" if error.code == 413 else "請求格式不正確。"
    return jsonify(error=message), error.code


@app.errorhandler(ImageError)
def invalid_image(error):
    return jsonify(error=str(error)), 400


@app.get("/")
def home():
    return render_template("index.html")


@app.post("/api/<operation>")
def process(operation):
    if operation not in {"prepare", "render"}:
        return jsonify(error="未知的操作。"), 404
    if request.mimetype != "application/octet-stream":
        return jsonify(error="請直接傳送圖片內容。"), 415
    if not workers.acquire(blocking=False):
        return jsonify(error="工作區忙碌中，請稍後再試。"), 503
    try:
        # A size-limited byte stream avoids disk-backed multipart uploads.
        image = decode(request.get_data(cache=False))
        if operation == "render":
            image = render(
                image,
                request.args.get("mode", ""),
                request.args.get("value", type=int),
                request.args.get("opacity", type=int),
            )
        return Response(encode(image), mimetype="image/png")
    finally:
        workers.release()


if __name__ == "__main__":
    app.run(host="127.0.0.1", port=5050, debug=False)
