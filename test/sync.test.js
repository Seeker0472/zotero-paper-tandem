const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createQueue, createHandler, syncLibrary } = require("../addon/sync.js");

function queueFixture() {
  const timers = [];
  const runs = [];
  let busy = true;
  let nextID = 1;
  const queue = createQueue({
    busy: () => busy,
    makeID: () => String(nextID++).padStart(32, "0"),
    run: keys => new Promise((resolve, reject) => runs.push({ keys: [...keys], resolve, reject })),
    schedule: call => timers.push(call),
    cancel: () => { timers.length = 0; },
  });
  return { queue, runs, setBusy: value => { busy = value; }, tick: () => timers.shift()?.() };
}

test("waits for the native runner and coalesces pending submissions separately from a running job", async () => {
  const { queue, runs, tick, setBusy } = queueFixture();
  const first = queue.enqueue("AAAAAAAA");
  assert.equal(queue.enqueue("AAAAAAAA").id, first.id);
  tick();
  assert.equal(first.status, "queued");
  assert.equal(runs.length, 0);
  setBusy(false);
  tick();
  assert.equal(first.status, "running");
  assert.deepEqual(runs[0].keys, ["AAAAAAAA"]);
  const second = queue.enqueue("BBBBBBBB");
  assert.notEqual(second.id, first.id);
  assert.equal(queue.enqueue("CCCCCCCC").id, second.id);
  assert.equal(second.status, "queued");
  assert.equal(runs.length, 1);
  runs[0].resolve();
  await Promise.resolve();
  assert.equal(first.status, "completed");
  tick();
  assert.deepEqual(runs[1].keys, ["BBBBBBBB", "CCCCCCCC"]);
  runs[1].reject(new Error("sensitive native details"));
  await Promise.resolve();
  assert.equal(second.status, "failed");
  assert.equal(second.error.code, "sync_error");
  assert.doesNotMatch(second.error.message, /sensitive/);
});

test("requires the sync bearer credential and rejects non-local and browser requests", () => {
  const { queue } = queueFixture();
  const handle = createHandler(queue, () => "sample-token");
  const request = (headers, data = {}, id = "") => ({
    headers: Object.fromEntries(Object.entries(headers).map(([key, value]) => [key.toLowerCase(), value])),
    data,
    searchParams: new URLSearchParams({ id }),
  });
  const authorized = { Host: "127.0.0.1:23119", Authorization: "Bearer sample-token" };
  assert.equal(handle(request({ Host: "localhost" }), true)[0], 403);
  assert.equal(handle(request({ ...authorized, Host: "external.example" }), true)[0], 403);
  assert.equal(handle(request({ ...authorized, Origin: "https://example.org" }), true)[0], 403);
  assert.equal(handle(request({ ...authorized, "Sec-Fetch-Site": "same-origin" }), true)[0], 403);
  assert.equal(handle(request(authorized, { attachmentKey: "invalid" }), true)[0], 400);
  assert.equal(handle(request(authorized, { libraryID: 2 }), true)[0], 400);
  const [status, headers, body] = handle(request(authorized, { attachmentKey: "AAAA2222" }), true);
  assert.equal(status, 202);
  assert.equal(headers["Cache-Control"], "no-store");
  const { id } = JSON.parse(body);
  assert.equal(handle(request(authorized, {}, id), false)[0], 200);
  assert.equal(handle(request(authorized, {}, "0".repeat(32)), false)[0], 404);
});

function zoteroFixture({ account = true, files = true, failure, attachmentFailure } = {}) {
  const library = { lastSync: new Date(0), storageVersion: 10, libraryVersion: 10 };
  const item = {
    attachmentFilename: "translation.zip",
    attachmentSyncState: 2,
    attachmentSyncedHash: "same-hash",
    attachmentHash: Promise.resolve("same-hash"),
    parentItemID: 6,
    synced: true,
    isStoredFileAttachment: () => true,
    getTags: () => [{ tag: "paper-tandem:pdf:CCCC2222" }],
  };
  let syncCalls = 0;
  let rechecked = 0;
  const zotero = {
    Libraries: { userLibraryID: 1, get: () => library },
    Prefs: { get: () => files },
    Items: { getByLibraryAndKeyAsync: async () => item, getAsync: async () => item },
    Sync: {
      Runner: {
        enabled: account,
        async sync({ libraries, fileLibraries, onError }) {
          syncCalls++;
          assert.deepEqual(libraries, [1]);
          assert.deepEqual(fileLibraries, [1]);
          if (failure === "error") onError();
          if (failure !== "unconfirmed") library.lastSync = new Date();
          if (failure === "storage") library.storageVersion -= 1;
          item.attachmentSyncState = attachmentFailure ? 1 : 2;
          if (attachmentFailure === "changed") item.attachmentHash = Promise.resolve("new-hash");
        },
      },
      Storage: { Local: {
        SYNC_STATE_IN_SYNC: 2,
        SYNC_STATE_TO_UPLOAD: 0,
        getEnabledForLibrary: () => files,
        getFilesToUpload: async () => failure === "pending" ? [2] : [],
        async updateSyncStates(items, state) {
          rechecked++;
          for (const attachment of items) attachment.attachmentSyncState = state;
        },
      } },
    },
  };
  return { zotero, calls: () => [syncCalls, rechecked] };
}

test("confirms both library and requested attachment completion using Zotero storage state", async () => {
  const { zotero, calls } = zoteroFixture();
  await syncLibrary(zotero, new Set(["AAAA2222"]));
  assert.deepEqual(calls(), [1, 1]);
});

test("never confirms disabled, cancelled, pending, failed or changed sync results", async () => {
  const cases = [
    [{ account: false }, "account_required"],
    [{ files: false }, "file_sync_disabled"],
    [{ failure: "unconfirmed" }, "sync_unconfirmed"],
    [{ failure: "error" }, "sync_error"],
    [{ failure: "storage" }, "file_sync_incomplete"],
    [{ failure: "pending" }, "file_sync_incomplete"],
    [{ attachmentFailure: "changed" }, "attachment_unconfirmed"],
  ];
  for (const [options, code] of cases) {
    await assert.rejects(syncLibrary(zoteroFixture(options).zotero, new Set(["AAAA2222"])), { code });
  }
});
