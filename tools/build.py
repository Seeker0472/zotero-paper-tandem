#!/usr/bin/env python3
"""Build the installable Zotero XPI using the Python standard library."""

import argparse
import json
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

ROOT = Path(__file__).resolve().parents[1]
FILES = ("manifest.json", "bootstrap.js", "bundle.js", "reader.js", "reader.css", "sync.js")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    addon = ROOT / "addon"
    manifest = json.loads((addon / "manifest.json").read_text(encoding="utf-8"))
    output = args.output or ROOT / "dist" / f"papertandem-{manifest['version']}.xpi"
    payload = [(name, (addon / name).read_bytes()) for name in FILES]
    output.parent.mkdir(parents=True, exist_ok=True)
    with ZipFile(output, "w", compression=ZIP_DEFLATED) as archive:
        for name, contents in payload:
            entry = ZipInfo(name, (2020, 1, 1, 0, 0, 0))
            entry.external_attr = 0o100644 << 16
            archive.writestr(entry, contents, compress_type=ZIP_DEFLATED, compresslevel=9)
    print(output.resolve())


if __name__ == "__main__":
    main()
