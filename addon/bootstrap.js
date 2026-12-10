/* global APP_SHUTDOWN, Services, Zotero, PaperTandemReader, PaperTandemSync */

var paperTandemLoaded = false;
var paperTandemActive = false;

async function startup({ id, rootURI }) {
  paperTandemActive = true;
  if (!paperTandemLoaded) {
    for (const file of ["bundle.js", "sync.js", "reader.js"]) {
      Services.scriptloader.loadSubScript(rootURI + file, globalThis);
    }
    paperTandemLoaded = true;
  }

  const css = await Zotero.File.getResourceAsync(rootURI + "reader.css");
  if (paperTandemActive) {
    PaperTandemReader.start({ id, css });
    PaperTandemSync.start(Zotero, id);
  }
}

function shutdown(_data, reason) {
  paperTandemActive = false;
  if (reason !== APP_SHUTDOWN && paperTandemLoaded) {
    PaperTandemSync.stop();
    PaperTandemReader.stop();
  }
}
