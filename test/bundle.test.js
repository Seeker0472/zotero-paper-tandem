const test = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const {
  LIMITS, validateBundle, checkImage, matchSelection, matchSourceGroups,
  resolveSourceGroups, planSourceDestinations, loadForItem,
} = require("../addon/bundle.js");

const sourceBytes = Buffer.from("%PDF-1.7 synthetic source");
const sourceSHA256 = createHash("sha256").update(sourceBytes).digest("hex");
const sourceKey = "7BST93WD";
const bundleKey = "7ARCNHXY";
const png = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10);

function fixture() {
  return {
    manifest: { version: 1, sourceKey, sourceSHA256, language: "zh-CN" },
    document: {
      title: "扩散实验",
      blocks: [
        {
          id: "p1", type: "paragraph",
          groups: [{
            id: "s1", content: [
              "测量",
              { type: "em", content: ["粒子浓度"] },
              { type: "formula", text: "ρ", image: "images/inline.png" },
              { type: "sub", content: ["0"] },
              { type: "footnote", id: "fn1", label: "1" },
              "。",
            ],
          }],
        },
        {
          id: "fig1", type: "figure", label: "图 1", image: "images/plots/fig.png",
          caption: [{ id: "fig1-caption", content: ["扩散实验的结果。"] }],
          location: { pageIndex: 1, rects: [[10, 10, 50, 50]] },
        },
        {
          id: "list", type: "list", ordered: false,
          items: [{ id: "list1", groups: [{ id: "list1-s1", content: ["数据清洗。"] }] }],
        },
      ],
      footnotes: [{ id: "fn1", label: "1", groups: [{ id: "fn1-s1", content: ["初始浓度。"] }] }],
    },
    alignment: {
      groups: [
        { id: "orig1", sourceText: "Particle density.", targets: ["s1"], locations: [{ pageIndex: 0 }] },
        { id: "origfig", sourceText: "", targets: ["fig1"], locations: [], granularity: "region" },
        { id: "origcap", sourceText: "Diffusion results.", targets: ["fig1-caption"], locations: [] },
        { id: "origfn", sourceText: "Initial concentration.", targets: ["fn1-s1"], locations: [] },
      ],
    },
  };
}

function validate(data, options) {
  return validateBundle(data.manifest, data.document, data.alignment, options);
}

test("validates translated inline content, notes, a raster figure and its caption", () => {
  const data = fixture();
  const expectedAssets = ["images/inline.png", "images/plots/fig.png"];
  assert.deepEqual(validate(data, { hasAsset: name => expectedAssets.includes(name) }).assetPaths, expectedAssets);
  assert.throws(() => validate(data, { hasAsset: () => false }), /images\/inline.png is missing/);
  assert.equal(checkImage("images/inline.png", png), "image/png");
  assert.throws(() => checkImage("images/inline.jpg", png), /expected raster image/);
});

test("rejects unsupported versions, malformed coordinates and dangling references", () => {
  const checks = [
    [data => data.manifest.version++, /manifest.version/],
    [data => { data.manifest.sourceSHA256 = "a".repeat(63); }, /sourceSHA256/],
    [data => { data.manifest.sourceKey = "ABCD0123"; }, /sourceKey/],
    [data => { data.document.blocks[1].id = "s1"; }, /duplicates ID s1/],
    [data => { data.document.blocks[1].caption[0].content = ["⟦PT1⟧"]; }, /unresolved translation placeholder/],
    [data => { data.document.blocks[1].location.rects = [[50, 10, 10, 50]]; }, /finite PDF coordinates/],
    [data => { data.document.blocks[1].location.pageIndex = -1; }, /pageIndex/],
    [data => { data.document.blocks[1].image = "images/../outside.png"; }, /Image path/],
    [data => { data.document.blocks[1].image = "https:\/\/example.invalid\/figure.png"; }, /Image path/],
    [data => { data.document.blocks[1].image = "images/figure.svg"; }, /filename extension/],
    [data => { data.document.blocks[1].image = "images/K.png"; }, /Image path/],
    [data => { data.document.footnotes = []; }, /no matching footnote/],
    [data => { data.alignment.groups[0].targets = ["lost"]; }, /unknown document ID lost/],
    [data => { data.alignment.groups[0].targets = ["s1", "s1"]; }, /duplicates ID s1/],
    [data => { data.alignment.groups[0].sourceText = ""; }, /sourceText/],
  ];
  for (const [change, error] of checks) {
    const data = fixture();
    change(data);
    assert.throws(() => validate(data), error);
  }
});

function entry(target, sourceText, locations, granularity = "sentence") {
  return { id: "src-" + target, sourceText, targets: [target], locations, granularity };
}

function onPage(pageIndex, ...rects) {
  return { pageIndex, rects };
}

test("matches half a sentence and distinguishes identical text across columns and lines", () => {
  const alignment = { groups: [
    entry("left", "Repeated sentence.", [onPage(0, [12, 200, 170, 210], [12, 188, 58, 198])]),
    entry("right", "Repeated sentence.", [onPage(0, [198, 200, 356, 210])]),
    entry("beneath", "Repeated sentence.", [onPage(0, [12, 177, 175, 187])]),
  ] };
  assert.deepEqual(matchSelection(alignment, { text: "Repeated", position: onPage(0, [211, 201, 250, 211]) }), ["right"]);
  assert.deepEqual(matchSelection(alignment, { text: "sentence", position: onPage(0, [28, 187, 49, 197]) }), ["left"]);
  assert.deepEqual(matchSelection(alignment, { text: "Repeated", position: onPage(0, [178, 200, 188, 210]) }), []);
});

test("returns all intersected sentence groups in reading order across native and explicit pages", () => {
  const alignment = { groups: [
    entry("second", "Sentence two.", [onPage(4, [12, 8, 70, 18]), onPage(5, [10, 550, 80, 560])]),
    entry("third", "Sentence three.", [onPage(5, [12, 536, 83, 546])]),
    entry("fourth", "Sentence four.", [onPage(6, [12, 548, 72, 560])]),
  ] };
  const position = {
    ...onPage(4, [20, 8, 70, 18]),
    nextPageRects: [[10, 550, 80, 560], [12, 536, 33, 546]],
  };
  assert.deepEqual(matchSelection(alignment, { position }), ["second", "third"]);
  const ranges = [
    { position: onPage(6, [12, 550, 40, 560]) },
    { position: onPage(4, [40, 9, 69, 18]) },
    { position: onPage(5, [12, 537, 36, 546], [16, 551, 38, 559]) },
  ];
  assert.deepEqual(matchSelection(alignment, { ranges }), ["second", "third", "fourth"]);
});

test("uses paragraph and region positions when the selected rect has no sentence-level match", () => {
  const alignment = { groups: [
    entry("s2", "Sentence.", [onPage(0, [40, 400, 110, 410])]),
    entry("p1", "First sentence. Sentence.", [onPage(0, [20, 385, 145, 415])], "paragraph"),
    entry("fig1", "", [onPage(0, [155, 220, 360, 395])], "region"),
  ] };
  assert.deepEqual(matchSelection(alignment, { position: onPage(0, [55, 400, 82, 410]) }), ["s2"]);
  assert.deepEqual(matchSelection(alignment, { position: onPage(0, [42, 387, 78, 397]) }), ["p1"]);
  assert.deepEqual(matchSelection(alignment, { position: onPage(0, [160, 385, 170, 397]) }), ["fig1"]);
});

test("text fallback normalizes PDF ligatures and preserves uncertainty about repeated phrases", () => {
  const alignment = { groups: [
    entry("otherpage", "A ﬁnding about thermo-dynamics.", [onPage(0)]),
    entry("ligature", "A ﬁnding about thermodynamics.", [onPage(1)]),
    entry("repeat1", "Identical phrase.", [onPage(1)]),
    entry("repeat2", "Identical phrase.", [onPage(1)]),
    entry("paragraph", "A paragraph with an identical phrase.", [onPage(1)], "paragraph"),
  ] };
  assert.deepEqual(matchSelection(alignment, { text: "finding about thermo-\ndynamics", position: onPage(1, [20, 20, 40, 30]) }), ["ligature"]);
  assert.deepEqual(matchSelection(alignment, { text: "identical phrase.", position: onPage(1) }), ["paragraph"]);
  assert.deepEqual(matchSelection(alignment, { text: "ding", position: onPage(1) }), []);
});

test("combined native cross-page text cannot confirm a page-only match", () => {
  const alignment = { groups: [
    { id: "one", sourceText: "The repeated sentence.", targets: ["first"], locations: [{ pageIndex: 0 }] },
    { id: "two", sourceText: "The repeated sentence.", targets: ["second"],
      locations: [{ pageIndex: 1, rects: [[60, 657, 150, 668]] }] },
  ] };
  assert.deepEqual(matchSelection(alignment, {
    text: "A different sentence. The repeated sentence.",
    position: { pageIndex: 0, rects: [[60, 90, 140, 101]], nextPageRects: [[60, 657, 150, 668]] },
  }), ["second"]);
});

test("forward results retain original wording, locations and granularity for source previews", () => {
  const sentence = entry("s1", "The ﬁrst sentence.", [onPage(0, [20, 200, 120, 210])]);
  sentence.targets.push("split");
  const paragraph = entry("p1", "A second paragraph.", [onPage(0, [20, 160, 130, 185])], "paragraph");
  const region = entry("fig1", "", [onPage(1, [20, 100, 130, 160])], "region");
  const alignment = { groups: [sentence, paragraph, region] };
  const selection = {
    ranges: [
      { position: onPage(0, [25, 201, 80, 209], [25, 166, 45, 177]) },
      { position: onPage(1, [25, 110, 120, 150]) },
    ],
  };
  assert.deepEqual(matchSourceGroups(alignment, selection), [sentence, paragraph, region]);
  assert.deepEqual(matchSelection(alignment, selection), ["s1", "split", "p1", "fig1"]);
});

test("reverse lookup uses explicit IDs and retains merged and split groups in reading order", () => {
  const left = entry("division-a", "A repeated sentence.", [onPage(0, [12, 200, 75, 210])]);
  left.targets.push("division-b", "merged");
  const right = entry("merged", "A repeated sentence.", [onPage(0, [192, 200, 250, 210])]);
  const alignment = { groups: [left, right] };
  assert.deepEqual(resolveSourceGroups(alignment, ["division-b"]), [left]);
  assert.deepEqual(resolveSourceGroups(alignment, ["merged"]), [left, right]);
  assert.deepEqual(resolveSourceGroups(alignment, ["merged", "division-b", { id: "division-a" }]), [left, right]);
  assert.deepEqual(resolveSourceGroups(alignment, ["unknown"]), []);
  assert.deepEqual(planSourceDestinations(resolveSourceGroups(alignment, ["merged"])), [
    { pageIndices: [0], destination: { position: onPage(0, [12, 200, 75, 210], [192, 200, 250, 210]) } },
  ]);
});

test("falls back to the nearest positioned ancestor without losing explicit page hints", () => {
  const noPosition = entry("s1", "Known source without a location.", []);
  const pageOnly = entry("s2", "Known source and page.", [{ pageIndex: 3 }]);
  const paragraph = entry("p1", "The paragraph source.", [onPage(2, [20, 160, 130, 185])], "paragraph");
  const unrelated = entry("p1", "Another unpositioned fragment.", [], "paragraph");
  const figure = entry("fig1", "", [onPage(4, [25, 20, 180, 110])], "region");
  const alignment = { groups: [noPosition, pageOnly, paragraph, unrelated, figure] };
  assert.deepEqual(resolveSourceGroups(alignment, [{ id: "s1", ancestors: ["p1", "fig1"] }]), [paragraph]);
  assert.deepEqual(resolveSourceGroups(alignment, [{ id: "s2", ancestors: ["p1", "fig1"] }]), [pageOnly]);
  assert.deepEqual(resolveSourceGroups(alignment, [{ id: "cap1", ancestors: ["unknown", "fig1"] }]), [figure]);
  assert.deepEqual(resolveSourceGroups(alignment, ["s1"]), [noPosition]);
  assert.deepEqual(planSourceDestinations([noPosition]), []);
});

test("plans transient native PDF positions for consecutive pages, gaps and page-only locations", () => {
  const bottom = [12, 8, 70, 18];
  const top = [15, 550, 80, 560];
  const secondLine = [15, 535, 48, 545];
  const across = entry("s1", "Across pages.", [onPage(5, top), onPage(4, bottom), onPage(5, secondLine)]);
  const line = entry("s2", "Another match.", [onPage(5, top), onPage(6, top)]);
  const noRect = entry("s3", "Page only.", [onPage(8), { pageIndex: 9 }]);
  const later = entry("s4", "A later page.", [onPage(10, top)]);

  assert.deepEqual(planSourceDestinations([across, line, noRect, later]), [
    { pageIndices: [4, 5], destination: { position: { ...onPage(4, bottom), nextPageRects: [top, secondLine] } } },
    { pageIndices: [6], destination: { position: onPage(6, top) } },
    { pageIndices: [8], destination: { pageIndex: 8 } },
    { pageIndices: [9], destination: { pageIndex: 9 } },
    { pageIndices: [10], destination: { position: onPage(10, top) } },
  ]);
});

function simulatedZotero(t) {
  const packages = new Map();
  const files = new Map([["source.pdf", { bytes: sourceBytes }]]);
  const items = new Map();
  const closed = [];
  const errors = [];
  const downloads = [];
  const paths = new Map();
  const parent = { id: 1, libraryID: 1, getAttachments: () => [...packages.keys()] };
  const source = {
    id: 2, key: sourceKey, libraryID: 1, parentID: 1,
    isPDFAttachment: () => true,
    getFilePathAsync: async () => files.has("source.pdf") && "source.pdf",
  };
  items.set(parent.id, parent);
  items.set(source.id, source);
  const Zotero = {
    Items: { getAsync: async ids => Array.isArray(ids) ? ids.map(id => items.get(id)) : items.get(ids) || false },
    Attachments: { LINK_MODE_IMPORTED_FILE: 0 },
    File: { pathToFile: name => ({ name, fileSize: files.get(name)?.size || 0 }) },
    logError: error => errors.push(error),
    Sync: {
      Storage: { Local: { getEnabledForLibrary: () => true } },
      Runner: { downloadFile: async item => {
        downloads.push(item.id);
        paths.set(item.id, packages.get(item.id));
      } },
    },
  };

  const adapters = {
    "@mozilla.org/network/file-input-stream;1": () => ({
      init(file) { this.bytes = files.get(file.name).bytes; },
      close() { closed.push("source"); },
    }),
    "@mozilla.org/security/hash;1": () => ({
      SHA256: 4,
      init(algorithm) { assert.equal(algorithm, this.SHA256); },
      updateFromStream(stream) { this.digest = createHash("sha256").update(stream.bytes); },
      finish() { return this.digest.digest("latin1"); },
    }),
    "@mozilla.org/libjar/zip-reader;1": () => ({
      open(file) { this.file = file; this.entries = files.get(file.name).entries; },
      hasEntry(name) { return this.entries.has(name); },
      getEntry(name) { return { realSize: files.get(this.file.name).sizes?.[name] ?? this.entries.get(name).length }; },
      getInputStream(name) {
        return { bytes: this.entries.get(name), close: () => closed.push(name) };
      },
      close() { closed.push(this.file.name); },
    }),
    "@mozilla.org/binaryinputstream;1": () => ({
      setInputStream(stream) { this.bytes = stream.bytes; },
      readArrayBuffer(length, buffer) {
        assert.equal(length, this.bytes.length);
        new Uint8Array(buffer).set(this.bytes);
      },
    }),
  };
  global.Components = {
    classes: Object.fromEntries(Object.entries(adapters).map(([key, createInstance]) => [key, { createInstance }])),
    interfaces: {},
  };
  t.after(() => { delete global.Components; });

  function addBundle({ id = 3, data = fixture(), local = true, sizes, size, tags, ...fields } = {}) {
    const path = `bundle-${id}.zip`;
    const item = {
      id, key: bundleKey, libraryID: 1, parentID: 1, attachmentLinkMode: 0,
      attachmentContentType: "application/zip",
      getTags: () => (tags || ["paper-tandem:pdf:" + sourceKey]).map(tag => ({ tag })),
      getFilePathAsync: async () => paths.get(id) || false,
      ...fields,
    };
    packages.set(item.id, path);
    items.set(item.id, item);
    files.set(path, {
      entries: new Map([
        ["manifest.json", Buffer.from(JSON.stringify(data.manifest))],
        ["document.json", Buffer.from(JSON.stringify(data.document))],
        ["alignment.json", Buffer.from(JSON.stringify(data.alignment))],
        ["images/inline.png", png],
        ["images/plots/fig.png", png],
      ]),
      size,
      sizes,
    });
    if (local) {
      paths.set(item.id, path);
    }
  }

  return { Zotero, addBundle, files, closed, errors, downloads };
}

test("discovers only stored ZIP siblings for the source key and reads validated ZIP bytes", async t => {
  const { Zotero, addBundle, closed } = simulatedZotero(t);
  addBundle({ id: 3, libraryID: 2 });
  addBundle({ id: 4, parentID: 2 });
  addBundle({ id: 5, attachmentLinkMode: 2 });
  addBundle({ id: 6, tags: ["paper-tandem:pdf:7DPQRS89"] });
  addBundle({ id: 7, tags: ["paper-tandem:pdf:" + sourceKey, "paper-tandem:language:ja"] });
  addBundle({ id: 8, deleted: true });
  assert.deepEqual(await loadForItem(Zotero, 2), { status: "missing" });
  assert.deepEqual(await loadForItem(Zotero, 999), { status: "missing" });
  addBundle({ id: 9, attachmentContentType: "application/octet-stream", attachmentFilename: "translation.zip" });
  const result = await loadForItem(Zotero, 2);
  assert.equal(result.status, "ready");
  assert.equal(result.attachmentKey, bundleKey);
  assert.deepEqual(result.assets.get("images/plots/fig.png"), { mime: "image/png", bytes: png });
  assert.deepEqual(closed, ["source", "manifest.json", "document.json", "alignment.json",
    "images/inline.png", "images/plots/fig.png", "bundle-9.zip"]);
});

test("avoids using a stale or differently localized package and picks another valid sibling", async t => {
  const { Zotero, addBundle, files } = simulatedZotero(t);
  const stale = fixture();
  stale.manifest.sourceSHA256 = "a".repeat(64);
  const wrongLanguage = fixture();
  wrongLanguage.manifest.language = "ja";
  addBundle({ id: 3, data: stale });
  addBundle({ id: 4, data: wrongLanguage });
  assert.deepEqual(await loadForItem(Zotero, 2), { status: "stale" });
  addBundle({ id: 5 });
  assert.equal((await loadForItem(Zotero, 2)).status, "ready");
  files.set("source.pdf", { bytes: Buffer.from("%PDF-1.7 replaced source") });
  assert.deepEqual(await loadForItem(Zotero, 2), { status: "stale" });
});

test("uses native stored-file download only after an explicit request, coalescing parallel requests", async t => {
  const { Zotero, addBundle, downloads, files } = simulatedZotero(t);
  addBundle({ local: false });
  assert.deepEqual(await loadForItem(Zotero, 2), { status: "unavailable", reason: "bundle-file" });
  assert.deepEqual(downloads, []);
  const [one, two] = await Promise.all([loadForItem(Zotero, 2, { download: true }), loadForItem(Zotero, 2, { download: true })]);
  assert.equal(one.status, "ready");
  assert.equal(two.status, "ready");
  assert.deepEqual(downloads, [3]);
  files.delete("source.pdf");
  assert.deepEqual(await loadForItem(Zotero, 2), { status: "unavailable", reason: "source-file" });
});

test("rejects oversized and incorrectly keyed ZIPs and closes opened archives", async t => {
  const { Zotero, addBundle, closed, errors } = simulatedZotero(t);
  addBundle({ id: 3, sizes: { "document.json": LIMITS.json + 1 } });
  addBundle({ id: 4, size: LIMITS.archive + 1 });
  const mislabelled = fixture();
  mislabelled.manifest.sourceKey = "7DPQRS89";
  addBundle({ id: 5, data: mislabelled });
  assert.deepEqual(await loadForItem(Zotero, 2), { status: "invalid" });
  assert.equal(errors.length, 2);
  assert.deepEqual(closed, ["source", "manifest.json", "bundle-5.zip", "manifest.json", "bundle-3.zip"]);
});
