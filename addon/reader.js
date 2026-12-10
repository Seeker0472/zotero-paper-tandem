/* global Components, Zotero, PaperTandemBundle */
var PaperTandemReader = (() => {
  const readers = new Map();
  const panelID = "paper-tandem-panel";
  const messages = {
    loading: ["正在打开译文", "正在检查源 PDF 和译文包。"],
    missing: ["此 PDF 还没有译文", "请为这个 PDF 生成中文译文包，并将它添加到同一论文条目。"],
    unavailable: ["译文包尚未下载", "可用 Zotero 的文件同步下载译文包。已下载的译文可离线阅读。"],
    sourceUnavailable: ["无法核对源 PDF", "请确认原 PDF 已下载且仍可读取，再重新检查。"],
    stale: ["译文需要重新对齐", "源 PDF 的内容已变化。请为当前版本重新生成译文包。"],
    invalid: ["无法打开译文包", "译文包可能不完整或格式不受支持。请重新生成或下载后重试。"],
  };
  let stylesheet;

  function element(doc, tag, className, text) {
    const node = doc.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  }

  function button(doc, className, text, onClick) {
    const node = element(doc, "button", className, text);
    node.type = "button";
    node.addEventListener("click", onClick);
    return node;
  }

  // Pass WebIDL dictionaries through the reader window's Gecko compartment.
  function windowValue(view, value) {
    return typeof Components !== "undefined" && Components.utils
      ? Components.utils.cloneInto(value, view)
      : value;
  }

  function addStyles(doc) {
    const style = element(doc, "style");
    style.textContent = stylesheet;
    doc.head.append(style);
    return style;
  }

  class ReaderPanel {
    constructor(reader, hostDoc) {
      this.reader = reader;
      this.hostDoc = hostDoc;
      this.style = addStyles(hostDoc);
      this.request = 0;
      this.highlighted = [];
      this.open = false;
      this.urls = new Map();
      this.onUnload = () => {
        this.destroy();
        readers.delete(reader);
      };
      hostDoc.defaultView.addEventListener("pagehide", this.onUnload);
    }

    addToolbarButton(append) {
      if (!this.toggle) {
        this.toggle = button(this.hostDoc, "toolbar-button pt-toolbar-toggle", "双语对照", () => {
          if (this.open) this.close();
          else this.show();
        });
        this.toggle.tabIndex = -1;
        this.toggle.dataset.tabstop = "1";
        this.toggle.title = "在原 PDF 旁打开或关闭中文译文";
        this.toggle.setAttribute("aria-controls", panelID);
        this.toggle.setAttribute("aria-pressed", "false");
      }
      append(this.toggle);
    }

    createPane() {
      const doc = this.hostDoc;
      this.divider = element(doc, "div", "pt-divider");
      this.divider.tabIndex = 0;
      this.divider.dataset.tabstop = "1";
      this.divider.setAttribute("role", "separator");
      this.divider.setAttribute("aria-orientation", "vertical");
      this.divider.setAttribute("aria-label", "调整译文栏宽度");
      this.divider.setAttribute("aria-controls", panelID);
      this.frame = element(doc, "iframe", "pt-translation-frame");
      this.frame.id = panelID;
      this.frame.title = "中文译文";
      this.frame.tabIndex = 0;
      this.frame.dataset.tabstop = "1";
      this.frame.srcdoc = "<!doctype html><html><head></head><body></body></html>";
      this.frame.addEventListener("load", () => {
        if (!this.frame.isConnected || this.doc) return;
        this.initPane();
        if (this.open) this.openContent();
      });
      doc.body.append(this.divider, this.frame);
    }

    initPane() {
      const doc = this.hostDoc;
      this.doc = this.frame.contentDocument;
      this.doc.documentElement.lang = "zh-CN";
      this.doc.documentElement.classList.add("pt-translation");
      addStyles(this.doc);

      const syncTheme = () => {
        this.doc.documentElement.dataset.colorScheme = doc.documentElement.dataset.colorScheme || "";
      };
      syncTheme();
      this.themeObserver = new doc.defaultView.MutationObserver(syncTheme);
      this.themeObserver.observe(doc.documentElement, windowValue(doc.defaultView, {
        attributes: true, attributeFilter: ["data-color-scheme"],
      }));
      this.connectDivider();

      const shell = element(this.doc, "main", "pt-shell");
      const header = element(this.doc, "header", "pt-header");
      const title = element(this.doc, "h1", "pt-pane-title", "中文译文");
      const actions = element(this.doc, "div", "pt-header-actions");
      const followLabel = element(this.doc, "label", "pt-follow");
      this.follow = element(this.doc, "input");
      this.follow.type = "checkbox";
      this.follow.addEventListener("change", () => {
        this.pendingSelection = null;
        this.showFollowStatus();
      });
      followLabel.append(this.follow, "跟随选区");
      const sourceLabel = element(this.doc, "label", "pt-follow");
      this.sourceToggle = element(this.doc, "input", "pt-source-toggle");
      this.sourceToggle.type = "checkbox";
      this.sourceToggle.addEventListener("change", () => this.updateSourceCard());
      sourceLabel.append(this.sourceToggle, "显示原文整句");
      const close = button(this.doc, "pt-close", "×", () => this.close(true));
      close.setAttribute("aria-label", "关闭译文栏");
      close.title = "关闭译文栏";
      actions.append(followLabel, sourceLabel);
      header.append(title, actions, close);
      this.status = element(this.doc, "div", "pt-follow-status");
      this.status.setAttribute("role", "status");
      this.scroll = element(this.doc, "div", "pt-scroll");
      this.scroll.tabIndex = 0;
      this.scroll.setAttribute("role", "region");
      this.scroll.setAttribute("aria-label", "译文内容");
      shell.append(header, this.status, this.scroll, this.createSourceCard());
      this.doc.body.append(shell);
      this.connectTranslationSelection();
      this.doc.addEventListener("keydown", event => {
        if (event.key === "Escape" && !this.preview?.open && !event.defaultPrevented) {
          event.preventDefault();
          if (this.sourceCard.hidden) this.close(true);
          else this.clearSourceCard();
        }
      });
    }

    createSourceCard() {
      this.sourceCard = element(this.doc, "aside", "pt-source-card");
      this.sourceCard.hidden = true;
      this.sourceCard.setAttribute("aria-label", "对应原文");
      const header = element(this.doc, "div", "pt-source-actions");
      header.append(element(this.doc, "strong", "pt-source-label", "对应原文"));
      this.sourceCopy = button(this.doc, "pt-action pt-source-copy", "复制原文", () => this.copySource());
      this.sourceLocate = button(this.doc, "pt-action pt-source-locate", "定位原句", () => this.locateSource());
      this.sourceNext = button(this.doc, "pt-action pt-source-next", "下一处", () => {
        const preview = this.sourcePreview;
        preview.index = (preview.index + 1) % preview.destinations.length;
        void this.locateSource();
      });
      const close = button(this.doc, "pt-close", "×", () => this.clearSourceCard());
      close.setAttribute("aria-label", "关闭对应原文");
      header.append(this.sourceCopy, this.sourceLocate, this.sourceNext, close);
      this.sourceText = element(this.doc, "p", "pt-source-text");
      this.sourceText.dir = "auto";
      this.sourceFeedback = element(this.doc, "div", "pt-source-feedback");
      this.sourceFeedback.setAttribute("role", "status");
      this.sourceCard.append(header, this.sourceText, this.sourceFeedback);
      return this.sourceCard;
    }

    connectTranslationSelection() {
      let pointer;
      this.scroll.addEventListener("pointerdown", event => {
        if (event.button === 0 && this.article?.contains(event.target) && !event.target.closest("button")) {
          pointer = event.pointerId;
        }
      });
      this.doc.addEventListener("pointercancel", event => {
        if (event.pointerId === pointer) pointer = undefined;
      });
      this.doc.addEventListener("pointerup", event => {
        if (event.pointerId !== pointer) return;
        pointer = undefined;
        this.doc.defaultView.setTimeout(() => this.followTranslationSelection(), 0);
      });
      this.doc.addEventListener("keyup", event => {
        if (event.shiftKey && /^(Arrow(Left|Right|Up|Down)|Home|End|Page(Up|Down))$/.test(event.key)) {
          this.followTranslationSelection();
        }
      });
      this.scroll.addEventListener("scroll", () => this.placeSourceCard());
      this.doc.defaultView.addEventListener("resize", () => this.placeSourceCard());
    }

    translationTargets(range) {
      const nodes = this.doc.createTreeWalker(range.commonAncestorContainer, this.doc.defaultView.NodeFilter.SHOW_TEXT);
      const targets = new Map();
      const noteAt = node => (node.nodeType === 1 ? node : node.parentElement)?.closest(".pt-footnote");
      const endpointNotes = [noteAt(range.startContainer), noteAt(range.endContainer)];
      let node = nodes.currentNode.nodeType === 3 ? nodes.currentNode : nodes.nextNode();
      for (; node; node = nodes.nextNode()) {
        if (!range.intersectsNode(node) || node.parentElement.closest("button, [hidden]")) continue;
        const start = node === range.startContainer ? range.startOffset : 0;
        const end = node === range.endContainer ? range.endOffset : node.length;
        if (!node.data.slice(start, end).trim()) continue;

        const note = noteAt(node);
        if (note && !endpointNotes.includes(note)) continue;
        const ids = [];
        for (let parent = node.parentElement; parent && parent !== this.article; parent = parent.parentElement) {
          if (parent.dataset.ptTarget) ids.push(parent.dataset.ptTarget);
          if (parent === note) break;
        }
        const [id, ...ancestors] = ids;
        if (id && !targets.has(id)) targets.set(id, { id, ancestors });
      }
      return [...targets.values()];
    }

    followTranslationSelection() {
      if (!this.open || !this.bundle || !this.article) return;
      const selection = this.doc.getSelection();
      if (!selection?.rangeCount || selection.isCollapsed
        || !this.article.contains(selection.anchorNode) || !this.article.contains(selection.focusNode)) {
        if (this.sourcePreview?.origin === "translation") this.clearSourceCard();
        return;
      }
      const range = selection.getRangeAt(0);
      const groups = PaperTandemBundle.resolveSourceGroups(this.bundle.alignment, this.translationTargets(range));
      if (this.follow.checked && groups.length) this.clearHighlights();
      this.setSourcePreview(groups, "translation", range.cloneRange());
      if (this.follow.checked) void this.locateSource();
    }

    setSourcePreview(groups, origin, anchor) {
      if (groups.length === 0) {
        this.clearSourceCard();
        return;
      }
      this.sourcePreview = {
        origin, anchor, index: 0,
        destinations: PaperTandemBundle.planSourceDestinations(groups),
        hasSentence: groups.some(group => !group.granularity || group.granularity === "sentence"),
        text: groups.filter(group => !group.granularity || group.granularity === "sentence")
          .map(group => group.sourceText.trim()).filter(Boolean).join("\n\n"),
      };
      this.sourceFeedback.textContent = "";
      this.updateSourceCard();
    }

    clearSourceCard() {
      this.sourcePreview = null;
      if (this.sourceCard) this.sourceCard.hidden = true;
    }

    updateSourceCard() {
      const preview = this.sourcePreview;
      const excerpt = this.sourceToggle.checked ? preview?.text : "";
      const destination = preview?.destinations[preview.index];
      this.sourceCard.hidden = !excerpt && (!destination || preview.origin === "pdf");
      this.sourceText.textContent = excerpt || "";
      this.sourceText.hidden = !excerpt;
      this.sourceCopy.hidden = !excerpt;
      if (this.sourceCard.hidden) return;
      this.sourceLocate.hidden = !destination;
      this.sourceLocate.textContent = destination?.destination.position
        ? preview.hasSentence ? "定位原句" : "定位原段"
        : "查看原页";
      this.sourceNext.hidden = preview.destinations.length < 2;
      this.placeSourceCard();
    }

    placeSourceCard() {
      if (this.sourceCard.hidden) return;
      const viewport = this.scroll.getBoundingClientRect();
      const rect = this.sourcePreview.anchor?.getBoundingClientRect();
      const gap = 8;
      const top = viewport.top + gap;
      const bottom = Math.max(top, viewport.bottom - this.sourceCard.offsetHeight - gap);
      const nearby = rect && rect.bottom > viewport.top && rect.top < viewport.bottom;
      const below = nearby ? rect.bottom + gap : bottom;
      const above = nearby ? rect.top - this.sourceCard.offsetHeight - gap : bottom;
      this.sourceCard.style.top = `${Math.max(top, Math.min(bottom, below > bottom ? above : below))}px`;
    }

    async copySource() {
      const preview = this.sourcePreview;
      const text = preview?.text;
      if (!text) return;
      let feedback;
      try {
        if (typeof Components !== "undefined") {
          const clipboard = Components.classes["@mozilla.org/widget/clipboardhelper;1"]
            .getService(Components.interfaces.nsIClipboardHelper);
          clipboard.copyString(text);
        } else {
          await this.doc.defaultView.navigator.clipboard.writeText(text);
        }
        feedback = "已复制原文";
      } catch (error) {
        Zotero.logError(error);
        feedback = "复制失败，请选中文字后手动复制";
      }
      if (preview !== this.sourcePreview) return;
      this.sourceFeedback.textContent = feedback;
      this.placeSourceCard();
    }

    async navigateSource(destination, isCurrent = () => true) {
      try {
        await this.reader.navigate(destination);
        return destination;
      } catch (error) {
        if (!destination.position || !isCurrent()) throw error;
        const page = { pageIndex: destination.position.pageIndex };
        await this.reader.navigate(page);
        return page;
      }
    }

    async locateSource() {
      const preview = this.sourcePreview;
      const target = preview?.destinations[preview.index];
      if (!target) return;
      const isCurrent = () => preview === this.sourcePreview && preview.destinations[preview.index] === target;
      try {
        const destination = await this.navigateSource(target.destination, isCurrent);
        if (!isCurrent()) return;
        const pages = destination.position ? target.pageIndices : [destination.pageIndex];
        if (!destination.position && target.destination.position) {
          const pageTargets = target.pageIndices.map(pageIndex => ({
            pageIndices: [pageIndex],
            destination: { pageIndex },
          }));
          preview.destinations.splice(preview.index, 1, ...pageTargets);
          this.updateSourceCard();
        }
        this.sourceFeedback.textContent = pages.length > 1
          ? `已定位原 PDF 第 ${pages[0] + 1}–${pages.at(-1) + 1} 页`
          : `已定位原 PDF 第 ${pages[0] + 1} 页`;
        this.showFollowStatus("已定位选择内容的对应原文");
      } catch (error) {
        if (!isCurrent()) return;
        Zotero.logError(error);
        this.sourceFeedback.textContent = "无法跳转到原 PDF 的对应位置";
      }
      this.placeSourceCard();
    }

    connectDivider() {
      const divider = this.divider;
      const split = this.hostDoc.getElementById("split-view");
      const frameWidth = () => Math.round(this.frame.getBoundingClientRect().width);
      const bounds = () => {
        const available = split.clientWidth + frameWidth();
        return { min: Math.round(Math.min(226, available * 0.45)), max: Math.round(available * 0.62) };
      };
      const setWidth = width => {
        const { min, max } = bounds();
        this.width = Math.max(min, Math.min(max, Math.round(width)));
        this.hostDoc.body.style.setProperty("--pt-width", `${this.width}px`);
      };
      const side = () => this.hostDoc.documentElement.dir === "rtl" ? -1 : 1;
      let drag;
      divider.addEventListener("pointerdown", event => {
        if (event.button !== 0) return;
        event.preventDefault();
        drag = { pointer: event.pointerId, start: event.clientX, width: frameWidth() };
        divider.setPointerCapture(event.pointerId);
      });
      divider.addEventListener("pointermove", event => {
        if (drag?.pointer === event.pointerId) {
          setWidth(drag.width + side() * (drag.start - event.clientX));
        }
      });
      divider.addEventListener("lostpointercapture", () => { drag = null; });
      divider.addEventListener("keydown", event => {
        const step = event.shiftKey ? 60 : 24;
        const width = frameWidth();
        const requests = { ArrowLeft: width + step * side(), ArrowRight: width - step * side(), Home: 0, End: Infinity };
        if (!Object.hasOwn(requests, event.key)) return;
        event.preventDefault();
        setWidth(requests[event.key]);
      });
      this.resizeObserver = new this.hostDoc.defaultView.ResizeObserver(() => {
        if (!this.open) return;
        const { min, max } = bounds();
        divider.setAttribute("aria-valuemin", String(min));
        divider.setAttribute("aria-valuemax", String(max));
        const width = frameWidth();
        divider.setAttribute("aria-valuenow", String(width));
        divider.setAttribute("aria-valuetext", `${width} 像素`);
      });
      this.resizeObserver.observe(split);
      this.resizeObserver.observe(this.frame);
    }

    show() {
      if (!this.hostDoc.getElementById("split-view")) return;
      if (!this.frame) this.createPane();
      this.open = true;
      this.frame.classList.remove("hidden");
      this.divider.classList.remove("hidden");
      this.hostDoc.body.classList.add("pt-open");
      this.toggle.setAttribute("aria-pressed", "true");
      if (this.doc) this.openContent();
    }

    openContent() {
      this.follow.checked = true;
      this.sourceToggle.checked = false;
      void this.load();
    }

    close(restoreFocus = false) {
      this.open = false;
      this.request++;
      this.hostDoc.body.classList.remove("pt-open");
      if (!this.frame) return;
      this.frame.classList.add("hidden");
      this.divider.classList.add("hidden");
      this.toggle?.setAttribute("aria-pressed", "false");
      this.pendingSelection = null;
      this.resetContent();
      if (restoreFocus) this.toggle?.focus();
    }

    destroy() {
      this.close();
      this.hostDoc.defaultView?.removeEventListener("pagehide", this.onUnload);
      this.hostDoc.body.style.removeProperty("--pt-width");
      this.resizeObserver?.disconnect();
      this.themeObserver?.disconnect();
      this.frame?.remove();
      this.divider?.remove();
      this.toggle?.remove();
      this.style.remove();
    }

    async load({ download = false } = {}) {
      const request = ++this.request;
      this.resetContent();
      this.showMessage("loading");
      try {
        const bundle = await PaperTandemBundle.loadForItem(Zotero, this.reader.itemID, { download });
        if (request !== this.request) return;
        if (bundle.status === "ready") {
          this.render(bundle);
          if (this.pendingSelection) this.followSelection(this.pendingSelection);
          return;
        }
        const status = bundle.status === "unavailable" && bundle.reason === "source-file"
          ? "sourceUnavailable"
          : bundle.status;
        this.showMessage(status);
      } catch (error) {
        if (request !== this.request) return;
        Zotero.logError(error);
        this.resetContent();
        this.showMessage("invalid");
      }
    }

    showMessage(status) {
      const [heading, description] = messages[status] || messages.invalid;
      this.follow.disabled = true;
      this.sourceToggle.disabled = true;
      this.status.hidden = true;
      this.scroll.setAttribute("aria-busy", String(status === "loading"));
      const message = element(this.doc, "div", "pt-message");
      message.setAttribute("role", "status");
      message.append(element(this.doc, "h2", null, heading), element(this.doc, "p", null, description));
      if (status !== "loading") {
        const download = status === "unavailable";
        message.append(button(this.doc, "pt-action", download ? "下载并重试" : "重新检查", () => this.load({ download })));
      }
      this.scroll.replaceChildren(message);
    }

    showFollowStatus(message) {
      const status = this.follow.checked ? message || "选中文字以定位另一栏" : "已暂停跟随，可独立阅读译文";
      if (this.status.textContent !== status) this.status.textContent = status;
      this.status.dataset.following = String(this.follow.checked);
    }

    resetContent() {
      this.preview?.close();
      this.preview?.remove();
      this.preview = null;
      this.scroll?.replaceChildren();
      this.bundle = null;
      this.article = null;
      this.lastPdfAnnotation = null;
      this.clearSourceCard();
      for (const url of this.urls.values()) this.doc.defaultView?.URL.revokeObjectURL(url);
      this.urls.clear();
      this.highlighted = [];
      this.targets?.clear();
      this.notes?.clear();
      this.noteLinks?.clear();
      this.targetNotes?.clear();
      this.locations?.clear();
    }

    render(bundle) {
      this.bundle = bundle;
      this.targets = new Map();
      this.noteLinks = new Map();
      this.notes = new Map();
      this.targetNotes = new Map();
      this.locations = new Map();
      this.noteCount = 0;
      for (const group of bundle.alignment.groups) {
        for (const target of group.targets) {
          if (!this.locations.has(target) && group.locations.length) this.locations.set(target, group.locations[0]);
        }
      }
      for (const note of bundle.document.footnotes || []) {
        this.notes.set(note.id, note);
        this.targetNotes.set(note.id, note.id);
        for (const group of note.groups) this.targetNotes.set(group.id, note.id);
      }
      const article = element(this.doc, "article", "pt-article");
      this.article = article;
      article.lang = bundle.manifest.language;
      if (bundle.document.title) article.append(element(this.doc, "h2", "pt-article-title", bundle.document.title));
      for (const block of bundle.document.blocks) article.append(this.renderBlock(block));

      const unlinkedNotes = [...this.notes.values()].filter(note => !this.noteLinks.has(note.id));
      if (unlinkedNotes.length) {
        const endnotes = element(this.doc, "section", "pt-endnotes");
        endnotes.append(element(this.doc, "h2", null, "脚注"));
        for (const note of unlinkedNotes) endnotes.append(this.renderFootnoteMarker(note.id, note.label));
        article.append(endnotes);
      }
      this.scroll.replaceChildren(article);
      this.scroll.scrollTop = 0;
      this.scroll.setAttribute("aria-busy", "false");
      this.follow.disabled = false;
      this.sourceToggle.disabled = false;
      this.status.hidden = false;
      this.showFollowStatus();
    }

    target(id, node) {
      if (!this.targets.has(id)) this.targets.set(id, []);
      this.targets.get(id).push(node);
      node.dataset.ptTarget = id;
      return node;
    }

    renderBlock(block) {
      let node;
      switch (block.type) {
        case "heading": {
          const level = Math.min(6, (block.level || 1) + 1);
          node = element(this.doc, `h${level}`, "pt-section-heading");
          this.renderGroups(node, block.groups);
          break;
        }
        case "paragraph":
          node = element(this.doc, "p");
          this.renderGroups(node, block.groups);
          break;
        case "list":
          node = element(this.doc, block.ordered ? "ol" : "ul", "pt-list");
          for (const item of block.items) {
            const row = this.target(item.id, element(this.doc, "li"));
            this.renderGroups(row, item.groups);
            node.append(row);
          }
          break;
        default:
          node = this.renderMedia(block);
      }
      return this.target(block.id, node);
    }

    renderGroups(parent, groups) {
      for (const group of groups || []) {
        const target = this.target(group.id, element(this.doc, "span", "pt-sentence"));
        this.renderInline(target, group.content);
        parent.append(target);
      }
    }

    renderInline(parent, parts) {
      for (const part of parts) {
        if (typeof part === "string") {
          parent.append(part);
        } else if (part.type === "footnote") {
          parent.append(this.renderFootnoteMarker(part.id, part.label));
        } else if (part.type === "formula") {
          if (part.image) {
            const label = part.alt || part.text || "行内公式";
            const zoom = button(this.doc, "pt-inline-formula pt-image-button", null, () => this.openImage(part.image, label));
            zoom.setAttribute("aria-label", `放大${label}`);
            zoom.append(this.image(part.image, label));
            parent.append(zoom);
          } else {
            parent.append(element(this.doc, "span", "pt-math", part.text));
          }
        } else {
          const formatted = element(this.doc, part.type);
          this.renderInline(formatted, part.content);
          parent.append(formatted);
        }
      }
    }

    renderFootnoteMarker(id, label) {
      const note = this.notes.get(id);
      const wrapper = element(this.doc, "span", "pt-footnote-wrapper");
      if (!note) return element(this.doc, "sup", null, label);
      const ref = button(this.doc, "pt-note-ref", label, () => this.toggleNote(reference));
      ref.setAttribute("aria-label", `脚注 ${label}`);
      ref.setAttribute("aria-expanded", "false");
      const body = element(this.doc, "span", "pt-footnote");
      body.setAttribute("role", "note");
      body.id = `pt-note-${++this.noteCount}`;
      ref.setAttribute("aria-controls", body.id);
      body.hidden = true;
      wrapper.append(ref, body);
      const reference = { note, ref, body };
      if (!this.noteLinks.has(id)) this.noteLinks.set(id, []);
      this.noteLinks.get(id).push(reference);
      return wrapper;
    }

    toggleNote(reference, open = reference.body.hidden) {
      const { note, ref, body } = reference;
      if (open && !body.hasChildNodes()) {
        const top = element(this.doc, "span", "pt-footnote-top");
        top.append(element(this.doc, "strong", null, `脚注 ${note.label}`));
        const location = note.location || this.locations.get(note.id);
        if (location) top.append(this.locationButton(location));
        this.target(note.id, body);
        body.append(top);
        this.renderGroups(body, note.groups);
      }
      body.hidden = !open;
      ref.setAttribute("aria-expanded", String(open));
    }

    renderMedia(block) {
      const figure = element(this.doc, "figure", `pt-media pt-${block.type}`);
      const label = block.label;
      if (block.image) {
        const zoom = button(this.doc, "pt-media-zoom pt-image-button", null, () => this.openImage(block.image, block.alt || label));
        zoom.setAttribute("aria-label", `放大 ${label}`);
        zoom.title = `放大 ${label}`;
        const icon = element(this.doc, "span", "pt-zoom-icon", "+");
        icon.setAttribute("aria-hidden", "true");
        zoom.append(this.image(block.image, block.alt || label), icon);
        figure.append(zoom);
      } else if (block.text) {
        figure.append(element(this.doc, "div", "pt-display-math pt-math", block.text));
      }
      const caption = element(this.doc, "figcaption", "pt-caption");
      const title = element(this.doc, "span", "pt-media-title");
      const location = block.location || this.locations.get(block.id);
      title.append(location ? this.locationButton(location, label) : element(this.doc, "strong", null, label));
      if (block.caption?.length) this.renderGroups(title, block.caption);
      caption.append(title);
      if (block.notes?.length) {
        const notes = element(this.doc, "div", "pt-media-notes");
        this.renderGroups(notes, block.notes);
        caption.append(notes);
      }
      figure.append(caption);
      return figure;
    }

    locationButton(location, label = "查看原页") {
      const go = button(this.doc, "pt-location", `${label} ↗`, () => {
        const destination = location.rects?.length
          ? { position: location }
          : { pageIndex: location.pageIndex };
        this.navigateSource(destination).catch(error => {
          Zotero.logError(error);
          this.status.textContent = "无法跳转到原 PDF 的对应位置";
        });
      });
      go.title = `跳到原 PDF 第 ${location.pageIndex + 1} 页`;
      go.setAttribute("aria-label", `${label}，${go.title}`);
      return go;
    }

    image(path, alt) {
      if (!this.urls.has(path)) {
        const view = this.doc.defaultView;
        const { mime, bytes } = this.bundle.assets.get(path);
        this.urls.set(path, view.URL.createObjectURL(new view.Blob(windowValue(view, [bytes]), windowValue(view, { type: mime }))));
      }
      const image = element(this.doc, "img");
      image.src = this.urls.get(path);
      image.alt = alt;
      image.decoding = "async";
      return image;
    }

    openImage(path, alt) {
      if (this.preview?.open) return;
      const preview = element(this.doc, "dialog", "pt-image-preview");
      this.preview = preview;
      const header = element(this.doc, "header", "pt-preview-header");
      const title = element(this.doc, "h2", null, alt);
      title.id = "pt-preview-title";
      preview.setAttribute("aria-labelledby", title.id);
      const viewport = element(this.doc, "div", "pt-image-viewport");
      viewport.tabIndex = 0;
      viewport.setAttribute("aria-label", "图片预览，可滚动查看全图");
      const scale = button(this.doc, "pt-action", "放大", () => {
        const naturalSize = viewport.classList.toggle("pt-image-large");
        scale.textContent = naturalSize ? "适合窗口" : "放大";
      });
      const close = button(this.doc, "pt-close", "×", () => preview.close());
      close.setAttribute("aria-label", "关闭图片预览");
      close.autofocus = true;
      header.append(title, scale, close);
      viewport.append(this.image(path, alt));
      preview.append(header, viewport);
      preview.addEventListener("close", () => {
        preview.remove();
        if (this.preview === preview) this.preview = null;
      }, windowValue(this.doc.defaultView, { once: true }));
      this.doc.body.append(preview);
      preview.showModal();
    }

    clearHighlights() {
      for (const target of this.highlighted) target.classList.remove("pt-current");
      this.highlighted = [];
    }

    followSelection(selection) {
      if (!this.open || !this.follow.checked) return;
      if (!this.bundle) {
        this.pendingSelection = selection;
        return;
      }
      this.pendingSelection = null;
      const groups = PaperTandemBundle.matchSourceGroups(this.bundle.alignment, selection);
      const ids = new Set(groups.flatMap(group => group.targets));
      this.clearHighlights();
      for (const id of ids) {
        let targets = this.targets.get(id)?.filter(target => !target.closest("[hidden]"));
        if (!targets?.length && this.targetNotes.has(id)) {
          const note = this.noteLinks.get(this.targetNotes.get(id))?.find(reference => !reference.ref.closest("[hidden]"));
          if (note) this.toggleNote(note, true);
          targets = this.targets.get(id)?.filter(target => !target.closest("[hidden]"));
        }
        for (const target of targets || []) {
          target.classList.add("pt-current");
          this.highlighted.push(target);
        }
      }
      this.showFollowStatus(this.highlighted.length ? "已定位所选文字的对应译文" : "未找到可信的对应译文");
      this.scrollToHighlights();
      this.setSourcePreview(groups, "pdf", this.highlighted[0]);
    }

    scrollToHighlights() {
      const viewport = this.scroll.getBoundingClientRect();
      let firstRect;
      let top = Infinity;
      let bottom = -Infinity;
      for (const node of this.highlighted) {
        for (const rect of node.getClientRects()) {
          if (rect.top < top) {
            firstRect = rect;
            top = rect.top;
          }
          bottom = Math.max(bottom, rect.bottom);
        }
      }
      if (!firstRect || !viewport.height) return;
      const margin = viewport.height * 0.1;
      if (bottom - top > viewport.height * 0.8) {
        // A long match may have empty space between fragments. Keep its start in view.
        ({ top, bottom } = firstRect);
      }
      if (top >= viewport.top + margin && bottom <= viewport.bottom - margin) return;
      const highlightCenter = (top + bottom) / 2;
      const viewportCenter = viewport.top + viewport.height / 2;
      this.scroll.scrollTop += highlightCenter - viewportCenter;
    }
  }

  function renderToolbar({ reader, doc, append }) {
    if (reader.type !== "pdf") return;
    if (!readers.has(reader)) readers.set(reader, new ReaderPanel(reader, doc));
    readers.get(reader).addToolbarButton(append);
  }

  function renderSelection({ reader, params }) {
    const panel = readers.get(reader);
    const annotation = params.annotation;
    if (!panel?.open || !panel.follow || !annotation?.position || !annotation.text) return;
    if (panel.sourcePreview?.origin === "translation" && panel.lastPdfAnnotation === annotation) return;
    panel.lastPdfAnnotation = annotation;
    panel.followSelection({ text: annotation.text, position: annotation.position });
  }

  function start({ id, css }) {
    stylesheet = css;
    Zotero.Reader.registerEventListener("renderToolbar", renderToolbar, id);
    Zotero.Reader.registerEventListener("renderTextSelectionPopup", renderSelection, id);
  }

  function stop() {
    Zotero.Reader.unregisterEventListener("renderToolbar", renderToolbar);
    Zotero.Reader.unregisterEventListener("renderTextSelectionPopup", renderSelection);
    for (const panel of readers.values()) panel.destroy();
    readers.clear();
  }

  return { start, stop };
})();
