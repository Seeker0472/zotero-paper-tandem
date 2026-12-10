"""Build agent-friendly drafts into the PaperTandem version 1 wire format."""

from collections import Counter, defaultdict
from itertools import groupby
import json
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
from zipfile import BadZipFile, ZIP_DEFLATED, ZipFile, ZipInfo


class WorkflowError(Exception):
    pass


OBJECT_KEY = re.compile(r"[23456789ABCDEFGHIJKLMNPQRSTUVWXYZ]{8}\Z")
TOKEN = re.compile(r"⟦PT[0-9]+⟧")
ASSET_PATH = re.compile(r"images/(?:[A-Za-z0-9][A-Za-z0-9._-]*/)*[A-Za-z0-9][A-Za-z0-9._-]*\.(?:png|jpe?g|webp|gif)\Z", re.I)
MIB = 1024**2
JSON_LIMITS = {"manifest.json": 64 * 1024, "document.json": 24 * MIB, "alignment.json": 24 * MIB}


def item_key(value):
    if not isinstance(value, str) or not OBJECT_KEY.fullmatch(value):
        raise WorkflowError(f"Invalid Zotero item key: {value!r}")
    return value


def asset_path(value):
    if not isinstance(value, str) or len(value) > 200 or not ASSET_PATH.fullmatch(value):
        raise WorkflowError(f"Invalid image path: {value!r}")
    return value


def unique_properties(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise WorkflowError(f"Duplicate JSON property {key!r}")
        result[key] = value
    return result


def json_read(path):
    try:
        return json.loads(path.read_bytes(), object_pairs_hook=unique_properties)
    except ValueError as error:
        raise WorkflowError(f"Invalid JSON in {path}: {error}") from error


def json_bytes(value):
    return (json.dumps(value, ensure_ascii=False, indent=2, allow_nan=False) + "\n").encode()


def unprotect(text, protections, group_id):
    found = Counter(TOKEN.findall(text))
    missing = sorted(protections.keys() - found.keys())
    unexpected = sorted(found.keys() - protections.keys())
    repeated = sorted(token for token, count in found.items() if count > 1)
    if missing or unexpected or repeated:
        issues = [f"{label} {' '.join(tokens)}" for label, tokens in (
            ("missing", missing), ("unexpected", unexpected), ("repeated", repeated)
        ) if tokens]
        raise WorkflowError(f"{group_id}: {', '.join(issues)}")
    result = []
    stack = [result]
    opens = []
    offset = 0
    for match in TOKEN.finditer(text):
        if match.start() > offset:
            stack[-1].append(text[offset:match.start()])
        token = match.group()
        value = protections[token]
        if isinstance(value, dict) and "open" in value:
            inner = []
            stack[-1].append({"type": value["open"], "content": inner})
            stack.append(inner)
            opens.append(token)
        elif isinstance(value, dict) and "close" in value:
            if not opens or opens.pop() != value["close"] or not stack.pop():
                raise WorkflowError(f"{group_id}: check protected formatting around {token}")
        else:
            stack[-1].append(value)
        offset = match.end()
    if offset < len(text):
        stack[-1].append(text[offset:])
    if opens:
        raise WorkflowError(f"{group_id}: unclosed protected formatting")
    return result


def merge_locations(segments, page_count):
    pages = defaultdict(list)
    for segment in segments:
        for location in segment.get("locations", []):
            page_index = location["pageIndex"]
            if not isinstance(page_index, int) or not 0 <= page_index < page_count:
                raise WorkflowError(f"Invalid source page index: {page_index}")
            pages[page_index].extend(location.get("rects", []))
    return [{"pageIndex": page, **({"rects": rects} if rects else {})} for page, rects in sorted(pages.items())]


def make_bundle(draft, translations, language):
    segments = draft["segments"]
    owners = set()
    sources = {}
    for index, entry in enumerate(translations["groups"], 1):
        ids, translation = entry.get("source"), entry.get("text")
        if not isinstance(ids, list) or not ids or any(not isinstance(key, str) for key in ids):
            raise WorkflowError(f"Translation {index}: provide a nonempty source ID list")
        if not isinstance(translation, str) or not translation.strip():
            raise WorkflowError(f"{ids[0]}: translation is empty")
        for key in ids:
            if key not in segments:
                raise WorkflowError(f"Unknown source ID: {key}")
            if key in sources:
                raise WorkflowError(f"Source ID occurs in multiple translations: {key}")
            sources[key] = (ids, translation.strip())
    alignment = []
    used_tokens = set()
    page_count = draft["pageCount"]

    def render_groups(ids, fallback_target):
        groups = []
        for key in ids:
            if key in owners:
                raise WorkflowError(f"Source ID occurs more than once in the layout: {key}")
            if key not in sources:
                raise WorkflowError(f"Missing translation for {key}")
            owners.add(key)
        for _, run in groupby(ids, key=lambda key: sources[key][0][0]):
            origin = list(run)
            group_id = origin[0]
            full_origin, text = sources[group_id]
            if origin != full_origin:
                raise WorkflowError(f"{group_id}: merged IDs must be consecutive in the same paragraph, caption, list item or footnote")
            group_segments = [segments[key] for key in origin]
            tokens = {}
            for segment in group_segments:
                protected = segment.get("tokens", {})
                duplicate = used_tokens.intersection(protected)
                if duplicate:
                    raise WorkflowError(f"Protected token is reused: {sorted(duplicate)[0]}")
                used_tokens.update(protected)
                tokens.update(protected)
            content = unprotect(text, tokens, group_id)
            groups.append({"id": group_id, "content": content})
            paragraph = any(segment.get("granularity") == "paragraph" for segment in group_segments)
            alignment.append({
                "id": f"a-{group_id}",
                "sourceText": " ".join(segment["sourceText"] for segment in group_segments),
                "targets": [fallback_target if paragraph else group_id],
                "locations": merge_locations(group_segments, page_count),
                "granularity": "paragraph" if paragraph else "sentence",
            })
        return groups

    def render_part(part):
        rendered = dict(part)
        for name in ("groups", "caption", "notes"):
            if name in part:
                rendered[name] = render_groups(part[name], part["id"])
        if "items" in part:
            rendered["items"] = [render_part(item) for item in part["items"]]
        if part.get("type") in {"figure", "table", "equation"} and "location" in part:
            alignment.append({"id": f"a-{part['id']}", "sourceText": part["label"], "targets": [part["id"]],
                              "locations": merge_locations([{"locations": [part["location"]]}], page_count), "granularity": "region"})
        if "location" in part and not 0 <= part["location"]["pageIndex"] < page_count:
            raise WorkflowError(f"{part['id']}: location lies outside the PDF")
        return rendered

    rendered_blocks = [render_part(block) for block in draft["blocks"]]
    rendered_notes = [render_part(note) for note in draft.get("footnotes", [])]
    remaining = segments.keys() - owners
    if remaining:
        raise WorkflowError(f"Source IDs missing from the layout: {', '.join(sorted(remaining)[:10])}")
    document = {"blocks": rendered_blocks, "footnotes": rendered_notes}
    if translations.get("title"):
        document["title"] = translations["title"]
    return ({"version": 1, "sourceKey": item_key(draft["sourceKey"]), "sourceSHA256": draft["sourceSHA256"], "language": language},
            document, {"groups": alignment})


def structural_validation(manifest, document, alignment, names):
    core = Path(__file__).resolve().parent.parent / "addon" / "bundle.js"
    script = """
const { validateBundle } = require(process.argv[1]);
const payload = JSON.parse(require('node:fs').readFileSync(0, 'utf8'));
try {
  const knownPaths = new Set(payload.names);
  const { assetPaths } = validateBundle(...payload.files, { hasAsset: path => knownPaths.has(path) });
  process.stdout.write(JSON.stringify(assetPaths));
} catch (error) {
  process.stderr.write(error.message);
  process.exitCode = 1;
}
"""
    try:
        completed = subprocess.run(
            ["node", "-e", script, str(core)],
            input=json_bytes({"files": [manifest, document, alignment], "names": list(names)}),
            capture_output=True,
        )
    except FileNotFoundError as error:
        raise WorkflowError("Node.js is required to run the shared PaperTandem bundle validator") from error
    if completed.returncode:
        raise WorkflowError(f"Bundle validation failed: {completed.stderr.decode().strip()}")
    return sorted(json.loads(completed.stdout))


def image_signature(path, header):
    extension = Path(path).suffix.lower()
    checks = {
        ".png": header.startswith(b"\x89PNG\r\n\x1a\n"),
        ".jpg": header.startswith(b"\xff\xd8\xff"),
        ".jpeg": header.startswith(b"\xff\xd8\xff"),
        ".gif": header.startswith((b"GIF87a", b"GIF89a")),
        ".webp": header.startswith(b"RIFF") and header[8:12] == b"WEBP",
    }
    if not checks[extension]:
        raise WorkflowError(f"Invalid image signature: {path}")


def read_manifest(path):
    with ZipFile(path) as archive:
        return json_member(archive, "manifest.json")


def json_member(archive, name):
    entry = archive.getinfo(name)
    if not 0 < entry.file_size <= JSON_LIMITS[name]:
        raise WorkflowError(f"Invalid {name} size")
    try:
        return json.loads(archive.read(entry), object_pairs_hook=unique_properties)
    except ValueError as error:
        raise WorkflowError(f"Invalid {name}: {error}") from error


def validate_zip(path):
    if not 0 < path.stat().st_size <= 192 * MIB:
        raise WorkflowError("ZIP must be between 1 byte and 192 MiB")
    try:
        with ZipFile(path) as archive:
            names = archive.namelist()
            if len(names) != len(set(names)):
                raise WorkflowError("ZIP contains duplicate entries")
            for name in names:
                if name not in JSON_LIMITS and name != "images/":
                    asset_path(name)
            manifest, document, alignment = (json_member(archive, name) for name in JSON_LIMITS)
            assets = structural_validation(manifest, document, alignment, names)
            total = 0
            for name in assets:
                size = archive.getinfo(name).file_size
                total += size
                if not 0 < size <= 32 * MIB or total > 128 * MIB:
                    raise WorkflowError(f"Raster asset exceeds bundle size limits: {name}")
                with archive.open(name) as image:
                    image_signature(name, image.read(12))
                    while image.read(MIB):
                        pass
    except (BadZipFile, KeyError, RuntimeError, NotImplementedError) as error:
        raise WorkflowError(f"Invalid translation ZIP: {error}") from error
    return {"manifest": manifest, "blocks": len(document["blocks"]), "alignmentGroups": len(alignment["groups"]), "images": len(assets)}


def pack(workspace, translations, output, language):
    try:
        draft = json_read(workspace / "source.json")
        manifest, document, alignment = make_bundle(draft, json_read(translations), language)
    except (KeyError, AttributeError, TypeError) as error:
        raise WorkflowError(f"Invalid extraction draft or translation structure: {error}") from error
    images = workspace / "images"
    paths = [path for path in images.rglob("*") if path.is_file()]
    available = {path.relative_to(workspace).as_posix(): path for path in paths}
    assets = structural_validation(manifest, document, alignment, available)
    with tempfile.NamedTemporaryFile(dir=output.parent, delete=False) as temporary:
        temporary_path = Path(temporary.name)
    try:
        with ZipFile(temporary_path, "w", compression=ZIP_DEFLATED) as archive:
            for name, value in zip(JSON_LIMITS, [manifest, document, alignment]):
                archive.writestr(ZipInfo(name), json_bytes(value), compress_type=ZIP_DEFLATED)
            for asset in assets:
                path = available[asset]
                if not path.resolve().is_relative_to(images.resolve()):
                    raise WorkflowError(f"Image must be stored within the workspace: {asset}")
                if path.stat().st_size > 32 * MIB:
                    raise WorkflowError(f"Image exceeds 32 MiB: {asset}")
                entry = ZipInfo(asset)
                entry.compress_type = ZIP_DEFLATED
                with path.open("rb") as source, archive.open(entry, "w") as result:
                    shutil.copyfileobj(source, result)
        info = validate_zip(temporary_path)
        temporary_path.replace(output)
    finally:
        temporary_path.unlink(missing_ok=True)
    return {"path": str(output), **info}
