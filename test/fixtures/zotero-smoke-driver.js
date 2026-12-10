// Test add-on loaded only in a disposable Zotero profile.
const stateDir = PathUtils.join(PathUtils.parent(Zotero.Profile.dir), "state");
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const check = (condition, message) => {
  if (!condition) throw new Error(message);
};
async function until(callback, description) {
  for (let attempt = 0; attempt < 200; attempt++) {
    const value = callback();
    if (value) return value;
    await pause(50);
  }
  throw new Error("Timed out: " + description);
}
const write = (file, value) => IOUtils.writeJSON(PathUtils.join(stateDir, file), value);

function startup() {
  void run().catch(error => write("result.json", { error: String(error), stack: error.stack }));
}

async function open(key) {
  const item = await Zotero.Items.getByLibraryAndKeyAsync(Zotero.Libraries.userLibraryID, key);
  const reader = await Zotero.Reader.open(item.id);
  const host = await until(() => reader._iframeWindow?.document.querySelector(".pt-toolbar-toggle") &&
    reader._iframeWindow.document, "PaperTandem toolbar");
  return { reader, item, host, toggle: host.querySelector(".pt-toolbar-toggle") };
}
const translationFrame = host => host.querySelector(".pt-translation-frame");
const statusText = host => translationFrame(host)?.contentDocument?.body?.innerText || "";

async function drag(win, reader, start, end, y = 682) {
  const inner = reader._internalReader._primaryView._iframeWindow;
  const outerRect = reader._iframe.getBoundingClientRect();
  const primaryFrame = reader._iframeWindow.document.querySelector("#primary-view iframe");
  const innerRect = primaryFrame.getBoundingClientRect();
  const page = await inner.PDFViewerApplication.pdfViewer.getPageView(0);
  const getPoint = x => {
    const [left, top] = page.viewport.convertToViewportPoint(x, y);
    const rect = page.div.getBoundingClientRect();
    return [outerRect.left + innerRect.left + rect.left + left,
      outerRect.top + innerRect.top + rect.top + top];
  };
  const a = getPoint(start);
  const b = getPoint(end);
  await dragBetween(win, a, b, [a[0], a[1] + 14]);
}

async function dragTranslation(win, opened, id) {
  const frame = translationFrame(opened.host);
  const content = frame.contentDocument;
  const span = content.querySelector(`[data-pt-target="${id}"]`);
  const text = span.firstChild;
  const range = content.createRange();
  range.setStart(text, 0);
  range.setEnd(text, 2);
  const rect = range.getBoundingClientRect();
  const pill = frame.getBoundingClientRect();
  const outer = opened.reader._iframe.getBoundingClientRect();
  const x = outer.left + pill.left + frame.clientLeft;
  const y = outer.top + pill.top + frame.clientTop + (rect.top + rect.bottom) / 2;
  check(rect.width > 4, "The translation selection spans visible text");
  await dragBetween(win, [x + rect.left + 1, y], [x + rect.right - 1, y]);
  return content.defaultView.getSelection().toString();
}

async function dragBetween(win, a, b, clear) {
  const send = (kind, point) => win.windowUtils.sendMouseEvent(kind, ...point, 0, 1, 0);
  if (clear) {
    send("mousedown", clear);
    send("mouseup", clear);
  }
  send("mousemove", a);
  send("mousedown", a);
  for (let step = 1; step <= 8; step++) {
    send("mousemove", [a[0] + (b[0] - a[0]) * step / 8, a[1]]);
    await pause(30);
  }
  send("mouseup", b);
  await pause(400);
}

async function run() {
  await Zotero.uiReadyPromise;
  await write("ready.json", { version: Zotero.version });
  const inputsPath = PathUtils.join(stateDir, "inputs.json");
  while (!(await IOUtils.exists(inputsPath))) await pause(100);
  const inputs = await IOUtils.readJSON(inputsPath);
  const win = Zotero.getMainWindow();
  win.resizeTo(1340, 970);
  const tools = win.document.getElementById("menu_ToolsPopup");
  tools.dispatchEvent(new win.Event("popupshowing", { bubbles: true }));
  check([...tools.children].some(node => node.getAttribute("label") === "PaperTandem：复制本机同步令牌"),
    "The local-sync credential item should appear in Tools");

  Services.io.offline = true;
  const first = await open(inputs.pdfKey);
  const pdf = first.host.getElementById("split-view");
  const originalWidth = pdf.clientWidth;
  first.toggle.click();
  const article = await until(() => translationFrame(first.host)?.contentDocument?.querySelector("article"),
    "Zotero ZIP load and rendering");
  const pane = article.ownerDocument;
  check(article.textContent.includes("可离线"), "Translated text is visible");
  check(article.querySelector("strong") && article.querySelector("em") && article.querySelector("ol"),
    "Document has native formatting and an ordered list");
  check(pdf.clientWidth < originalWidth && translationFrame(first.host).clientWidth > 200,
    "Original PDF and translated pane share the tab");
  await until(() => article.querySelector("img")?.naturalWidth > 0, "image decoded");

  const divider = first.host.querySelector(".pt-divider");
  const currentWidth = translationFrame(first.host).clientWidth;
  const arrow = Components.utils.cloneInto({ key: "ArrowLeft", bubbles: true }, first.host.defaultView);
  divider.dispatchEvent(new first.host.defaultView.KeyboardEvent("keydown", arrow));
  check(translationFrame(first.host).clientWidth > currentWidth, "Keyboard changes the pane width");
  const note = article.querySelector("button[aria-expanded]");
  note.click();
  check(note.getAttribute("aria-expanded") === "true" && article.textContent.includes("可就地展开"),
    "Footnote expands in context");
  article.querySelector(".pt-image-button, .pt-figure-zoom, button:has(img)").click();
  const zoom = pane.querySelector("dialog");
  check(zoom?.open, "The image preview opens");
  zoom.querySelector("button[aria-label]").click();
  check(!zoom.open, "The image preview closes");

  const view = first.reader._internalReader._primaryView;
  await until(() => view?._iframeWindow?.PDFViewerApplication?.pdfViewer?.getPageView(0)?.div,
    "PDF page loaded");
  await pause(700);
  check(first.item.getAnnotations().length === 0, "Fixture begins without native annotations");
  const sourceToggle = pane.querySelector(".pt-source-toggle");
  check(sourceToggle && !sourceToggle.checked, "The whole-original option defaults to off");
  await drag(win, first.reader, 75, 125);
  const highlights = () => [...article.querySelectorAll(".pt-current")].map(node => node.dataset.ptTarget);
  check(highlights().includes("s1") && !highlights().includes("s2"),
    "Native PDF drag highlights the matching sentence only. Targets: " + highlights().join(","));
  check(!pane.querySelector(".pt-source-text")?.textContent.trim(), "The default follow experience shows only the translation");
  sourceToggle.click();
  await drag(win, first.reader, 75, 130);
  const original = "The method works offline.";
  await until(() => pane.querySelector(".pt-source-text")?.textContent === original, "whole source excerpt");
  const partial = view._selectionRanges[0].text;
  check(original.startsWith(partial) && original !== partial, "The native selection still contains only the dragged words");
  check(first.item.getAnnotations().length === 0, "Following a selection does not save a native annotation");
  const popup = await until(() => first.host.querySelector(".selection-popup"), "native selection popup");
  const nativeHighlight = popup.querySelector(".colors .color-button");
  check(nativeHighlight, "The native selection popup retains its Highlight action");
  nativeHighlight.click();
  await until(() => first.item.getAnnotations().length === 1, "native annotation save");
  check(first.item.getAnnotations()[0].annotationText === partial, "Native highlighting still saves only the dragged words");
  pane.querySelector(".pt-source-copy").click();
  await until(() => pane.querySelector(".pt-source-feedback")?.textContent === "已复制原文", "native clipboard write");

  await drag(win, first.reader, 135, 345);
  check(highlights().includes("s1") && highlights().includes("s2"), "A multi-sentence PDF selection matches both groups");
  await drag(win, first.reader, 353, 420, 653);
  check(highlights().join(",") === "s4", "Identical text in the adjacent column matches its own translation");

  pane.querySelector(".pt-scroll").scrollTop = 0;
  const reverseText = await dragTranslation(win, first, "s2");
  check(reverseText === "译文", "Selecting on the right preserves the translated text range");
  await until(() => view._highlightedPosition?.rects[0]?.[0] === 222, "native reverse temporary rectangle");
  check(first.item.getAnnotations().length === 1, "Reverse location creates no extra Zotero annotation");
  await until(() => !view._highlightedPosition, "reverse location indicator expires");

  const follow = pane.querySelector(".pt-follow input");
  follow.click();
  const viewport = pane.querySelector(".pt-scroll");
  const pausedScroll = viewport.scrollTop;
  const prior = highlights().join(",");
  await drag(win, first.reader, 225, 285);
  check(!follow.checked && viewport.scrollTop === pausedScroll && highlights().join(",") === prior,
    "Pausing leaves the translated reading position intact");
  pane.querySelector(".pt-scroll").scrollTop = 0;
  await dragTranslation(win, first, "s2");
  check(!view._highlightedPosition, "Paused follow leaves the PDF alone after selecting a translation");
  pane.querySelector(".pt-source-locate").click();
  await until(() => view._highlightedPosition?.rects[0]?.[0] === 222, "manual source location while follow is paused");
  follow.click();

  const second = await open(inputs.otherKey);
  check(second.toggle.getAttribute("aria-pressed") === "false", "Each tab starts closed independently");
  second.toggle.click();
  await until(() => statusText(second.host).includes("还没有译文"), "missing-bundle UX on second PDF");
  check(first.toggle.getAttribute("aria-pressed") === "true", "Opening the second PDF preserves the first tab state");
  second.toggle.click();
  check(second.toggle.getAttribute("aria-pressed") === "false", "Close via toolbar");
  win.Zotero_Tabs.select(first.reader.tabID);
  first.toggle.click();
  await until(() => pdf.clientWidth === originalWidth, "PDF full width restored");
  const pdfPath = await first.item.getFilePathAsync();
  const pdfBytes = await IOUtils.read(pdfPath);
  try {
    const change = new TextEncoder().encode("\n% revised source PDF");
    const revised = new Uint8Array(pdfBytes.length + change.length);
    revised.set(pdfBytes);
    revised.set(change, pdfBytes.length);
    await IOUtils.write(pdfPath, revised);
    first.toggle.click();
    await until(() => statusText(first.host).includes("译文需要重新对齐"), "stale source PDF feedback");
  } finally {
    await IOUtils.write(pdfPath, pdfBytes);
  }
  translationFrame(first.host).contentDocument.querySelector(".pt-message button").click();
  await until(() => translationFrame(first.host)?.contentDocument?.querySelector("article"), "recheck translation");
  await drag(win, first.reader, 225, 285);
  check(translationFrame(first.host).contentDocument.querySelector('[data-pt-target="s2"].pt-current'),
    "Reopening restores follow and highlights the second sentence");
  await write("result.json", { version: Zotero.version, originalWidth, splitWidth: pdf.clientWidth,
    annotationCount: first.item.getAnnotations().length, checks: [
      "Tools menu", "stored ZIP read offline", "rich text", "image decoding and preview", "keyboard resizing",
      "inline footnote", "native drag for partial and multiple sentences", "duplicate across columns",
      "native partial annotation", "whole source excerpt and native copy", "reverse selection preserves right range",
      "temporary source highlight", "manual location while paused", "independent tabs", "missing and stale states",
      "restore and recheck",
    ] });
}
