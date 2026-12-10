"""Extract reviewed agent drafts from PDFs with a text layer."""

from collections import Counter
from dataclasses import dataclass
from itertools import groupby
import math
import re

from tandem_bundle import WorkflowError, asset_path, item_key, json_bytes
from tandem_zotero import digest


SENTENCE_END = re.compile(r"[.!?。！？]+(?:[\"'’”»）)\]]*)")
ABBREVIATION = re.compile(r"(?:\b(?:al|Dr|Mr|Ms|Prof|vs|cf|Fig|Eq|No|Sec|pp|vol|St|Inc)\b|\b[A-Za-z])\.$", re.I)
LIST_START = re.compile(r"^\s*(?:(?P<number>\d{1,3})[.)]|[•◦▪‣])\s+")
CAPTION = re.compile(r"^\s*(?P<kind>fig(?:ure)?\.?|table)\s+(?P<number>[A-Z]?\d+[A-Z]?(?:[.-]\d+)*)\s*(?:[.:：]\s*|\s+)", re.I)
FOOTNOTE = re.compile(r"^\s*(?P<label>\d{1,2}|[†‡*])(?:[.)])?\s+")
CITATION = re.compile(r"\[(?:\d{1,4}(?:[-–]\d{1,4})?)(?:[,;\s]+\d{1,4}(?:[-–]\d{1,4})?)*\]|\([^()]{0,55}\b(?:19|20)\d{2}[a-z]?(?:[,;][^()]{0,30})?\)")
MATH_ATOM = r"[\w⁰¹²³⁴⁵⁶⁷⁸⁹]+(?:\([\w ,]+\))?"
INLINE_MATH = re.compile(
    rf"\$[^$\n]+\$|\\\([^\n]+?\\\)|\b{MATH_ATOM}\s*[=≠≈≤≥±×÷]\s*{MATH_ATOM}"
    rf"(?:\s*[+−*/^]\s*{MATH_ATOM})*|\b\w+[⁰¹²³⁴⁵⁶⁷⁸⁹₀₁₂₃₄₅₆₇₈₉]+"
)
MATH_FONT = re.compile(r"(?:math|^cm(?:mi|sy|ex)\d+|^ms[ab]m\d+|^symbol|^symbolmt)$", re.I)
EQUATION_NUMBER = re.compile(r"\((\d+[a-z]?)\)\s*$", re.I)


@dataclass(frozen=True)
class Glyph:
    text: str
    rect: tuple | None
    line: int
    flags: int = 0
    size: float = 0
    font: str = ""


def pymupdf():
    try:
        import pymupdf as pdf
        return pdf
    except ImportError as error:
        raise WorkflowError("PyMuPDF is required for PDF extraction and cropping. See the project setup instructions.") from error


def page_rect(pdf, page, rect):
    converted = pdf.Rect(rect) * ~page.transformation_matrix
    return [round(value, 3) for value in converted]


def region_location(pdf, page, rect):
    return {"pageIndex": page.number, "rects": [page_rect(pdf, page, rect)]}


def glyph_locations(pdf, page, glyphs):
    line_rects = []
    for _, by_line in groupby(glyphs, key=lambda glyph: glyph.line):
        rects = [glyph.rect for glyph in by_line if glyph.rect and glyph.text.strip()]
        if rects:
            joined = pdf.Rect(rects[0])
            for rect in rects[1:]:
                joined |= pdf.Rect(rect)
            coords = page_rect(pdf, page, joined)
            if coords[2] > coords[0] and coords[3] > coords[1]:
                line_rects.append(coords)
    return [{"pageIndex": page.number, **({"rects": line_rects} if line_rects else {})}]


def trim_glyphs(glyphs):
    start = 0
    stop = len(glyphs)
    while start < stop and not glyphs[start].text.strip():
        start += 1
    while stop > start and not glyphs[stop - 1].text.strip():
        stop -= 1
    return glyphs[start:stop]


def split_sentences(glyphs):
    text = "".join(glyph.text for glyph in glyphs)
    start = 0
    for match in SENTENCE_END.finditer(text):
        end = match.end()
        mark = match.group()
        if end < len(text) and not text[end].isspace() and not any(c in mark for c in "。！？"):
            continue
        if mark == "." and ABBREVIATION.search(text[max(start, end - 10):end]):
            continue
        if sentence := trim_glyphs(glyphs[start:end]):
            yield sentence
        start = end
    if sentence := trim_glyphs(glyphs[start:]):
        yield sentence


def style(pdf, glyph):
    return tuple(label for flag, label in (
        (pdf.TEXT_FONT_BOLD, "strong"), (pdf.TEXT_FONT_ITALIC, "em"), (pdf.TEXT_FONT_SUPERSCRIPT, "sup"),
    ) if glyph.flags & flag)


class Protections:
    def __init__(self):
        self.count = 0

    def marker(self, target, value):
        self.count += 1
        token = f"⟦PT{self.count}⟧"
        target[token] = value
        return token

    def protect(self, pdf, glyphs, footnotes):
        text = "".join(glyph.text for glyph in glyphs)
        replacements = []
        for match in CITATION.finditer(text):
            replacements.append((match.start(), match.end(), match.group()))
        for match in INLINE_MATH.finditer(text):
            replacements.append((match.start(), match.end(), {"type": "formula", "text": match.group()}))
        for is_math, run in groupby(enumerate(glyphs), key=lambda pair: bool(MATH_FONT.search(pair[1].font))):
            if is_math:
                chars = list(run)
                first, last = chars[0][0], chars[-1][0] + 1
                if text[first:last].strip():
                    replacements.append((first, last, {"type": "formula", "text": text[first:last]}))
        for is_sup, run in groupby(enumerate(glyphs), key=lambda pair: bool(pair[1].flags & pdf.TEXT_FONT_SUPERSCRIPT)):
            if is_sup:
                chars = list(run)
                first, last = chars[0][0], chars[-1][0] + 1
                label = text[first:last]
                if label in footnotes:
                    replacements.append((first, last, {"type": "footnote", "id": footnotes[label], "label": label}))
                elif re.fullmatch(r"[\d+−-]+", label) and first > 0 and text[first - 1].isalpha():
                    first -= 1
                    replacements.append((first, last, {"type": "formula", "text": text[first:last].translate(str.maketrans("0123456789+-−", "⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻⁻"))}))
        tokens = {}
        out = []

        def format_range(start, end):
            for decorations, run in groupby(glyphs[start:end], key=lambda glyph: style(pdf, glyph)):
                run_text = "".join(glyph.text for glyph in run)
                if decorations and run_text.strip():
                    markers = [self.marker(tokens, {"open": decoration}) for decoration in decorations]
                    out.extend(markers)
                    out.append(run_text)
                    out.extend(self.marker(tokens, {"close": token}) for token in reversed(markers))
                else:
                    out.append(run_text)

        previous = 0
        for start, end, value in sorted(replacements, key=lambda row: (row[0], -row[1])):
            if start < previous:
                continue
            format_range(previous, start)
            out.append(self.marker(tokens, value))
            previous = end
        format_range(previous, len(glyphs))
        return "".join(out), tokens


def text_entries(pdf, page):
    raw = page.get_text("rawdict", flags=pdf.TEXTFLAGS_RAWDICT & ~pdf.TEXT_PRESERVE_IMAGES)
    for index, block in enumerate(raw["blocks"], 1):
        if block["type"] != 0:
            continue
        glyphs = []
        for line_num, line in enumerate(block["lines"]):
            line_glyphs = []
            for span in line["spans"]:
                for char in span["chars"]:
                    for character in char["c"]:
                        char_text = " " if character.isspace() else character
                        if char_text == " " and line_glyphs and line_glyphs[-1].text == " ":
                            continue
                        line_glyphs.append(Glyph(char_text, char["bbox"], line_num, span["flags"], span["size"], span["font"]))
            line_glyphs = trim_glyphs(line_glyphs)
            if not line_glyphs:
                continue
            if glyphs:
                if glyphs[-1].text == "-" and line_glyphs[0].text.islower():
                    glyphs.pop()
                else:
                    glyphs.append(Glyph(" ", None, -1))
            glyphs.extend(line_glyphs)
        if glyphs:
            size = Counter(glyph.size for glyph in glyphs if glyph.size).most_common(1)[0][0]
            yield {"id": f"p{page.number + 1}-b{index}", "rect": pdf.Rect(block["bbox"]), "glyphs": glyphs,
                   "source": "".join(glyph.text for glyph in glyphs), "size": size}


def read_order(entries, width):
    """Read two narrow, separated columns in column order within full-width bands."""
    split = width / 2
    left = [entry for entry in entries if entry["rect"].x1 <= split + 5]
    right = [entry for entry in entries if entry["rect"].x0 >= split - 5 and entry not in left]
    text_left = [entry for entry in left if entry.get("glyphs") and entry["rect"].width >= width * 0.15]
    text_right = [entry for entry in right if entry.get("glyphs") and entry["rect"].width >= width * 0.15]
    order = lambda entry: (entry["rect"].y0, entry["rect"].x0)
    if not text_left or not text_right:
        return sorted(entries, key=order)
    if min(e["rect"].y0 for e in text_right) > max(e["rect"].y1 for e in text_left) or \
            min(e["rect"].y0 for e in text_left) > max(e["rect"].y1 for e in text_right):
        return sorted(entries, key=order)
    full = sorted([entry for entry in entries if entry not in left and entry not in right], key=order)
    ordered = []
    previous = -math.inf
    for boundary in [*full, None]:
        limit = boundary["rect"].y0 if boundary else math.inf
        for column in (left, right):
            ordered.extend(sorted((entry for entry in column if previous <= entry["rect"].y0 < limit), key=order))
        if boundary:
            ordered.append(boundary)
        previous = limit
    return ordered


def good_render_rect(pdf, page, rect):
    return rect & page.rect if isinstance(rect, pdf.Rect) else pdf.Rect(rect) & page.rect


def write_crop(pdf, page, rect, workspace, path):
    destination = workspace / asset_path(path)
    if destination.suffix.lower() != ".png":
        raise WorkflowError("PDF crops must have an images/… .png path")
    rect = good_render_rect(pdf, page, rect)
    if rect.is_empty or rect.is_infinite or not all(math.isfinite(v) for v in rect):
        raise WorkflowError(f"Empty or invalid PDF crop region for {path}")
    directory = destination.parent
    directory.mkdir(parents=True, exist_ok=True)
    if not destination.resolve().is_relative_to(workspace.resolve()):
        raise WorkflowError(f"Crop output escapes the workspace: {path}")
    scale = min(2.5, 2700 / max(rect.width, rect.height))
    pixmap = page.get_pixmap(matrix=pdf.Matrix(scale, scale), clip=rect, alpha=False, annots=False)
    pixmap.save(str(destination))


def crop(path, workspace, page_index, coords, image):
    pdf = pymupdf()
    if len(coords) != 4 or not all(math.isfinite(v) for v in coords) or coords[0] >= coords[2] or coords[1] >= coords[3]:
        raise WorkflowError("Use finite, ordered crop coordinates x0 y0 x1 y1")
    with pdf.open(path) as document:
        if not document.is_pdf or not 0 <= page_index < document.page_count or document.needs_pass:
            raise WorkflowError("Crop needs a valid page index in an unlocked PDF")
        page = document[page_index]
        if page.rotation:
            page.set_rotation(0)
        rect = good_render_rect(pdf, page, pdf.Rect(coords) * page.transformation_matrix)
        write_crop(pdf, page, rect, workspace, image)
        return {"image": image, "location": region_location(pdf, page, rect)}


def overlapping_fraction(a, b):
    return (a & b).get_area() / a.get_area() if a.get_area() else 0


def media_entries(pdf, page, entries):
    regions = []
    if hasattr(page, "find_tables"):
        for table in page.find_tables().tables:
            if table.row_count < 2 or table.col_count < 2:
                continue
            regions.append(("table", pdf.Rect(table.bbox)))
    for info in page.get_image_info():
        rect = pdf.Rect(info["bbox"]) & page.rect
        if rect.width >= 35 and rect.height >= 30 and all(overlapping_fraction(rect, previous) < .9 for _, previous in regions):
            # Full-page backgrounds with overlaid extractable text should leave layout intact.
            is_scan_background = rect.get_area() > page.rect.get_area() * .85 and entries
            if not is_scan_background:
                regions.append(("figure", rect))
    figure_captions = [
        entry["rect"] for entry in entries if (match := CAPTION.match(entry["source"]))
        and match["kind"].lower() != "table"
    ]
    if figure_captions and hasattr(page, "cluster_drawings"):
        for box in page.cluster_drawings(x_tolerance=7, y_tolerance=7):
            rect = pdf.Rect(box) & page.rect
            if rect.width < 35 or rect.height < 30 or rect.get_area() > page.rect.get_area() * .8:
                continue
            if any(overlapping_fraction(rect, previous) >= .5 or overlapping_fraction(previous, rect) >= .5
                   for _, previous in regions):
                continue
            if any(min(rect.x1, caption.x1) > max(rect.x0, caption.x0) and
                   min(abs(rect.y1 - caption.y0), abs(rect.y0 - caption.y1)) <= 55
                   for caption in figure_captions):
                regions.append(("figure", rect))
    for entry in entries:
        text = entry["source"]
        number = EQUATION_NUMBER.search(text)
        before_number = text[:number.start()].strip() if number else ""
        if number and len(before_number) <= 130 and len(before_number.split()) < 18 and \
                (INLINE_MATH.search(before_number) or any(MATH_FONT.search(g.font) for g in entry["glyphs"])):
            regions.append(("equation", entry["rect"]))
    for index, (kind, rect) in enumerate(regions, 1):
        identifier = f"p{page.number + 1}-r{index}"
        yield {"id": identifier, "rect": rect, "kind": kind}


def media_caption(entry, visible, claimed):
    kind, rect = entry["kind"], entry["rect"]
    if kind == "equation":
        candidates = [candidate for candidate in visible + claimed if candidate["rect"] == rect and EQUATION_NUMBER.search(candidate["source"])]
        label = EQUATION_NUMBER.search(candidates[0]["source"]).group() if candidates else "公式"
        return label, None, 0
    possibilities = []
    for candidate in visible:
        match = CAPTION.match(candidate["source"])
        if not match or (match["kind"].lower() == "table") != (kind == "table"):
            continue
        candidate_rect = candidate["rect"]
        if min(candidate_rect.x1, rect.x1) - max(candidate_rect.x0, rect.x0) < 5:
            continue
        distance = max(0, rect.y0 - candidate_rect.y1, candidate_rect.y0 - rect.y1)
        if distance <= 55:
            possibilities.append((distance, match, candidate))
    if not possibilities:
        return ("表格" if kind == "table" else "图片"), None, 0
    _, match, caption = min(possibilities, key=lambda pair: pair[0])
    return f"{'表' if kind == 'table' else '图'} {match['number']}", caption, match.end()


def add_segments(pdf, page, entry, glyphs, footnotes, protections, segments, *, split=True):
    group_ids = []
    sentences = split_sentences(glyphs) if split else [trim_glyphs(glyphs)]
    for index, sentence in enumerate(sentences, 1):
        if not sentence:
            continue
        identifier = f"{entry['id']}-s{index}"
        text = "".join(glyph.text for glyph in sentence)
        prompt, tokens = protections.protect(pdf, sentence, footnotes)
        segments[identifier] = {"sourceText": text, "input": prompt, "locations": glyph_locations(pdf, page, sentence)}
        if tokens:
            segments[identifier]["tokens"] = tokens
        group_ids.append(identifier)
    return group_ids


def extract(path, workspace, key):
    item_key(key)
    pdf = pymupdf()
    if (workspace / "source.json").exists() or (workspace / "translations.json").exists():
        raise WorkflowError("Use a new workspace for extraction to preserve existing review and translation files")
    original_digest = digest(path)
    workspace.mkdir(parents=True, exist_ok=True)
    blocks, footnotes, segments, pages_with_no_text = [], [], {}, []
    protections = Protections()
    with pdf.open(path) as document:
        if not document.is_pdf or document.needs_pass:
            raise WorkflowError("PDF extraction requires an unlocked PDF file")
        body_sizes = Counter()
        text_by_page = []
        for page in document:
            if page.rotation:
                page.set_rotation(0)
            entries = list(text_entries(pdf, page))
            text_by_page.append(entries)
            for entry in entries:
                body_sizes[round(entry["size"], 1)] += len(entry["source"])
        if not body_sizes:
            raise WorkflowError("The PDF has no selectable text. Apply OCR to a stored copy before extracting.")
        body_size = body_sizes.most_common(1)[0][0]
        for page, entries in zip(document, text_by_page):
            if not entries:
                pages_with_no_text.append(page.number)
            media = list(media_entries(pdf, page, entries))
            visible = [entry for entry in entries if not any(overlapping_fraction(entry["rect"], run["rect"]) >= .75 for run in media)]
            claimed = [entry for entry in entries if entry not in visible]
            note_entries = {}
            for entry in visible:
                match = FOOTNOTE.match(entry["source"])
                if match and entry["rect"].y0 > page.rect.height * .74 and entry["size"] < body_size * .9:
                    label = match["label"]
                    note_entries.setdefault(label, []).append((entry, match.end()))
            note_lookup = {label: f"n-{matches[0][0]['id']}" for label, matches in note_entries.items() if len(matches) == 1}
            for label, identifier in note_lookup.items():
                entry, start = note_entries[label][0]
                groups = add_segments(pdf, page, entry, entry["glyphs"][start:], {}, protections, segments)
                if groups:
                    footnotes.append({"id": identifier, "label": label, "groups": groups,
                                      "location": region_location(pdf, page, entry["rect"])})
                    visible.remove(entry)
            rendered_media = {}
            for entry in media:
                kind, identifier = entry["kind"], entry["id"]
                image = f"images/{identifier}.png"
                write_crop(pdf, page, entry["rect"], workspace, image)
                label, caption, offset = media_caption(entry, visible, claimed)
                block = {"id": identifier, "type": kind, "label": label, "image": image,
                         "location": region_location(pdf, page, entry["rect"])}
                if caption:
                    groups = add_segments(pdf, page, caption, caption["glyphs"][offset:], note_lookup, protections, segments)
                    if groups:
                        block["caption"] = groups
                    visible.remove(caption)
                rendered_media[identifier] = block
            last_list = None
            for entry in read_order([*visible, *media], page.rect.width):
                identifier = entry["id"]
                if identifier in rendered_media:
                    blocks.append(rendered_media[identifier])
                    last_list = None
                    continue
                match = LIST_START.match(entry["source"])
                is_heading = len(entry["source"]) <= 170 and entry["size"] >= body_size * 1.19
                glyphs = entry["glyphs"][match.end():] if match else entry["glyphs"]
                groups = add_segments(pdf, page, entry, glyphs, note_lookup, protections, segments, split=not is_heading)
                if not groups:
                    continue
                if match and not is_heading:
                    ordered = bool(match["number"])
                    if last_list is None or last_list["ordered"] != ordered:
                        last_list = {"id": f"l-{identifier}", "type": "list", "ordered": ordered, "items": []}
                        blocks.append(last_list)
                    last_list["items"].append({"id": identifier, "groups": groups})
                else:
                    block = {"id": identifier, "type": "heading" if is_heading else "paragraph", "groups": groups}
                    if is_heading:
                        block["level"] = 1 if entry["size"] >= body_size * 1.45 and not blocks else 2
                    blocks.append(block)
                    last_list = None
        title = (document.metadata or {}).get("title") or next((entry["source"] for entry in text_by_page[0]), path.stem)
        draft = {"sourceKey": key, "sourceSHA256": original_digest, "pageCount": document.page_count, "title": title,
                 "blocks": blocks, "footnotes": footnotes, "segments": segments}
    if digest(path) != original_digest:
        raise WorkflowError("PDF contents changed during extraction. Start again with a stable source file.")
    (workspace / "source.json").write_bytes(json_bytes(draft))
    template = {"title": "", "groups": [{"source": [key], "text": ""} for key in segments]}
    (workspace / "translations.json").write_bytes(json_bytes(template))
    return {"workspace": str(workspace), "pdfKey": key, "pageCount": draft["pageCount"], "segments": len(segments),
            "pagesWithoutText": pages_with_no_text}
