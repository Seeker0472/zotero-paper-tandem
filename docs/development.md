# 开发与验证

## 组件

PaperTandem 是 Zotero 的启动式插件。`addon/bootstrap.js` 加载阅读器、译文包和同步组件，并在插件停用时注销监听与接口。`reader.js` 使用 Zotero 的 `renderToolbar` 和 `renderTextSelectionPopup` 事件接入原生 PDF 阅读器。译文栏状态按阅读器实例维护。反向定位调用 `reader.navigate()`，有可靠坐标时可出现原生临时高亮。复制和原生批注使用 Zotero 自己管理的真实选区。 [Zotero 阅读器事件](https://www.zotero.org/support/dev/zotero_7_for_developers#custom_reader_event_handlers)

`addon/bundle.js` 校验译文包与源 PDF 的关联，解析结构、缓存包内素材并计算双向定位。PDF 和译文包下载后可以离线阅读。`tools/papertandem.py` 提供提取、裁图、打包和上传等命令。打包使用与插件共用的结构校验器，库写入走 Zotero 10 本地 API。 [译文包格式](format.md) · [Agent 工作流](../skills/papertandem-translation/SKILL.md) · [Zotero 本地 API](https://www.zotero.org/support/dev/web_api/v3/local_api)

## 开发环境

### Nix

在 x86-64 或 ARM64 Linux、Apple Silicon Mac 上，从仓库根目录运行 `nix develop`。开发环境提供 Python、PyMuPDF 和 Node.js，版本由 `flake.lock` 固定。单次运行命令时，可以用 `nix develop --command python3 tools/papertandem.py --help`。Intel Mac 可使用下方的 Python 虚拟环境。

### Python 虚拟环境

安装 Python 3.11 或更新版本和 Node.js LTS，并确认终端能运行 `node --version`。在仓库根目录创建虚拟环境并安装 Python 依赖。PyMuPDF 使用与 Nix 环境相同的版本。 [requirements.txt](../requirements.txt)

Linux 和 macOS

```bash
python3 -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements.txt
```

Windows PowerShell

```powershell
py -3 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
```

Windows 下运行项目命令时，用 `.\.venv\Scripts\python.exe` 替换示例中的 `python3`。

## 验证

配置开发环境后，在仓库根目录运行。

```bash
xpi=$(python3 tools/build.py)
node --test --test-reporter=spec test/*.test.js
python3 -m unittest discover -s test -p 'test_*.py'
```

Linux 上需要 Zotero 和 Xvfb 运行原生冒烟测试。测试使用临时配置和合成样本，覆盖本地 API 上传和更新、双向选择及面板行为，还会检查未登录时同步任务返回的状态。使用 `--screenshot` 保存窗口时还需要 ImageMagick 的 `import` 命令。

```bash
python3 test/zotero_smoke.py "$xpi"
```

浏览器排版预览可以用 `python3 -m http.server 8765 --bind 127.0.0.1` 启动，然后打开 `http://127.0.0.1:8765/test/reader-ui.html`。验证接收端时，用一份可同步的测试译文包检查第二台设备能否下载并离线阅读。常规译文交付使用 `validate --attachment` 回查 Zotero。 [译文包验收示例](../skills/papertandem-translation/references/example.md#写入-zotero-并用脚本验收)

### 按需复测阅读器交互

涉及定位、原生批注和多附件关联的改动先运行原生冒烟测试。用户要求实测界面，或脚本结果表明确需排查原生交互时，在 Zotero 打开同一个 PDF，按问题范围选用以下检查。

- 拖选原文半句，查看对应整句译文。拖选部分译文，核对 PDF 原句、原生临时高亮和跨页「下一处」。带图注及脚注的内容各抽查一处。
- 检查「显示原文整句」默认关闭。开启后再次拖选部分译文，核对右栏显示的完整原文及「复制原文」。
- 在左栏拖选部分文字，用 `Ctrl+C`（macOS 为 `⌘C`）和 Zotero 高亮工具检查复制与批注的范围与实际拖选一致。
- 暂停「跟随选区」后再次拖选，确认两栏保持当前位置，再用「定位原句」手动查看。只有页码的对齐项应跳到对应页。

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
