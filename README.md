# PaperTandem for Zotero

在 Zotero 的 PDF 阅读标签页中并排阅读原文和中文译文。原文和译文可通过选区双向定位。译文、图表、公式和脚注随 Zotero 的存储附件保存，下载后可离线阅读。

## 安装与阅读

1. 在 Zotero 10.0.9 或同一 10.0 系列的更新版本中打开「工具 → 插件」。从齿轮菜单选择「从文件安装插件」，选取 `dist/papertandem-0.2.1.xpi`。从源码打包时运行 `python3 tools/build.py`。当前版本通过 XPI 手动更新。更新后可以重新打开已打开的 PDF 标签页。
2. 为要阅读的 PDF 生成并上传译文包。下面的 agent 示例提供完整命令。
3. 打开论文 PDF，点击「双语对照」。拖选左侧原文可定位译文。译文在右栏中央 80% 时保持当前位置，超出时滚动到中央。拖选右侧译文可定位原文，左栏会按坐标临时高亮，只有页码时就打开原页。关闭「跟随选区」可独立阅读两栏，仍可手动点击「定位原句」。
4. 开启「显示原文整句」，拖选原文后可在右栏查看整句、点击「复制原文」或跳到原页。需要保留批注时，在左栏用 Zotero 的高亮菜单保存实际拖选范围。
5. 拖动中间分隔线或用方向键调整宽度。点击译文栏内的图号、表号、公式编号或脚注原页按钮可回看原 PDF。

## 生成与同步

CLI 使用 Python 3.11+ 和 Node.js。提取文字与裁图需要 [PyMuPDF](https://pymupdf.readthedocs.io/en/latest/installation.html)。打开 Zotero「设置 → 高级」中的本地应用通信开关。首次执行写入命令时，在 Zotero 授权弹窗中授权。Agent 负责检查抽取结果并填入中文译文。运行 `export-html` 可导出包含图片的独立 HTML，在手机或其他浏览器离线打开。

- [Agent skill](skills/papertandem-translation/SKILL.md) 和 [命令示例](skills/papertandem-translation/references/example.md)
- [译文包格式与坐标约定](docs/format.md)
- [产品设计](docs/design.md)

Zotero 配置好个人库附件同步后，PDF 和译文包可随 WebDAV 同步。需要立即触发时，使用「工具 → PaperTandem：复制本机同步令牌」，通过环境变量 `PAPERTANDEM_SYNC_TOKEN` 交给 CLI，然后执行 `sync --attachment 附件KEY --wait`。更新已同步的译文包后，请用上述带附件 key 的同步命令，让 Zotero 重新检查附件文件。同步完成表示发起端已处理该轮同步，需要在接收端同步并打开附件以确认下载。手机上的 Zotero 可以继续查看原 PDF 和原生批注。

## 开发与验证

```bash
python3 tools/build.py
node --test --test-reporter=spec test/*.test.js
python3 -m unittest discover -s test -p 'test_*.py'
```

在 Linux 上，可用 Zotero、Xvfb 和 Python 运行原生 UI 测试。测试创建自己的 Zotero 配置和文献库。可用 ImageMagick 的 `import` 选项配合 `--screenshot` 保存测试窗口。

```bash
python3 test/zotero_smoke.py dist/papertandem-0.2.1.xpi
```

可启动 `python3 -m http.server 8765 --bind 127.0.0.1`，在 Chromium 中打开 `http://127.0.0.1:8765/test/reader-ui.html` 验证交互和排版。扫描版 PDF 的 OCR 在本版范围之外。双栏阅读顺序、复杂图表、公式与脚注需要 agent 对照原页校正。
