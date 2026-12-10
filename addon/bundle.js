/* global Components */
var PaperTandemBundle = (() => {
  "use strict";

  const VERSION = 1;
  const LANGUAGE = "zh-CN";
  const TAG_PREFIX = "paper-tandem:pdf:";
  const LANGUAGE_PREFIX = "paper-tandem:language:";
  const KEY = /^[23456789ABCDEFGHIJKLMNPQRSTUVWXYZ]{8}$/u;
  const ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,95}$/u;
  const LOCALE = /^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/u;
  const HASH = /^[a-f0-9]{64}$/u;
  const IMAGE_PATH = /^images\/(?:[A-Za-z0-9][A-Za-z0-9._-]*\/)*[A-Za-z0-9][A-Za-z0-9._-]*\.[A-Za-z]+$/u;
  const PROTECTED_TOKEN = /⟦PT[0-9]+⟧/u;
  const IMAGE_TYPES = {
    png: "image/png",
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    webp: "image/webp",
    gif: "image/gif",
  };
  const MiB = 1024 * 1024;
  const LIMITS = Object.freeze({
    archive: 192 * MiB,
    manifest: 64 * 1024,
    json: 24 * MiB,
    image: 32 * MiB,
    images: 128 * MiB,
  });

  function expect(condition, path, requirement) {
    if (!condition) {
      throw new Error(`${path} ${requirement}`);
    }
  }

  function object(value, path) {
    expect(value && typeof value === "object" && !Array.isArray(value), path, "must be an object");
  }

  function array(value, path, nonempty = false) {
    expect(Array.isArray(value) && (!nonempty || value.length > 0), path,
      nonempty ? "must be a nonempty array" : "must be an array");
  }

  function string(value, path, nonempty = true) {
    expect(typeof value === "string" && (!nonempty || value.trim()), path,
      nonempty ? "must be a nonempty string" : "must be a string");
  }

  function optionalString(value, path) {
    if (value !== undefined) {
      displayText(value, path, false);
    }
  }

  function displayText(value, path, nonempty = true) {
    string(value, path, nonempty);
    expect(!PROTECTED_TOKEN.test(value), path, "contains an unresolved translation placeholder");
  }

  function identifier(value, path, seen) {
    expect(typeof value === "string" && ID.test(value), path, "must be a valid ID");
    if (seen) {
      expect(!seen.has(value), path, `duplicates ID ${value}`);
      seen.add(value);
    }
  }

  function validateManifest(manifest) {
    object(manifest, "manifest");
    expect(manifest.version === VERSION, "manifest.version", `must be ${VERSION}`);
    expect(typeof manifest.sourceKey === "string" && KEY.test(manifest.sourceKey),
      "manifest.sourceKey", "must be a Zotero attachment key");
    expect(typeof manifest.sourceSHA256 === "string" && HASH.test(manifest.sourceSHA256),
      "manifest.sourceSHA256", "must be a lowercase SHA-256 digest");
    expect(typeof manifest.language === "string" && manifest.language.length <= 40 && LOCALE.test(manifest.language),
      "manifest.language", "must be a language tag such as zh-CN");
  }

  function isPageIndex(index) {
    return Number.isSafeInteger(index) && index >= 0;
  }

  function isRectangle(rect) {
    return Array.isArray(rect) && rect.length === 4 && rect.every(Number.isFinite)
      && rect[0] < rect[2] && rect[1] < rect[3];
  }

  function validateLocation(location, path) {
    object(location, path);
    expect(isPageIndex(location.pageIndex), `${path}.pageIndex`, "must be a zero-based page index");
    if (location.rects !== undefined) {
      array(location.rects, `${path}.rects`);
      location.rects.forEach((rect, index) => expect(isRectangle(rect), `${path}.rects[${index}]`,
        "must contain four finite PDF coordinates ordered as [left, bottom, right, top]"));
    }
  }

  function imageType(path) {
    expect(typeof path === "string" && path.length <= 200 && IMAGE_PATH.test(path),
      "Image path", "must name a PNG, JPEG, WebP or GIF inside images/");
    const extension = path.slice(path.lastIndexOf(".") + 1).toLowerCase();
    expect(Object.hasOwn(IMAGE_TYPES, extension), path, "must use a PNG, JPEG, WebP or GIF filename extension");
    return IMAGE_TYPES[extension];
  }

  function checkImage(path, bytes) {
    const type = imageType(path);
    const startsWith = (signature, offset = 0) =>
      signature.every((byte, index) => bytes[offset + index] === byte);
    const valid = {
      "image/png": () => startsWith([137, 80, 78, 71, 13, 10, 26, 10]),
      "image/jpeg": () => startsWith([255, 216, 255]),
      "image/webp": () => startsWith([82, 73, 70, 70]) && startsWith([87, 69, 66, 80], 8),
      "image/gif": () => startsWith([71, 73, 70, 56]) && [55, 57].includes(bytes[4]) && bytes[5] === 97,
    };
    expect(bytes && valid[type](), path, "does not contain the expected raster image");
    return type;
  }

  function validateBundle(manifest, document, alignment, { hasAsset } = {}) {
    validateManifest(manifest);
    object(document, "document");
    object(alignment, "alignment");
    optionalString(document.title, "document.title");

    const targets = new Set();
    const footnoteIDs = new Set();
    const footnoteReferences = new Set();
    const assetPaths = new Set();

    function addImage(value, path) {
      if (value === undefined) {
        return;
      }
      string(value, path);
      imageType(value);
      assetPaths.add(value);
    }

    function optionalLocation(value, path) {
      if (value !== undefined) {
        validateLocation(value, path);
      }
    }

    function inline(content, path, depth = 0) {
      expect(depth <= 12, path, "exceeds the limit for nested inline formatting");
      array(content, path, true);
      for (const [index, token] of content.entries()) {
        const tokenPath = `${path}[${index}]`;
        if (typeof token === "string") {
          displayText(token, tokenPath, false);
          continue;
        }
        object(token, tokenPath);
        switch (token.type) {
          case "strong":
          case "em":
          case "sub":
          case "sup":
            inline(token.content, `${tokenPath}.content`, depth + 1);
            break;
          case "formula":
            if (token.text !== undefined) {
              displayText(token.text, `${tokenPath}.text`);
            }
            addImage(token.image, `${tokenPath}.image`);
            optionalString(token.alt, `${tokenPath}.alt`);
            expect(token.text !== undefined || token.image !== undefined, tokenPath, "must contain formula text or an image");
            break;
          case "footnote":
            identifier(token.id, `${tokenPath}.id`);
            displayText(token.label, `${tokenPath}.label`);
            footnoteReferences.add(token.id);
            break;
          default:
            throw new Error(`${tokenPath}.type is an unsupported inline format`);
        }
      }
    }

    function groups(value, path) {
      array(value, path, true);
      for (const [index, group] of value.entries()) {
        const groupPath = `${path}[${index}]`;
        object(group, groupPath);
        identifier(group.id, `${groupPath}.id`, targets);
        inline(group.content, `${groupPath}.content`);
      }
    }

    array(document.blocks, "document.blocks", true);
    for (const [index, block] of document.blocks.entries()) {
      const path = `document.blocks[${index}]`;
      object(block, path);
      identifier(block.id, `${path}.id`, targets);
      switch (block.type) {
        case "heading":
          expect(block.level === undefined || (Number.isInteger(block.level) && block.level >= 1 && block.level <= 6),
            `${path}.level`, "must be a heading level from 1 to 6");
          // Headings and paragraphs share the same sentence-group representation.
        case "paragraph":
          groups(block.groups, `${path}.groups`);
          break;
        case "list":
          expect(typeof block.ordered === "boolean", `${path}.ordered`, "must be a boolean");
          array(block.items, `${path}.items`, true);
          for (const [itemIndex, item] of block.items.entries()) {
            const itemPath = `${path}.items[${itemIndex}]`;
            object(item, itemPath);
            identifier(item.id, `${itemPath}.id`, targets);
            groups(item.groups, `${itemPath}.groups`);
          }
          break;
        case "figure":
        case "table":
        case "equation":
          displayText(block.label, `${path}.label`);
          addImage(block.image, `${path}.image`);
          optionalString(block.alt, `${path}.alt`);
          if (block.text !== undefined) {
            displayText(block.text, `${path}.text`);
          }
          expect(block.image !== undefined || block.text !== undefined || block.location !== undefined,
            path, "must contain an image, text or an original PDF location");
          optionalLocation(block.location, `${path}.location`);
          for (const field of ["caption", "notes"]) {
            if (block[field] !== undefined) {
              groups(block[field], `${path}.${field}`);
            }
          }
          break;
        default:
          throw new Error(`${path}.type is an unsupported block format`);
      }
    }

    if (document.footnotes !== undefined) {
      array(document.footnotes, "document.footnotes");
    }
    for (const [index, footnote] of (document.footnotes || []).entries()) {
      const path = `document.footnotes[${index}]`;
      object(footnote, path);
      identifier(footnote.id, `${path}.id`, targets);
      footnoteIDs.add(footnote.id);
      displayText(footnote.label, `${path}.label`);
      groups(footnote.groups, `${path}.groups`);
      optionalLocation(footnote.location, `${path}.location`);
    }
    for (const id of footnoteReferences) {
      expect(footnoteIDs.has(id), `Footnote reference ${id}`, "has no matching footnote");
    }

    const groupIDs = new Set();
    array(alignment.groups, "alignment.groups");
    for (const [index, group] of alignment.groups.entries()) {
      const path = `alignment.groups[${index}]`;
      object(group, path);
      identifier(group.id, `${path}.id`, groupIDs);
      expect(group.granularity === undefined || ["sentence", "paragraph", "region"].includes(group.granularity),
        `${path}.granularity`, "must be sentence, paragraph or region");
      string(group.sourceText, `${path}.sourceText`, group.granularity !== "region");
      array(group.targets, `${path}.targets`, true);
      const groupTargets = new Set();
      for (const target of group.targets) {
        identifier(target, `${path}.targets`, groupTargets);
        expect(targets.has(target), `${path}.targets`, `references unknown document ID ${target}`);
      }
      array(group.locations, `${path}.locations`);
      group.locations.forEach((location, locationIndex) =>
        validateLocation(location, `${path}.locations[${locationIndex}]`));
    }

    if (hasAsset) {
      for (const path of assetPaths) {
        expect(hasAsset(path), path, "is missing from the translation bundle");
      }
    }
    return { assetPaths: [...assetPaths] };
  }

  function normalizeText(text) {
    return String(text || "").normalize("NFKC")
      .replace(/\u00ad/g, "")
      .replace(/(\p{L})-\s*\r?\n\s*(?=\p{L})/gu, "$1")
      .replace(/\s+/gu, " ")
      .trim()
      .toLowerCase();
  }

  function includesText(container, snippet) {
    // Latin words and numbers need boundaries. CJK prose may have no spaces.
    const word = /[\p{Script=Latin}\p{N}]/u;
    for (let index = container.indexOf(snippet); index !== -1; index = container.indexOf(snippet, index + 1)) {
      const end = index + snippet.length;
      if ((!word.test(snippet[0]) || !word.test(container[index - 1] || ""))
        && (!word.test(snippet.at(-1)) || !word.test(container[end] || ""))) {
        return true;
      }
    }
    return false;
  }

  function overlaps(selected, source) {
    const width = Math.min(selected[2], source[2]) - Math.max(selected[0], source[0]);
    const height = Math.min(selected[3], source[3]) - Math.max(selected[1], source[1]);
    const minWidth = Math.min(selected[2] - selected[0], source[2] - source[0]);
    const minHeight = Math.min(selected[3] - selected[1], source[3] - source[1]);
    // Ignore edge contact and tiny spillover into the adjoining sentence or line.
    return width > 0 && height > 0
      && width >= Math.min(0.75, minWidth * 0.25)
      && height >= minHeight * 0.48;
  }

  const matchIndex = new WeakMap();

  function getMatchIndex(alignment) {
    if (!matchIndex.has(alignment)) {
      const byPage = new Map();
      const byTarget = new Map();
      const withoutPage = [];
      for (const group of alignment.groups) {
        for (const target of group.targets) {
          if (!byTarget.has(target)) {
            byTarget.set(target, []);
          }
          byTarget.get(target).push(group);
        }
        const precision = group.granularity === "region" ? 0 : group.granularity === "paragraph" ? 1 : 2;
        const sourceText = normalizeText(group.sourceText);
        if (!group.locations.length) {
          withoutPage.push({ group, precision, sourceText, rects: [] });
        }
        for (const { pageIndex, rects = [] } of group.locations) {
          const onPage = byPage.get(pageIndex) || new Map();
          const previous = onPage.get(group);
          onPage.set(group, { group, precision, sourceText, rects: [...(previous?.rects || []), ...rects] });
          byPage.set(pageIndex, onPage);
        }
      }
      matchIndex.set(alignment, { byPage, byTarget, withoutPage });
    }
    return matchIndex.get(alignment);
  }

  function selectedPages(selection) {
    if (Array.isArray(selection.ranges) && selection.ranges.length) {
      return selection.ranges.filter(range => !range.collapsed).map(range => ({
        ...(range.position || range),
        text: range.text || selection.text,
      })).filter(range => isPageIndex(range.pageIndex));
    }
    const position = selection.position;
    if (!position || !isPageIndex(position.pageIndex)) {
      return [];
    }
    if (position.nextPageRects?.length) {
      // Zotero's selection event supplies one combined string. It cannot
      // independently confirm text-only matches on either page.
      return [
        { pageIndex: position.pageIndex, rects: position.rects },
        { pageIndex: position.pageIndex + 1, rects: position.nextPageRects },
      ];
    }
    return [{ pageIndex: position.pageIndex, rects: position.rects, text: selection.text }];
  }

  function matchByText(candidates, text) {
    if (!text) {
      return [];
    }
    // Keep each distinct complete sentence when a selection contains a span.
    const complete = candidates.filter(candidate => candidate.sourceText
      && (text === candidate.sourceText
        || (candidate.sourceText.length >= 4 && includesText(text, candidate.sourceText))));
    const counts = new Map();
    for (const candidate of complete) {
      counts.set(candidate.sourceText, (counts.get(candidate.sourceText) || 0) + 1);
    }
    const nonambiguous = complete.filter(candidate => counts.get(candidate.sourceText) === 1);
    if (nonambiguous.length) {
      return nonambiguous;
    }
    // If the PDF rects are unavailable, an isolated partial match can still be useful.
    const partial = candidates.filter(candidate => includesText(candidate.sourceText, text));
    return partial.length === 1 ? partial : [];
  }

  function matchSourceGroups(alignment, selection) {
    if (!alignment?.groups || !selection) {
      return [];
    }

    const { byPage, withoutPage } = getMatchIndex(alignment);
    const selected = new Set();
    for (const { pageIndex, rects, text } of selectedPages(selection)) {
      const candidates = [...(byPage.get(pageIndex)?.values() || [])];
      const rectangles = Array.isArray(rects) ? rects.filter(isRectangle) : [];
      const geometricMatches = new Set();
      for (const rect of rectangles) {
        const matching = candidates.filter(candidate => candidate.rects.some(source => overlaps(rect, source)));
        const precision = matching.reduce((best, candidate) => Math.max(best, candidate.precision), -1);
        matching.filter(candidate => candidate.precision === precision).forEach(candidate => geometricMatches.add(candidate));
      }
      for (const match of geometricMatches) {
        selected.add(match.group);
      }
      if (geometricMatches.size) {
        continue;
      }

      const selectionText = normalizeText(text);
      const possible = candidates.filter(candidate => candidate.precision > 0 && (!rectangles.length || !candidate.rects.length));
      const matches =
        [possible.filter(candidate => candidate.precision === 2),
          possible.filter(candidate => candidate.precision === 1),
          withoutPage.filter(candidate => candidate.precision === 2),
          withoutPage.filter(candidate => candidate.precision === 1)]
          .map(tier => matchByText(tier, selectionText))
          .find(tier => tier.length);
      matches?.forEach(match => selected.add(match.group));
    }

    return alignment.groups.filter(group => selected.has(group));
  }

  function matchSelection(alignment, selection) {
    return [...new Set(matchSourceGroups(alignment, selection).flatMap(group => group.targets))];
  }

  function resolveSourceGroups(alignment, targets) {
    if (!alignment?.groups || !targets?.length) {
      return [];
    }

    const { byTarget } = getMatchIndex(alignment);
    const selected = new Set();
    for (const target of targets) {
      const { id, ancestors = [] } = typeof target === "string" ? { id: target } : target;
      const direct = byTarget.get(id) || [];
      if (direct.some(group => group.locations.length)) {
        direct.forEach(group => selected.add(group));
        continue;
      }

      // A fallback is approximate. Use the nearest declared ancestor's
      // plausible locations and avoid adding its unrelated unlocated text.
      const fallback = ancestors
        .map(ancestor => (byTarget.get(ancestor) || []).filter(group => group.locations.length))
        .find(groups => groups.length);
      for (const group of fallback || direct) {
        selected.add(group);
      }
    }
    return alignment.groups.filter(group => selected.has(group));
  }

  function planSourceDestinations(groups) {
    const byPage = new Map();
    for (const group of groups) {
      for (const { pageIndex, rects = [] } of group.locations) {
        if (!byPage.has(pageIndex)) {
          byPage.set(pageIndex, new Map());
        }
        const page = byPage.get(pageIndex);
        for (const rect of rects) {
          page.set(rect.join(","), rect);
        }
      }
    }

    const pages = [...byPage.keys()].sort((a, b) => a - b);
    const destinations = [];
    for (let index = 0; index < pages.length; index++) {
      const pageIndex = pages[index];
      const rects = [...byPage.get(pageIndex).values()];
      const pageIndices = [pageIndex];
      const destination = rects.length ? { position: { pageIndex, rects } } : { pageIndex };
      const next = pages[index + 1];
      const nextRects = next === pageIndex + 1 ? byPage.get(next) : null;
      // Zotero displays rectangles for one page and optionally its successor.
      if (rects.length && nextRects?.size) {
        destination.position.nextPageRects = [...nextRects.values()];
        pageIndices.push(next);
        index++;
      }
      destinations.push({ pageIndices, destination });
    }
    return destinations;
  }

  function sha256(Zotero, path) {
    const { classes, interfaces } = Components;
    const file = Zotero.File.pathToFile(path);
    const stream = classes["@mozilla.org/network/file-input-stream;1"].createInstance(interfaces.nsIFileInputStream);
    const hash = classes["@mozilla.org/security/hash;1"].createInstance(interfaces.nsICryptoHash);
    stream.init(file, -1, -1, 0);
    try {
      hash.init(hash.SHA256);
      hash.updateFromStream(stream, 0xffffffff);
      return Array.from(hash.finish(false), byte => byte.charCodeAt(0).toString(16).padStart(2, "0")).join("");
    }
    finally {
      stream.close();
    }
  }

  function readZip(Zotero, path, checkManifest) {
    const { classes, interfaces } = Components;
    const file = Zotero.File.pathToFile(path);
    expect(file.fileSize <= LIMITS.archive, "Translation ZIP", "exceeds the archive size limit");
    const zip = classes["@mozilla.org/libjar/zip-reader;1"].createInstance(interfaces.nsIZipReader);
    zip.open(file);
    try {
      function size(name, limit) {
        expect(zip.hasEntry(name), name, "is missing from the translation bundle");
        const entry = zip.getEntry(name);
        expect(!entry.isDirectory && entry.realSize <= limit, name, "exceeds the entry size limit or is a directory");
        return entry.realSize;
      }

      function read(name, length) {
        const stream = zip.getInputStream(name);
        try {
          const binary = classes["@mozilla.org/binaryinputstream;1"].createInstance(interfaces.nsIBinaryInputStream);
          binary.setInputStream(stream);
          const buffer = new ArrayBuffer(length);
          binary.readArrayBuffer(length, buffer);
          return new Uint8Array(buffer);
        }
        finally {
          stream.close();
        }
      }

      const decoder = new TextDecoder("utf-8", { fatal: true });
      function json(name, limit) {
        return JSON.parse(decoder.decode(read(name, size(name, limit))));
      }

      const manifest = json("manifest.json", LIMITS.manifest);
      validateManifest(manifest);
      const status = checkManifest(manifest);
      if (status !== "ready") {
        return { status };
      }
      const document = json("document.json", LIMITS.json);
      const alignment = json("alignment.json", LIMITS.json);
      const { assetPaths } = validateBundle(manifest, document, alignment);
      const assets = new Map();
      let totalImageSize = 0;
      for (const imagePath of assetPaths) {
        const length = size(imagePath, LIMITS.image);
        totalImageSize += length;
        expect(totalImageSize <= LIMITS.images, "Translation images", "exceed the total size limit");
        const bytes = read(imagePath, length);
        assets.set(imagePath, { mime: checkImage(imagePath, bytes), bytes });
      }
      return { status, manifest, document, alignment, assets };
    }
    finally {
      zip.close();
    }
  }

  function taggedBundle(item, source, Zotero, language) {
    if (!item || item.id === source.id || item.libraryID !== source.libraryID
        || item.parentID !== source.parentID || item.deleted
        || item.attachmentLinkMode !== Zotero.Attachments.LINK_MODE_IMPORTED_FILE) {
      return false;
    }
    if (item.attachmentContentType !== "application/zip" && !/\.zip$/i.test(item.attachmentFilename || "")) {
      return false;
    }
    const tags = item.getTags().map(({ tag }) => tag);
    return tags.includes(TAG_PREFIX + source.key)
      && (!tags.some(tag => tag.startsWith(LANGUAGE_PREFIX))
        || tags.some(tag => tag.toLowerCase() === LANGUAGE_PREFIX + language));
  }

  const activeDownloads = new Map();

  async function getBundlePath(Zotero, item, download) {
    const path = await item.getFilePathAsync();
    if (path || !download || !Zotero.Sync?.Storage?.Local.getEnabledForLibrary(item.libraryID)) {
      return path;
    }
    if (!activeDownloads.has(item.id)) {
      const pending = Zotero.Sync.Runner.downloadFile(item).finally(() => activeDownloads.delete(item.id));
      activeDownloads.set(item.id, pending);
    }
    await activeDownloads.get(item.id);
    return item.getFilePathAsync();
  }

  async function loadForItem(Zotero, itemID, { language = LANGUAGE, download = false } = {}) {
    const targetLanguage = language.toLowerCase();
    const source = await Zotero.Items.getAsync(itemID);
    if (!source || !source.isPDFAttachment() || !source.parentID || source.deleted) {
      return { status: "missing" };
    }
    const parent = await Zotero.Items.getAsync(source.parentID);
    if (!parent || parent.deleted || parent.libraryID !== source.libraryID) {
      return { status: "missing" };
    }
    const siblings = await Zotero.Items.getAsync(parent.getAttachments());
    const candidates = siblings.filter(item => taggedBundle(item, source, Zotero, targetLanguage));
    candidates.sort((a, b) => String(b.dateModified || "").localeCompare(String(a.dateModified || "")) || b.id - a.id);
    if (!candidates.length) {
      return { status: "missing" };
    }

    let digest;
    try {
      const sourcePath = await source.getFilePathAsync();
      if (!sourcePath) {
        return { status: "unavailable", reason: "source-file" };
      }
      digest = sha256(Zotero, sourcePath);
    }
    catch (error) {
      Zotero.logError(error);
      return { status: "unavailable", reason: "source-file" };
    }

    const failures = new Set();
    for (const item of candidates) {
      let path;
      try {
        path = await getBundlePath(Zotero, item, download);
      }
      catch (error) {
        Zotero.logError(error);
      }
      if (!path) {
        failures.add("unavailable");
        continue;
      }
      try {
        const result = readZip(Zotero, path, manifest => {
          if (manifest.sourceKey !== source.key) {
            return "invalid";
          }
          if (manifest.language.toLowerCase() !== targetLanguage) {
            return "missing";
          }
          return digest === manifest.sourceSHA256 ? "ready" : "stale";
        });
        if (result.status === "ready") {
          return { ...result, attachmentKey: item.key };
        }
        failures.add(result.status);
      }
      catch (error) {
        Zotero.logError(error);
        failures.add("invalid");
      }
    }

    if (failures.has("unavailable")) {
      return { status: "unavailable", reason: "bundle-file" };
    }
    return { status: ["stale", "invalid"].find(status => failures.has(status)) || "missing" };
  }

  return {
    LIMITS, validateBundle, checkImage, matchSelection, matchSourceGroups,
    resolveSourceGroups, planSourceDestinations, loadForItem,
  };
})();

if (typeof module === "object" && module.exports) {
  module.exports = PaperTandemBundle;
}
