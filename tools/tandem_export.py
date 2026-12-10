"""Export translated text and local media as a standalone HTML document."""

import base64
from html import escape
from pathlib import Path
from zipfile import ZipFile

from tandem_bundle import json_member, validate_zip


STYLES = """
:root { color-scheme: light dark; }
body { box-sizing: border-box; max-width: 48rem; margin: auto; padding: 2rem clamp(1rem, 5vw, 3rem);
  font: 1.08rem/1.8 system-ui, sans-serif; overflow-wrap: anywhere; }
h1, h2, h3, h4, h5, h6 { line-height: 1.3; }
img { max-width: 100%; height: auto; }
figure { margin: 1.75rem 0; }
figcaption { margin-top: .5rem; }
figure img, .formula img { background: white; }
.formula img { max-height: 3em; vertical-align: middle; }
:target { outline: 2px solid currentColor; outline-offset: .3rem; }
"""


def export_html(path, output):
    summary = validate_zip(path)
    with ZipFile(path) as archive:
        document = json_member(archive, "document.json")
        images = {}

        def image(path, alt):
            if path not in images:
                mime = {"jpg": "jpeg"}.get(Path(path).suffix[1:].lower(), Path(path).suffix[1:].lower())
                base64_data = base64.b64encode(archive.read(path)).decode("ascii")
                images[path] = f"data:image/{mime};base64,{base64_data}"
            return f'<img src="{images[path]}" alt="{escape(alt)}" loading="lazy">'

        def inline(content):
            parts = []
            for token in content:
                if isinstance(token, str):
                    parts.append(escape(token))
                elif token["type"] in {"strong", "em", "sub", "sup"}:
                    kind = token["type"]
                    parts.append(f"<{kind}>{inline(token['content'])}</{kind}>")
                elif token["type"] == "formula":
                    rendered = image(token["image"], token.get("alt", "公式")) if token.get("image") else escape(token["text"])
                    parts.append(f'<span class="formula">{rendered}</span>')
                elif token["type"] == "footnote":
                    parts.append(f'<sup><a href="#note-{escape(token["id"])}">{escape(token["label"])}</a></sup>')
            return "".join(parts)

        def groups(value):
            return "".join(inline(group["content"]) for group in value)

        def block_html(block):
            kind = block["type"]
            if kind == "heading":
                level = min(6, block.get("level", 1) + 1)
                return f'<h{level}>{groups(block["groups"])}</h{level}>'
            if kind == "paragraph":
                return f'<p>{groups(block["groups"])}</p>'
            if kind == "list":
                tag = "ol" if block["ordered"] else "ul"
                entries = "".join(f'<li>{groups(item["groups"])}</li>' for item in block["items"])
                return f"<{tag}>{entries}</{tag}>"
            label = escape(block["label"])
            media = image(block["image"], block.get("alt", block["label"])) if block.get("image") else ""
            formula = f'<p>{escape(block["text"])}</p>' if block.get("text") else ""
            caption = groups(block.get("caption", []))
            notes = f'<p>{groups(block["notes"])}</p>' if block.get("notes") else ""
            return f"<figure>{media}{formula}<figcaption><strong>{label}</strong> {caption}{notes}</figcaption></figure>"

        title = escape(document.get("title") or "论文译文")
        language = escape(summary["manifest"]["language"])
        blocks = "\n".join(block_html(block) for block in document["blocks"])
        notes = document.get("footnotes", [])
        notes_html = ""
        if notes:
            entries = "".join(f'<li id="note-{escape(note["id"])}"><strong>{escape(note["label"])}</strong> '
                              f'{groups(note["groups"])}</li>' for note in notes)
            notes_html = f"<section><h2>脚注</h2><ul>{entries}</ul></section>"
        page = (f'<!doctype html>\n<html lang="{language}"><meta charset="utf-8">'
                '<meta name="viewport" content="width=device-width, initial-scale=1">'
                '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src data:; style-src \'unsafe-inline\'">'
                f'<title>{title}</title><style>{STYLES}</style><body><main><h1>{title}</h1>{blocks}{notes_html}</main></body></html>\n')
        output.write_text(page, encoding="utf-8")
    return {"path": str(output), **summary}
