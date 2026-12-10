/* global Services, crypto */

var PaperTandemSync = (() => {
  "use strict";

  const TRIGGER = "/papertandem/sync";
  const STATUS = "/papertandem/sync/status";
  const TOKEN_PREF = "extensions.papertandem.syncToken";
  const TAG_PREFIX = "paper-tandem:pdf:";
  const KEY = /^[23456789ABCDEFGHIJKLMNPQRSTUVWXYZ]{8}$/;
  const SECRET = /^[a-f0-9]{64}$/;
  const LOOPBACK = /^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i;
  const HEADERS = {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  };

  function randomHex(size) {
    return Array.from(crypto.getRandomValues(new Uint8Array(size)), byte =>
      byte.toString(16).padStart(2, "0")).join("");
  }

  function tokenEquals(actual, expected) {
    if (typeof actual !== "string" || actual.length !== expected.length) return false;
    let difference = 0;
    for (let i = 0; i < expected.length; i++) {
      difference |= actual.charCodeAt(i) ^ expected.charCodeAt(i);
    }
    return difference === 0;
  }

  class JobError extends Error {
    constructor(code, message) {
      super(message);
      this.code = code;
    }
  }

  function createQueue({ busy, run, makeID = () => randomHex(16), now = Date.now,
    schedule = setTimeout, cancel = clearTimeout }) {
    const jobs = new Map();
    let pending;
    let running;
    let timer;
    let closed = false;

    function wake(delay = 0) {
      if (!closed && !running && pending && timer === undefined) {
        timer = schedule(() => {
          timer = undefined;
          void drain();
        }, delay);
      }
    }

    async function drain() {
      if (closed || !pending) return;
      if (busy()) {
        wake(200);
        return;
      }
      const { job, keys } = pending;
      pending = undefined;
      running = job;
      job.status = "running";
      job.startedAt = new Date(now()).toISOString();
      try {
        await run(keys);
        job.status = "completed";
      } catch (error) {
        job.status = "failed";
        job.error = error instanceof JobError
          ? { code: error.code, message: error.message }
          : { code: "sync_error", message: "同步失败，请查看 Zotero 的同步状态与日志。" };
      } finally {
        job.finishedAt = new Date(now()).toISOString();
        running = undefined;
        wake();
      }
    }

    function enqueue(key) {
      if (!pending) {
        for (const [id, job] of jobs) {
          if (job.finishedAt && (jobs.size >= 100 || now() - Date.parse(job.finishedAt) > 86400000)) {
            jobs.delete(id);
          }
        }
        const job = { id: makeID(), status: "queued", createdAt: new Date(now()).toISOString() };
        jobs.set(job.id, job);
        pending = { job, keys: new Set() };
      }
      if (key) pending.keys.add(key);
      wake();
      return pending.job;
    }

    function close() {
      closed = true;
      if (timer !== undefined) cancel(timer);
      jobs.clear();
      pending = undefined;
    }

    return { enqueue, close, get: id => jobs.get(id) };
  }

  function createHandler(queue, readToken) {
    const respond = (status, body) => [status, HEADERS, JSON.stringify(body)];
    const reject = (status, code, message) => respond(status, { error: { code, message } });

    return (request, isTrigger) => {
      const { headers, data, searchParams } = request;
      if (!LOOPBACK.test(headers.host || "") || headers.origin ||
          headers["sec-fetch-site"] ||
          !tokenEquals(headers.authorization, "Bearer " + readToken())) {
        return reject(403, "forbidden", "请复制 Zotero 工具菜单中的 PaperTandem 同步令牌，并从本机提交请求。");
      }
      if (isTrigger) {
        if (!data || typeof data !== "object" || Array.isArray(data) ||
            Object.keys(data).some(key => key !== "attachmentKey") ||
            ("attachmentKey" in data && (typeof data.attachmentKey !== "string" || !KEY.test(data.attachmentKey)))) {
          return reject(400, "invalid_request", "请求正文应为 JSON 对象，attachmentKey 为可选的 Zotero 附件 key。");
        }
        return respond(202, queue.enqueue(data.attachmentKey));
      }

      const id = searchParams.get("id");
      if (!id || !/^[a-f0-9]{32}$/.test(id)) {
        return reject(400, "invalid_id", "请提供同步请求返回的任务 ID。");
      }
      const job = queue.get(id);
      return job ? respond(200, job) : reject(404, "not_found", "同步任务不存在或已过期。");
    };
  }

  async function syncLibrary(zotero, keys) {
    const runner = zotero.Sync.Runner;
    const storage = zotero.Sync.Storage.Local;
    const libraryID = zotero.Libraries.userLibraryID;
    const library = zotero.Libraries.get(libraryID);
    if (!runner.enabled) {
      throw new JobError("account_required", "请在 Zotero → 设置 → 同步中登录 Zotero 账号。");
    }
    // getEnabledForLibrary() also requires a first account sync. The runner can perform it.
    if (!zotero.Prefs.get("sync.storage.enabled")) {
      throw new JobError("file_sync_disabled", "请在 Zotero → 设置 → 同步中启用个人库附件同步。");
    }

    async function getBundle(key) {
      const item = await zotero.Items.getByLibraryAndKeyAsync(libraryID, key);
      if (!item || item.deleted || !item.parentItemID || !item.isStoredFileAttachment() ||
          !item.attachmentFilename?.toLowerCase().endsWith(".zip") ||
          !item.getTags().some(({ tag }) => tag.startsWith(TAG_PREFIX))) {
        throw new JobError("invalid_attachment", `个人库中找不到 PaperTandem 译文附件 ${key}。`);
      }
      return item;
    }

    const hashes = new Map();
    const recheck = [];
    for (const key of keys) {
      const item = await getBundle(key);
      const hash = await item.attachmentHash;
      if (!hash) throw new JobError("file_missing", `译文附件 ${key} 尚未保存到本机。`);
      if (item.attachmentSyncState === storage.SYNC_STATE_IN_SYNC) recheck.push(item);
      hashes.set(key, hash);
    }

    // Zotero's local upload API registers file bytes without setting an existing
    // attachment's storage state. Let the native storage engine recheck the file.
    if (recheck.length) await storage.updateSyncStates(recheck, storage.SYNC_STATE_TO_UPLOAD);

    // Zotero persists library.lastSync in whole seconds. Reserve a measurable
    // change even when the preceding sync finished immediately before this one.
    const previousSync = Number(library.lastSync);
    const wait = previousSync + 1000 - Date.now();
    if (wait > 0) await new Promise(resolve => setTimeout(resolve, wait));
    let reportedError = false;
    const result = await runner.sync({
      libraries: [libraryID],
      fileLibraries: [libraryID],
      background: true,
      onError: () => { reportedError = true; },
    });
    if (reportedError) {
      throw new JobError("sync_error", "Zotero 报告同步失败。请检查账号、网络、WebDAV 设置和 Zotero 同步日志。");
    }
    if (result === false || !(Number(library.lastSync) > previousSync)) {
      throw new JobError("sync_unconfirmed", "Zotero 未确认本轮个人库同步完成。请检查同步是否已取消或受阻。");
    }
    if (!storage.getEnabledForLibrary(libraryID) || library.storageVersion !== library.libraryVersion ||
        (await storage.getFilesToUpload(libraryID)).length) {
      throw new JobError("file_sync_incomplete", "Zotero 尚有个人库附件等待同步。请检查存储设置或同步冲突。");
    }
    for (const [key, hash] of hashes) {
      const item = await getBundle(key);
      if (!item.synced || item.attachmentSyncState !== storage.SYNC_STATE_IN_SYNC ||
          item.attachmentSyncedHash !== hash || await item.attachmentHash !== hash) {
        throw new JobError("attachment_unconfirmed", `Zotero 未确认译文附件 ${key} 的当前版本已同步。请检查附件冲突后重试。`);
      }
    }
  }

  let unregister;

  function start(zotero, id) {
    if (unregister) return;
    function readToken() {
      let token = Services.prefs.getStringPref(TOKEN_PREF, "");
      if (!SECRET.test(token)) {
        token = randomHex(32);
        Services.prefs.setStringPref(TOKEN_PREF, token);
      }
      return token;
    }

    const queue = createQueue({
      busy: () => zotero.Sync.Runner.syncInProgress,
      run: keys => syncLibrary(zotero, keys),
    });
    const handle = createHandler(queue, readToken);
    const endpoints = zotero.Server.Endpoints;
    // The connector's HTTP reason table lacks 202 even though endpoints support it.
    if (!zotero.Server.responseCodes[202]) zotero.Server.responseCodes[202] = "Accepted";
    endpoints[TRIGGER] = class {
      supportedMethods = ["POST"];
      supportedDataTypes = ["application/json"];
      init(request) { return handle(request, true); }
    };
    endpoints[STATUS] = class {
      supportedMethods = ["GET"];
      init(request) { return handle(request, false); }
    };

    const menu = zotero.MenuManager.registerMenu({
      pluginID: id,
      menuID: "papertandem-sync-token",
      target: "main/menubar/tools",
      menus: [{
        menuType: "menuitem",
        onShowing(_event, { menuElem }) {
          menuElem.setAttribute("label", "PaperTandem：复制本机同步令牌");
        },
        onCommand() {
          const clipboard = Components.classes["@mozilla.org/widget/clipboardhelper;1"]
            .getService(Components.interfaces.nsIClipboardHelper);
          clipboard.copyString(readToken());
        },
      }],
    });
    unregister = () => {
      zotero.MenuManager.unregisterMenu(menu);
      delete endpoints[TRIGGER];
      delete endpoints[STATUS];
      queue.close();
    };
  }

  function stop() {
    unregister?.();
    unregister = undefined;
  }

  return { start, stop, createQueue, createHandler, syncLibrary, JobError };
})();

if (typeof module !== "undefined") module.exports = PaperTandemSync;
