#!/usr/bin/env python3
"""Prepare translations and transfer them through the Zotero 10 local API."""

import argparse
from contextlib import redirect_stdout
import json
import os
from pathlib import Path
import re
import shutil
import sys
import tempfile
import time
from urllib.parse import quote
from urllib.request import ProxyHandler, Request, build_opener
from urllib.error import HTTPError, URLError

from tandem_bundle import WorkflowError, json_read, pack, validate_zip
from tandem_pdf import crop, extract
from tandem_zotero import LocalAPI, ZoteroAPIError, import_pdf, upload_translation, verify_translation


def show(value):
    print(json.dumps(value, ensure_ascii=False, indent=2))


def lookup_doi(value):
    doi = re.sub(r"^https?://(?:dx\.)?doi\.org/", "", value.strip(), flags=re.I)
    if not re.fullmatch(r"10\.\d{4,9}/\S+", doi):
        raise WorkflowError("Provide a DOI such as 10.1234/example")
    request = Request(
        f"https://api.crossref.org/works/{quote(doi, safe='/')}",
        headers={"Accept": "application/json", "User-Agent": "PaperTandem/1.0"},
    )
    try:
        # DOI lookup is the only command that uses the public network.
        with build_opener(ProxyHandler()).open(request, timeout=30) as response:
            item = json.load(response)["message"]
    except (HTTPError, URLError, TimeoutError, ValueError, KeyError) as error:
        raise WorkflowError(f"Crossref DOI lookup failed: {error}. Supply --metadata with verified Zotero item JSON.") from error

    if not item.get("title"):
        raise WorkflowError("Crossref returned no title. Supply verified Zotero item JSON with --metadata.")
    kinds = {
        "journal-article": ("journalArticle", "publicationTitle"),
        "proceedings-article": ("conferencePaper", "proceedingsTitle"),
        "posted-content": ("preprint", "repository"),
        "book-chapter": ("bookSection", "bookTitle"),
        "book": ("book", None),
        "report": ("report", "institution"),
    }
    item_type, container = kinds.get(item.get("type"), ("document", None))
    result = {"itemType": item_type, "title": item["title"][0], "url": f"https://doi.org/{doi}"}
    if item_type in {"journalArticle", "conferencePaper", "preprint"}:
        result["DOI"] = item.get("DOI", doi)
    else:
        result["extra"] = f"DOI: {item.get('DOI', doi)}"
    if container and item.get("container-title"):
        result[container] = item["container-title"][0]
    date = item.get("published", {}).get("date-parts", [[]])[0]
    if date:
        result["date"] = "-".join([str(date[0]), *(f"{n:02d}" for n in date[1:])])
    result["creators"] = [
        {"creatorType": "author", "name": author["name"]} if author.get("name") else
        {"creatorType": "author", "firstName": author.get("given", ""), "lastName": author.get("family", "")}
        for author in item.get("author", []) if author.get("name") or author.get("family")
    ]
    if item_type == "journalArticle":
        for source, target in (("volume", "volume"), ("issue", "issue"), ("page", "pages")):
            if item.get(source):
                result[target] = item[source]
    return result


def run(args):
    if args.command == "metadata":
        return lookup_doi(args.doi)
    if args.command == "extract":
        with redirect_stdout(sys.stderr):
            return extract(args.pdf, args.workspace, args.pdf_key)
    if args.command == "crop":
        return crop(args.pdf, args.workspace, args.page, args.coords, args.image)
    if args.command == "pack":
        return pack(args.workspace, args.translations, args.output, args.language)
    if args.command == "validate":
        result = validate_zip(args.bundle)
        if args.attachment is not None:
            api = LocalAPI(args.api_url)
            result.update(verify_translation(api, args.bundle, result["manifest"], attachment=args.attachment))
        return result
    if args.command == "export-html":
        from tandem_export import export_html
        return export_html(args.bundle, args.output)

    api = LocalAPI(args.api_url)
    if args.command == "find":
        return api.find(args.query)
    if args.command == "inspect":
        return api.inspect(args.key)
    if args.command == "get-pdf":
        key = api.source_pdf(args.key)["key"]
        path = api.attachment_path(key, required=True)
        with tempfile.NamedTemporaryFile(dir=args.output.parent, delete=False) as out:
            temporary = Path(out.name)
            try:
                with path.open("rb") as file:
                    shutil.copyfileobj(file, out)
                out.close()
                os.replace(temporary, args.output)
            finally:
                temporary.unlink(missing_ok=True)
        return {"pdfKey": key, "path": str(args.output)}
    if args.command == "import-pdf":
        metadata = lookup_doi(args.doi) if args.doi else json_read(args.metadata) if args.metadata else None
        return import_pdf(api, args.pdf, parent=args.parent, metadata=metadata)
    if args.command == "upload":
        return upload_translation(api, args.bundle, validate_zip(args.bundle)["manifest"])
    if args.command == "update-note":
        return api.update_note(args.key, args.html.read_text(encoding="utf-8"))
    if args.command == "sync":
        task = api.sync(attachment=args.attachment)
    else:
        task = api.sync(task_id=args.task_id)
    if args.wait and task["status"] in {"queued", "running"}:
        # Keep the ID visible even if the wait is interrupted or times out.
        print(f"Sync task {task['id']} · {task['status']}", file=sys.stderr)
        deadline = time.monotonic() + args.timeout
        while task["status"] in {"queued", "running"}:
            if time.monotonic() >= deadline:
                raise WorkflowError(f"Sync is still {task['status']}. Check task {task['id']} with sync-status.")
            time.sleep(min(1.5, max(0, deadline - time.monotonic())))
            task = api.sync(task_id=task["id"])
    return task


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--api-url", default="http://localhost:23119", help="Loopback Zotero server URL")
    commands = cli.add_subparsers(dest="command", required=True)
    commands.add_parser("find", help="Search the personal library for an existing paper").add_argument("query")
    commands.add_parser("metadata", help="Look up draft Zotero metadata for a DOI via Crossref").add_argument("doi")
    commands.add_parser("inspect", help="Inspect an item and its immediate children").add_argument("key")
    get = commands.add_parser("get-pdf", help="Copy a downloaded PDF attachment into an agent workspace")
    get.add_argument("key")
    get.add_argument("output", type=Path)
    add = commands.add_parser("import-pdf", help="Add a PDF stored copy under a personal library item")
    add.add_argument("pdf", type=Path)
    parent = add.add_mutually_exclusive_group(required=True)
    parent.add_argument("--parent", help="Existing paper key")
    parent.add_argument("--doi", help="Look up metadata by DOI and reuse a matching paper")
    parent.add_argument("--metadata", type=Path, help="Verified editable Zotero item JSON")
    prepare = commands.add_parser("extract", help="Extract a positioned text draft and initial translation template")
    prepare.add_argument("pdf", type=Path)
    prepare.add_argument("workspace", type=Path)
    prepare.add_argument("--pdf-key", required=True)
    asset = commands.add_parser("crop", help="Save a PDF region as a workspace PNG")
    asset.add_argument("pdf", type=Path)
    asset.add_argument("workspace", type=Path)
    asset.add_argument("page", type=int, help="Zero-based page index")
    asset.add_argument("coords", type=float, nargs=4, metavar="POINT", help="x0 y0 x1 y1, PDF bottom-left coordinates")
    asset.add_argument("image", help="Workspace-relative name, e.g. images/figure-1.png")
    build = commands.add_parser("pack", help="Validate source coverage and build a translated ZIP")
    build.add_argument("workspace", type=Path)
    build.add_argument("translations", type=Path)
    build.add_argument("output", type=Path)
    build.add_argument("--language", default="zh-CN")
    validate = commands.add_parser("validate", help="Validate a translated ZIP and optionally its Zotero attachment")
    validate.add_argument("bundle", type=Path)
    validate.add_argument("--attachment", help="Verify the stored ZIP and source PDF using the attachment key from upload")
    export = commands.add_parser("export-html", help="Export a standalone translation for offline or mobile reading")
    export.add_argument("bundle", type=Path)
    export.add_argument("output", type=Path)
    commands.add_parser("upload", help="Write or replace the PDF’s translation attachment").add_argument("bundle", type=Path)
    note = commands.add_parser("update-note", help="Update an existing note with reviewed HTML, including Zotero links")
    note.add_argument("key")
    note.add_argument("html", type=Path)
    sync = commands.add_parser("sync", help="Request a sync of Zotero’s personal library")
    sync.add_argument("--attachment", help="Key returned by upload, checked for file sync completion")
    status = commands.add_parser("sync-status", help="Read a sync task by ID")
    status.add_argument("task_id")
    for sub in (sync, status):
        sub.add_argument("--wait", action="store_true")
        sub.add_argument("--timeout", type=float, default=300, help="Max seconds to wait (default 300)")
    args = cli.parse_args()
    try:
        result = run(args)
        show(result)
        return int(isinstance(result, dict) and result.get("status") == "failed")
    except (WorkflowError, ZoteroAPIError, OSError, ValueError) as error:
        print(f"PaperTandem: {error}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
