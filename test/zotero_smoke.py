#!/usr/bin/env python3
"""Run the packaged add-on in Zotero on a disposable Xvfb display and profile."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import secrets
import re
import select
import socket
import subprocess
from struct import pack
import sys
import tempfile
import time
from urllib.error import HTTPError
from urllib.request import ProxyHandler, Request, build_opener
from zipfile import ZIP_DEFLATED, ZipFile
from zlib import compress, crc32

ROOT = Path(__file__).resolve().parents[1]
DRIVER_ID = "papertandem-smoke@zotero.local"
ADDON_ID = "papertandem@zotero.local"
def sample_figure():
    width, height = 430, 116

    def chunk(kind, body):
        return pack(">I", len(body)) + kind + body + pack(">I", crc32(kind + body))

    rows = []
    for y in range(height):
        row = bytearray([0])
        for x in range(width):
            if x < 218:
                color = (47, 107, 138)
            else:
                color = (64, 140, 161)
            if 36 <= y <= 80 and 32 <= x <= 390 and (x + 26) % 100 < 63:
                color = (232, 241, 238)
            if 53 <= y <= 65 and 32 <= x <= 390 and (x + 26) % 100 == 77:
                color = (250, 241, 218)
            row.extend(color)
        rows.append(row)
    return (b"\x89PNG\r\n\x1a\n" +
            chunk(b"IHDR", pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)) +
            chunk(b"IDAT", compress(b"".join(rows))) + chunk(b"IEND", b""))



def write_json(path, data):
    path.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")


def await_result(path, timeout=40):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if path.exists():
            return json.loads(path.read_text(encoding="utf-8"))
        time.sleep(0.12)
    raise RuntimeError(f"Timed out waiting for {path.name}")


def start_display():
    read, write = os.pipe()
    with os.fdopen(read) as stream:
        try:
            process = subprocess.Popen(
                ["Xvfb", "-displayfd", str(write), "-screen", "0", "1440x1000x24", "-ac", "-nolisten", "tcp"],
                pass_fds=(write,), stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
            )
        finally:
            os.close(write)
        try:
            if not select.select([stream], [], [], 10)[0]:
                raise RuntimeError("Xvfb did not start")
            number = stream.readline().strip()
            if not number.isdigit():
                raise RuntimeError("Xvfb did not provide a display number")
            return process, ":" + number
        except BaseException:
            terminate(process)
            raise


def terminate(process):
    if process.poll() is None:
        process.terminate()
        try:
            process.wait(timeout=6)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait()


def local_port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def make_pdf(path):
    first_col = "BT /F1 13 Tf 1 0 0 1 72 680 Tm (The method works offline. The output stays local.) Tj ET"
    stream = ("""BT /F1 24 Tf 1 0 0 1 72 730 Tm (PaperTandem sample study) Tj ET
""" + first_col + """
BT /F1 13 Tf 1 0 0 1 350 650 Tm (The method works offline.) Tj ET
BT /F1 13 Tf 1 0 0 1 72 645 Tm (Formula: f(x) = x + 1.) Tj ET
0.19 0.42 0.54 rg 72 460 215 112 re f 0.25 0.55 0.63 rg 277 460 215 112 re f
0 g BT /F1 12 Tf 1 0 0 1 72 425 Tm (Figure 1. Local processing.) Tj ET""").encode()
    objects = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
        b"<< /Length " + str(len(stream)).encode() + b" >>\nstream\n" + stream + b"\nendstream",
    ]
    pdf = bytearray(b"%PDF-1.4\n")
    offsets = [0]
    for index, item in enumerate(objects, 1):
        offsets.append(len(pdf))
        pdf.extend(f"{index} 0 obj\n".encode() + item + b"\nendobj\n")
    xref = len(pdf)
    pdf.extend(f"xref\n0 {len(offsets)}\n0000000000 65535 f \n".encode())
    for offset in offsets[1:]:
        pdf.extend(f"{offset:010} 00000 n \n".encode())
    pdf.extend(f"trailer\n<< /Root 1 0 R /Size {len(offsets)} >>\nstartxref\n{xref}\n%%EOF\n".encode())
    path.write_bytes(pdf)


def make_bundle(path, pdf, key, title="本地翻译阅读示例"):
    def group(identifier, *content):
        return {"id": identifier, "content": list(content)}

    location = {"pageIndex": 0, "rects": [[72, 457, 493, 574]]}
    document = {
        "title": title,
        "blocks": [
            {"type": "heading", "level": 1, "id": "heading", "groups": [group("h1", "方法与结果")]},
            {"type": "paragraph", "id": "para", "groups": [
                group("s1", "本方法", {"type": "strong", "content": ["可离线"]}, "使用。"),
                group("s2", "译文", {"type": "em", "content": ["保留在本机"]}, "。"),
                group("s3", "公式 ", {"type": "formula", "text": "f(x) = x + 1"}, "。",
                      {"type": "footnote", "id": "note", "label": "1"}),
            ]},
            {"type": "list", "id": "steps", "ordered": True, "items": [
                {"id": "step", "groups": [group("i1", "打开译文栏，再选中原文。")]},
            ]},
            {"type": "figure", "id": "fig", "image": "images/figure.png", "label": "图 1",
             "alt": "论文中的本地处理示意图", "location": location,
             "caption": [group("cap", "本地处理流程。")], "notes": [group("fig-note", "颜色表示处理阶段。")]},
            {"type": "table", "id": "table", "image": "images/figure.png", "label": "表 1", "location": location,
             "caption": [group("tab-cap", "保留表格数值。")]},
            {"type": "equation", "id": "equation", "label": "(1)", "text": "y = f(x)", "location": location},
            {"type": "paragraph", "id": "duplicate", "groups": [group("s4", "第二栏也报告方法可离线使用。")]},
        ],
        "footnotes": [
            {"id": "note", "label": "1", "groups": [group("nt", "脚注可就地展开。")],
             "location": {"pageIndex": 0}},
        ],
    }
    alignment = {"groups": [
        {"id": identifier, "sourceText": source, "targets": [identifier],
         "locations": [{"pageIndex": 0, "rects": [rect]}]}
        for identifier, source, rect in [
            ("s1", "The method works offline.", [72, 677, 219, 691]),
            ("s2", "The output stays local.", [222, 677, 355, 691]),
            ("s3", "Formula: f(x) = x + 1.", [72, 642, 208, 658]),
            ("s4", "The method works offline.", [350, 647, 505, 660]),
            ("cap", "Figure 1. Local processing.", [72, 420, 225, 435]),
        ]
    ]}
    manifest = {
        "version": 1, "sourceKey": key, "sourceSHA256": hashlib.sha256(pdf.read_bytes()).hexdigest(),
        "language": "zh-CN",
    }
    with ZipFile(path, "w", compression=ZIP_DEFLATED) as archive:
        for name, data in [("manifest", manifest), ("document", document), ("alignment", alignment)]:
            archive.writestr(name + ".json", json.dumps(data, ensure_ascii=False))
        archive.writestr("images/figure.png", sample_figure())


def configure(root, xpi, port, api_key, sync_token):
    profile = root / "profile"
    (profile / "extensions").mkdir(parents=True)
    (root / "state").mkdir()
    xpi_target = profile / "extensions" / (ADDON_ID + ".xpi")
    xpi_target.write_bytes(xpi.read_bytes())
    driver = {"manifest_version": 2, "name": "PaperTandem GUI test", "version": "1.0",
              "applications": {"zotero": {"id": DRIVER_ID, "update_url": "https://example.invalid/papertandem-smoke/updates.json",
                                           "strict_min_version": "10.0.9",
                                           "strict_max_version": "10.0.*"}}}
    with ZipFile(profile / "extensions" / (DRIVER_ID + ".xpi"), "w") as archive:
        archive.writestr("manifest.json", json.dumps(driver))
        archive.write(ROOT / "test/fixtures/zotero-smoke-driver.js", "bootstrap.js")
    prefs = {
        "extensions.autoDisableScopes": 0,
        "xpinstall.signatures.required": False,
        "extensions.startupScanScopes": 15,
        "extensions.logging.enabled": True,
        "browser.dom.window.dump.enabled": True,
        "extensions.enabledScopes": 15,
        "extensions.zotero.dataDir": str(root / "data"),
        "extensions.zotero.useDataDir": True,
        "extensions.zotero.httpServer.port": port,
        "extensions.zotero.httpServer.localAPI.enabled": True,
        "extensions.zotero.firstRun2": False,
        "extensions.zotero.firstRunGuidance": False,
        "extensions.zoteroOpenOfficeIntegration.skipInstallation": True,
        "extensions.zotero.integration.port": local_port(),
        "extensions.update.enabled": False,
        "extensions.papertandem.syncToken": sync_token,
        "browser.shell.checkDefaultBrowser": False,
    }
    (root / "data").mkdir()
    (profile / "user.js").write_text("".join(
        f"user_pref({json.dumps(key)}, {json.dumps(value)});\n" for key, value in prefs.items()
    ))
    write_json(profile / "localAPIKeys.json", {
        "keys": [{"key": api_key, "appName": "PaperTandem GUI test", "remember": True}]
    })
    return profile


def verify(root, port, api_key, sync_token):
    url = f"http://127.0.0.1:{port}"
    opener = build_opener(ProxyHandler({}))
    server_id = ""

    def req(path, *, method="GET", body=None, headers=None, expected=200):
        headers = {"Zotero-API-Key": api_key, **(headers or {})}
        if server_id:
            headers["Zotero-Server-ID"] = server_id
        if isinstance(body, (dict, list)):
            headers.setdefault("Content-Type", "application/json")
            body = json.dumps(body).encode()
        request = Request(url + path, data=body, method=method, headers=headers)
        try:
            response = opener.open(request, timeout=10)
        except HTTPError as error:
            response = error
        with response:
            payload = response.read()
            if response.code != expected:
                raise AssertionError(f"{method} {path}: expected {expected}, got {response.code} {payload[:500]}")
            return (json.loads(payload) if payload and "application/json" in response.headers.get("Content-Type", "")
                    else payload), response.headers

    _, headers = req("/api/")
    server_id = headers["Zotero-Server-ID"]
    pdf = root / "sample.pdf"
    zip_path = root / "translation.zip"
    make_pdf(pdf)

    def cli(*args, expected=0):
        result = subprocess.run(
            [sys.executable, str(ROOT / "tools/papertandem.py"), "--api-url", url, *map(str, args)],
            env={**os.environ, "ZOTERO_LOCAL_API_KEY": api_key, "PAPERTANDEM_SYNC_TOKEN": sync_token},
            text=True, capture_output=True, timeout=30, check=False,
        )
        if result.returncode != expected:
            raise AssertionError(f"{args[0]}: {result.stdout} {result.stderr}")
        return json.loads(result.stdout)

    metadata = root / "paper.json"
    write_json(metadata, {"itemType": "journalArticle", "title": "PaperTandem sample study"})
    imported = cli("import-pdf", pdf, "--metadata", metadata)
    parent, pdf_key = imported["parentKey"], imported["pdfKey"]
    assert cli("import-pdf", pdf, "--parent", parent)["pdfKey"] == pdf_key
    read_back = root / "downloaded.pdf"
    cli("get-pdf", pdf_key, read_back)
    assert read_back.read_bytes() == pdf.read_bytes()
    other = root / "preprint.pdf"
    other.write_bytes(pdf.read_bytes() + b"\n% alternate PDF revision")
    other_key = cli("import-pdf", other, "--parent", parent)["pdfKey"]
    assert other_key != pdf_key
    make_bundle(zip_path, pdf, pdf_key)
    bundle_key = cli("upload", zip_path)["attachmentKey"]
    make_bundle(zip_path, pdf, pdf_key, "本地翻译阅读示例（修订版）")
    changed = cli("upload", zip_path)
    assert changed["updated"] and changed["attachmentKey"] == bundle_key

    req("/papertandem/sync", method="POST", body={}, expected=403)
    auth = {"Authorization": "Bearer " + sync_token}
    task, _ = req("/papertandem/sync", method="POST", body={"attachmentKey": bundle_key},
                  headers=auth, expected=202)
    assert task["status"] == "queued"
    for _ in range(40):
        task, _ = req("/papertandem/sync/status?id=" + task["id"], headers=auth)
        if task["status"] == "failed":
            break
        time.sleep(0.15)
    assert task["status"] == "failed" and task["error"]["code"] == "account_required", task
    path = root / "state" / "inputs.json"
    temp = path.with_suffix(".tmp")
    write_json(temp, {"pdfKey": pdf_key, "otherKey": other_key})
    temp.replace(path)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("xpi", type=Path)
    parser.add_argument("--screenshot", type=Path)
    parser.add_argument("--log", type=Path, help="Write the redacted native log on failure")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="papertandem-zotero-") as directory:
        root = Path(directory)
        port = local_port()
        api_key, sync_token = secrets.token_hex(16), secrets.token_hex(32)
        profile = configure(root, args.xpi, port, api_key, sync_token)
        display, number = start_display()
        env = {**os.environ, "DISPLAY": number, "MOZ_ENABLE_WAYLAND": "0",
               "GDK_BACKEND": "x11", "GSETTINGS_BACKEND": "memory"}
        env.pop("WAYLAND_DISPLAY", None)
        env.pop("DBUS_SESSION_BUS_ADDRESS", None)
        log_path = root / "zotero.log"
        try:
            with log_path.open("wb") as log:
                zotero = subprocess.Popen(
                    ["zotero", "-no-remote", "-profile", str(profile), "-ZoteroDebugText"],
                    env=env, stdout=log, stderr=subprocess.STDOUT,
                )
                try:
                    ready = await_result(root / "state" / "ready.json")
                    print("Zotero", ready["version"], flush=True)
                    verify(root, port, api_key, sync_token)
                    result = await_result(root / "state" / "result.json")
                    print(json.dumps(result, ensure_ascii=False, indent=2), flush=True)
                    if args.screenshot:
                        subprocess.run(["import", "-window", "root", str(args.screenshot)], env=env, check=True)
                    if "error" in result:
                        raise RuntimeError("Zotero UI checks failed")
                finally:
                    terminate(zotero)
        except Exception:
            # The native debug level logs request headers. Remove test credentials.
            log = log_path.read_text(errors="replace")
            for secret in (api_key, sync_token):
                log = log.replace(secret, "[redacted]")
            relevant = [line for line in log.splitlines()
                        if re.search(r"error|exception|warn|bootstrap|plugin|papertandem@", line, re.I)]
            if args.log:
                args.log.write_text(log, encoding="utf-8")
            print("\n".join(relevant[-80:]), file=sys.stderr)
            raise
        finally:
            terminate(display)


if __name__ == "__main__":
    main()
