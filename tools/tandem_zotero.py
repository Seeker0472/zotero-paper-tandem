"""Clients for the Zotero 10 local API and PaperTandem sync endpoint."""

import hashlib
import json
import os
from pathlib import Path
import re
import sys
import tempfile
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode, urlsplit
from urllib.request import HTTPRedirectHandler, ProxyHandler, Request, build_opener, url2pathname
from zipfile import BadZipFile

from tandem_bundle import WorkflowError, item_key, json_bytes, read_manifest

ITEMS = "/api/users/0/items"
SOURCE_TAG = "paper-tandem:pdf:"
LANGUAGE_TAG = "paper-tandem:language:"
LOOPBACK = {"localhost", "127.0.0.1", "::1"}


class ZoteroAPIError(WorkflowError):
    def __init__(self, status, message):
        super().__init__(f"Zotero HTTP {status}: {message}")
        self.status = status


class NoRedirects(HTTPRedirectHandler):
    def redirect_request(self, request, fp, code, msg, headers, newurl):
        return None


def digest(path, algorithm="sha256"):
    with path.open("rb") as source:
        return hashlib.file_digest(source, algorithm).hexdigest()


def require_pdf(path):
    with path.open("rb") as pdf:
        if b"%PDF-" not in pdf.read(1024):
            raise WorkflowError(f"Expected a PDF file: {path}")


def error_detail(data):
    try:
        response = json.loads(data)
        if response.get("denied"):
            return "Local API write authorization was denied in Zotero."
        error = response.get("error", {})
        if isinstance(error, dict) and error.get("message"):
            return str(error["message"])
    except (ValueError, AttributeError):
        pass
    return data.decode("utf-8", errors="replace").strip()[:350] or "Request failed"


class LocalAPI:
    def __init__(self, base_url):
        parsed = urlsplit(base_url)
        if parsed.scheme != "http" or parsed.hostname not in LOOPBACK or parsed.username or parsed.password \
                or parsed.path not in {"", "/"} or parsed.query or parsed.fragment:
            raise WorkflowError("Zotero API URL must be a loopback HTTP origin")
        self.base_url = base_url.rstrip("/")
        self.port = parsed.port or 80
        self.opener = build_opener(ProxyHandler({}), NoRedirects())
        self.server_id = None
        self.key = os.environ.get("ZOTERO_LOCAL_API_KEY")

    def credential_file(self):
        directory = Path(os.environ.get("XDG_STATE_HOME") or Path.home() / ".local" / "state")
        fingerprint = hashlib.sha256(self.server_id.encode()).hexdigest()
        return directory / "papertandem" / f"{fingerprint}.key"

    def remembered_key(self):
        try:
            path = self.credential_file()
            if os.name == "posix" and path.stat().st_mode & 0o077:
                return None
            value = path.read_text(encoding="ascii").strip()
            return value if re.fullmatch(r"[A-Za-z0-9]{32}", value) else None
        except (OSError, UnicodeError):
            return None

    def remember_key(self):
        path = self.credential_file()
        temporary = None
        try:
            path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
            with tempfile.NamedTemporaryFile(mode="w", encoding="ascii", dir=path.parent, delete=False) as file:
                temporary = Path(file.name)
                file.write(self.key + "\n")
            temporary.replace(path)
        except (OSError, UnicodeError):
            print("PaperTandem could not save the remembered local API authorization for later runs.", file=sys.stderr)
        finally:
            if temporary:
                temporary.unlink(missing_ok=True)

    def request(self, method, path, *, body=None, headers=None, status=200, timeout=30):
        if not path.startswith("/") or path.startswith("//"):
            raise WorkflowError("Invalid local API request path")
        request = Request(self.base_url + path, data=body, headers=headers or {}, method=method)
        try:
            with self.opener.open(request, timeout=timeout) as response:
                data = response.read()
                if response.status != status:
                    raise ZoteroAPIError(response.status, error_detail(data))
                return data, response.headers
        except HTTPError as error:
            with error:
                detail = error_detail(error.read(8192))
            if error.code == 403 and method == "GET" and path.startswith("/api/"):
                detail += " Enable local API access in Zotero Settings → Advanced."
            if error.code == 412:
                detail += " Recheck the source attachment and rerun the command."
            raise ZoteroAPIError(error.code, detail) from error
        except (URLError, TimeoutError) as error:
            raise WorkflowError(f"Cannot connect to Zotero at {self.base_url}: {error}") from error

    def get(self, path, *, parameters=None):
        if parameters:
            path += "?" + urlencode(parameters)
        headers = {"Zotero-API-Version": "3"}
        if self.server_id:
            headers["Zotero-Server-ID"] = self.server_id
        data, response_headers = self.request("GET", path, headers=headers)
        current_server = response_headers.get("Zotero-Server-ID")
        if current_server:
            if self.server_id and current_server != self.server_id:
                raise WorkflowError("The local Zotero instance changed during this command")
            self.server_id = current_server
        return data, response_headers

    def json_get(self, path, **options):
        data, headers = self.get(path, **options)
        return json.loads(data), headers

    def authorize(self):
        print("Approve the PaperTandem write request in Zotero to continue.", file=sys.stderr)
        body, _ = self.request("POST", "/api/local/authorize", body=json_bytes({"appName": "PaperTandem"}),
                               headers={"Zotero-Server-ID": self.server_id, "Content-Type": "application/json"}, timeout=180)
        data = json.loads(body)
        self.key = data["key"]
        if data.get("remember"):
            self.remember_key()

    def write(self, method, path, body, content_type, *, headers=None, status=200):
        if not self.server_id:
            self.get("/api/")
        if not self.server_id:
            raise WorkflowError("Zotero 10 with local API write support is required")
        request_headers = {"Zotero-Server-ID": self.server_id, "Zotero-API-Version": "3",
                           "Content-Type": content_type, **(headers or {})}
        if not self.key:
            self.key = self.remembered_key()
        if not self.key:
            self.authorize()
        for attempt in range(2):
            request_headers["Zotero-API-Key"] = self.key
            try:
                return self.request(method, path, body=body, headers=request_headers, status=status)
            except ZoteroAPIError as error:
                if error.status != 401 or attempt:
                    raise
                self.authorize()

    def write_json(self, method, path, value, **options):
        body, headers = self.write(method, path, json_bytes(value), "application/json", **options)
        return (json.loads(body) if body else None), headers

    def find(self, query):
        found, _ = self.json_get(ITEMS + "/top", parameters={"q": query, "qmode": "everything", "limit": 100})
        return [{"key": item["key"], **{name: item["data"][name] for name in (
            "itemType", "title", "DOI", "date", "creators", "parentItem"
        ) if name in item["data"]}} for item in found]

    def item(self, key):
        data, _ = self.json_get(f"{ITEMS}/{item_key(key)}")
        return data

    def children(self, key):
        children, headers = self.json_get(f"{ITEMS}/{item_key(key)}/children")
        return children, headers.get("Last-Modified-Version")

    def inspect(self, key):
        item = self.item(key)
        if item["data"]["itemType"] not in {"annotation", "note"}:
            children, _ = self.children(key)
        else:
            children = []
        return {"item": item["data"], "children": [child["data"] for child in children]}

    def source_pdf(self, key):
        source = self.item(key)["data"]
        if source.get("itemType") != "attachment" or source.get("contentType") != "application/pdf" \
                or source.get("linkMode") not in {"imported_file", "imported_url", "linked_file"} or not source.get("parentItem"):
            raise WorkflowError(f"{key} must be a PDF file attached to a paper in the personal library")
        return source

    def attachment_path(self, key, *, required=False):
        body, _ = self.get(f"{ITEMS}/{item_key(key)}/file/view/url")
        url = body.decode().strip()
        if url in {"", "false"}:
            if required:
                raise WorkflowError(f"Attachment {key} is missing locally. Download or restore it in Zotero first.")
            return None
        parsed = urlsplit(url)
        if parsed.scheme != "file" or parsed.netloc not in {"", "localhost"} or parsed.query or parsed.fragment:
            raise WorkflowError(f"Zotero returned an invalid local file URL for {key}")
        path = Path(url2pathname(parsed.path))
        if not path.is_absolute():
            raise WorkflowError(f"Zotero returned a relative path for {key}")
        if not path.is_file():
            if required:
                raise WorkflowError(f"Attachment {key} is missing locally. Download or restore it in Zotero first.")
            return None
        return path

    def create_item(self, item, *, version=None):
        headers = {"If-Unmodified-Since-Version": version} if version is not None else {}
        result, _ = self.write_json("POST", ITEMS, [item], headers=headers)
        failure = result.get("failed", {}).get("0")
        if failure:
            raise ZoteroAPIError(failure["code"], failure["message"])
        key = result.get("success", {}).get("0") or result.get("unchanged", {}).get("0")
        if not key:
            raise WorkflowError("Zotero did not return a key for the created item")
        return item_key(key)

    def add_attachment(self, parent, filename, title, content_type, tags, *, version):
        return self.create_item({"itemType": "attachment", "parentItem": item_key(parent), "linkMode": "imported_file",
                                 "title": title, "contentType": content_type, "filename": filename,
                                 "tags": [{"tag": tag} for tag in tags]}, version=version)

    def upload_file(self, key, path, *, filename, content_type, previous_hash, previous_mtime=None):
        file_path = f"{ITEMS}/{item_key(key)}/file"
        headers = {"If-Match": f'"{previous_hash}"'} if previous_hash else {"If-None-Match": "*"}
        form_type = "application/x-www-form-urlencoded"
        with path.open("rb") as source:
            stat = os.fstat(source.fileno())
            hash_md5 = hashlib.file_digest(source, "md5").hexdigest()
            source.seek(0)
            # Zotero 10.0.9 stamps the supplied value as the last synced mtime,
            # while the replacement bytes get a new filesystem mtime. Preserve
            # the previous baseline so WebDAV can detect real concurrent edits.
            mtime = previous_mtime if previous_hash and previous_mtime else stat.st_mtime_ns // 1_000_000
            form = urlencode({"md5": hash_md5, "filename": filename, "filesize": stat.st_size,
                              "mtime": mtime, "contentType": content_type}).encode()
            authorization, _ = self.write("POST", file_path, form, form_type, headers=headers)
            upload = json.loads(authorization)
            if upload.get("exists") != 1:
                key_for_upload = upload["uploadKey"]
                url = urlsplit(upload["url"])
                expected_path = f"/api/local/uploads/{key_for_upload}"
                if not re.fullmatch(r"[A-Za-z0-9]{32}", key_for_upload) or url.scheme != "http" \
                        or url.hostname not in LOOPBACK or (url.port or 80) != self.port or url.path != expected_path or url.query or url.fragment:
                    raise WorkflowError("Zotero returned an unexpected upload URL")
                if upload.get("prefix") or upload.get("suffix"):
                    raise WorkflowError("Zotero unexpectedly requested a multipart upload")
                self.request("POST", expected_path, body=source,
                             headers={"Content-Type": upload["contentType"], "Content-Length": str(stat.st_size)},
                             status=201, timeout=180)
                registration = urlencode({"upload": key_for_upload}).encode()
                self.write("POST", file_path, registration, form_type, headers=headers, status=204)
        local_path = self.attachment_path(key, required=True)
        if digest(local_path, "md5") != hash_md5:
            raise WorkflowError(f"Zotero could not confirm the registered bytes for attachment {key}")
        return hash_md5

    def update_note(self, key, html):
        note = self.item(key)
        if note["data"].get("itemType") != "note":
            raise WorkflowError(f"{key} is not a Zotero note")
        version = note["version"]
        self.write_json("PATCH", f"{ITEMS}/{key}", {"version": version, "note": html}, status=204)
        return {"key": key, "updated": True}

    def sync(self, *, task_id=None, attachment=None):
        token = os.environ.get("PAPERTANDEM_SYNC_TOKEN", "").strip()
        if not token:
            raise WorkflowError("Set PAPERTANDEM_SYNC_TOKEN using the token copied from the PaperTandem Zotero Tools menu")
        headers = {"Authorization": f"Bearer {token}"}
        if task_id:
            path = "/papertandem/sync/status?" + urlencode({"id": task_id})
            response, _ = self.request("GET", path, headers=headers)
        else:
            headers["Content-Type"] = "application/json"
            body = {"attachmentKey": item_key(attachment)} if attachment else {}
            response, _ = self.request("POST", "/papertandem/sync", body=json_bytes(body), headers=headers, status=202)
        task = json.loads(response)
        if not isinstance(task.get("id"), str) or task.get("status") not in {"queued", "running", "completed", "failed"}:
            raise WorkflowError("Invalid PaperTandem sync status response")
        return task


def regular_item(data):
    return data.get("itemType") not in {"annotation", "note", "attachment"}


def import_pdf(api, path, *, parent=None, metadata=None):
    require_pdf(path)
    if parent:
        if not regular_item(api.item(parent)["data"]):
            raise WorkflowError(f"{parent} is not a regular paper item")
    else:
        if not isinstance(metadata, dict) or not metadata.get("itemType") or not regular_item(metadata) or not metadata.get("title"):
            raise WorkflowError("Provide editable Zotero metadata with a regular itemType and title")
        if any(name in metadata for name in ("key", "version", "parentItem")):
            raise WorkflowError("Use --parent to attach to an existing Zotero item")
        doi = metadata.get("DOI", "").strip().lower()
        title = metadata["title"].strip().casefold()
        found, headers = api.json_get(ITEMS + "/top", parameters={"q": doi or metadata["title"], "qmode": "everything"})
        if doi:
            matches = [item for item in found if regular_item(item["data"]) and item["data"].get("DOI", "").strip().lower() == doi]
        else:
            matches = [item for item in found if regular_item(item["data"]) and item["data"].get("title", "").strip().casefold() == title
                       and item["data"].get("date", "") == metadata.get("date", "")]
        if len(matches) > 1:
            raise WorkflowError("More than one Zotero paper matches the metadata. Choose its key with --parent.")
        parent = matches[0]["key"] if matches else api.create_item(metadata, version=headers.get("Last-Modified-Version"))
    data, version = api.children(parent)
    md5 = digest(path, "md5")
    filename = path.name
    if "\\" in filename or len(filename.encode()) > 220:
        filename = "paper.pdf"
    pending = []
    for child in data:
        attachment = child["data"]
        if attachment.get("contentType") != "application/pdf" or attachment.get("linkMode") != "imported_file":
            continue
        existing_path = api.attachment_path(child["key"])
        if existing_path and digest(existing_path, "md5") == md5:
            return {"parentKey": parent, "pdfKey": child["key"], "md5": md5, "reused": True}
        if attachment.get("filename") == filename and not attachment.get("md5") and existing_path is None:
            pending.append(child["key"])
    if len(pending) > 1:
        raise WorkflowError("Multiple incomplete PDF attachments match this filename. Inspect the Zotero item first.")
    key = pending[0] if pending else api.add_attachment(parent, filename, filename, "application/pdf", [], version=version)
    md5 = api.upload_file(key, path, filename=filename, content_type="application/pdf", previous_hash=None)
    return {"parentKey": parent, "pdfKey": key, "md5": md5}


def upload_translation(api, path, manifest):
    source_key = manifest["sourceKey"]
    pdf = api.source_pdf(source_key)
    file = api.attachment_path(source_key, required=True)
    if digest(file) != manifest["sourceSHA256"]:
        raise WorkflowError(f"PDF {source_key} changed. Re-extract and realign against its current contents before uploading.")
    parent = pdf["parentItem"]
    language = manifest["language"]
    source_tag = SOURCE_TAG + source_key
    language_tag = LANGUAGE_TAG + language
    children, version = api.children(parent)
    candidates = []
    for child in children:
        data = child["data"]
        tags = {entry["tag"] for entry in data.get("tags", [])}
        if data.get("linkMode") != "imported_file" or source_tag not in tags:
            continue
        explicit_languages = {tag[len(LANGUAGE_TAG):].lower() for tag in tags if tag.startswith(LANGUAGE_TAG)}
        if explicit_languages and language.lower() not in explicit_languages:
            continue
        local = api.attachment_path(child["key"])
        if local is None:
            if not explicit_languages:
                raise WorkflowError(f"Download candidate translation {child['key']} before checking its language")
            candidates.append(child)
            continue
        try:
            existing = read_manifest(local)
            existing_source = existing["sourceKey"]
            existing_language = existing["language"].lower()
        except (BadZipFile, KeyError, OSError, WorkflowError, AttributeError) as error:
            raise WorkflowError(f"Unable to identify existing translation attachment {child['key']}: {error}") from error
        if existing_source != source_key or (explicit_languages and existing_language not in explicit_languages):
            raise WorkflowError(f"Existing translation {child['key']} has inconsistent attachment tags and ZIP manifest")
        if existing_language == language.lower():
            candidates.append(child)
    if len(candidates) > 1:
        raise WorkflowError("Multiple translations match this PDF and target language. Resolve the duplicate attachments in Zotero.")
    filename = f"papertandem-{source_key}-{language.lower()}.zip"
    old_mtime = None
    if candidates:
        item = candidates[0]
        key = item["key"]
        old = item["data"].get("md5")
        old_mtime = item["data"].get("mtime")
        filename = item["data"].get("filename") or filename
    else:
        key = api.add_attachment(parent, filename, f"PaperTandem · {language}", "application/zip",
                                 [source_tag, language_tag], version=version)
        old = None
    md5 = api.upload_file(key, path, filename=filename, content_type="application/zip", previous_hash=old,
                          previous_mtime=old_mtime)
    return {"parentKey": parent, "pdfKey": source_key, "attachmentKey": key, "md5": md5, "updated": bool(candidates)}


def verify_translation(api, path, manifest, *, attachment):
    source_key = manifest["sourceKey"]
    pdf = api.source_pdf(source_key)
    if pdf.get("deleted"):
        raise WorkflowError(f"PDF {source_key} is in the Zotero trash")
    parent = pdf["parentItem"]
    saved = api.item(attachment)["data"]
    if saved.get("itemType") != "attachment" or saved.get("linkMode") != "imported_file" \
            or saved.get("parentItem") != parent or saved.get("deleted"):
        raise WorkflowError(f"{attachment} must be a stored attachment under Zotero item {parent}")
    if saved.get("contentType") != "application/zip" and not (saved.get("filename") or "").lower().endswith(".zip"):
        raise WorkflowError(f"Zotero attachment {attachment} is not identified as a ZIP")

    tags = {entry["tag"] for entry in saved.get("tags", [])}
    if SOURCE_TAG + source_key not in tags:
        raise WorkflowError(f"{attachment} is missing its PaperTandem tag for PDF {source_key}")
    language_tag = LANGUAGE_TAG + manifest["language"].lower()
    if any(tag.startswith(LANGUAGE_TAG) for tag in tags) and all(tag.lower() != language_tag for tag in tags):
        raise WorkflowError(f"{attachment} has a language tag that does not match the translation ZIP")

    saved_zip = api.attachment_path(attachment, required=True)
    if digest(saved_zip) != digest(path):
        raise WorkflowError(f"The stored ZIP for {attachment} differs from {path}")
    source_pdf = api.attachment_path(source_key, required=True)
    if digest(source_pdf) != manifest["sourceSHA256"]:
        raise WorkflowError(f"PDF {source_key} changed. Re-extract and realign against its current contents.")
    return {"parentKey": parent, "pdfKey": source_key, "attachmentKey": attachment}
