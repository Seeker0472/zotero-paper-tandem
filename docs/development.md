# 开发与验证

## 组件

PaperTandem 是 Zotero 的启动式插件。`addon/bootstrap.js` 加载阅读器、译文包和同步组件，并在插件停用时注销监听与接口。`reader.js` 使用 Zotero 的 `renderToolbar` 和 `renderTextSelectionPopup` 事件接入原生 PDF 阅读器。译文栏状态按阅读器实例维护。反向定位调用 `reader.navigate()`，有可靠坐标时可出现原生临时高亮。复制和原生批注使用 Zotero 自己管理的真实选区。 [Zotero 阅读器事件](https://www.zotero.org/support/dev/zotero_7_for_developers#custom_reader_event_handlers)

`addon/bundle.js` 校验译文包与源 PDF 的关联，解析结构、缓存包内素材并计算双向定位。PDF 和译文包下载后可以离线阅读。`tools/papertandem.py` 提供提取、裁图、打包和上传等命令。打包使用与插件共用的结构校验器，库写入走 Zotero 10 本地 API。 [译文包格式](format.md) · [Agent 工作流](../skills/papertandem-translation/SKILL.md) · [Zotero 本地 API](https://www.zotero.org/support/dev/web_api/v3/local_api)

## 验证

在仓库根目录运行。安装 PyMuPDF 可执行 PDF 提取和裁图测试。

```bash
xpi=$(python3 tools/build.py)
node --test --test-reporter=spec test/*.test.js
python3 -m unittest discover -s test -p 'test_*.py'
```

Linux 上需要 Zotero 和 Xvfb 运行原生冒烟测试。测试使用临时配置和合成样本，覆盖本地 API 上传和更新、双向选择及面板行为，还会检查未登录时同步任务返回的状态。使用 `--screenshot` 保存窗口时还需要 ImageMagick 的 `import` 命令。

```bash
python3 test/zotero_smoke.py "$xpi"
```

浏览器排版预览可以用 `python3 -m http.server 8765 --bind 127.0.0.1` 启动，然后打开 `http://127.0.0.1:8765/test/reader-ui.html`。涉及定位、原生批注和多附件关联的改动在真实 Zotero 阅读器里复测。验证接收端时，用一份可同步的测试译文包检查第二台设备能否下载并离线阅读。 [阅读器验收示例](../skills/papertandem-translation/references/example.md#在真实-zotero-阅读器验收)

## 本机同步协议

`addon/sync.js` 在 Zotero 内置 HTTP 服务注册接口。使用本机地址，默认端口为 `23119`。两个接口都要求 `Authorization: Bearer <PaperTandem 同步令牌>`，供本机非浏览器客户端调用。同步令牌可从 Zotero 工具菜单复制。上传或写笔记使用独立的 Zotero 本地 API 写入授权。 [Zotero Connector HTTP 扩展](https://www.zotero.org/support/dev/client_coding/connector_http_server#extending_the_connector_server) · [Zotero 本地写入授权](https://www.zotero.org/support/dev/web_api/v3/local_api#authorizing_writes)

| 请求 | 作用 |
| --- | --- |
| `POST /papertandem/sync` | 以 `application/json` 发送 `{}` 或 `{"attachmentKey":"ZIPA2222"}`。返回 `202` 和任务对象。传入上传返回的译文附件 key 时，检查该文件版本是否同步。 |
| `GET /papertandem/sync/status?id=<任务 ID>` | 返回 `200` 和任务对象。任务不存在或已清理时返回 `404`。 |

任务对象总会包含 `id`、`status` 和 `createdAt`。开始和结束后分别有 `startedAt` 和 `finishedAt`。`status` 依次为 `queued`、`running`，随后为 `completed` 或 `failed`。失败任务包含 `error.code` 和 `error.message`。请求校验和授权错误通过 HTTP 状态及相同的 `error` 结构返回。

排队中的请求可以合并。当 Zotero 已在同步时，新任务等待下一轮。任务保存在当前插件实例内。同步作用于个人库，同一库中的其他待处理变更也可能一并上传。`completed` 表示 Zotero 已确认发起端的本轮同步和个人库附件状态。指定附件时还核对该文件的当前哈希。接收端同步、下载及打开需要另行验证。

文献条目、笔记和原生批注走 Zotero 数据同步。存储的 PDF 和译文 ZIP 由个人库配置的 Zotero Storage 或 WebDAV 同步。 [Zotero 数据与文件同步](https://www.zotero.org/support/sync)

## Better Notes

需要修改研究笔记时，可以通过 `update-note` 将审阅过的 HTML 和 `zotero://note/…` 链接写入现有 Zotero 笔记。Better Notes 监听 Zotero 的笔记修改事件并更新链接关系。Markdown 自动同步在 Better Notes 中配置。 [Better Notes 笔记链接和 Markdown 同步](https://github.com/windingwind/zotero-better-notes#note-link) · [笔记修改事件源码](https://github.com/windingwind/zotero-better-notes/blob/v3.3.5/src/hooks.ts#L170-L181)
