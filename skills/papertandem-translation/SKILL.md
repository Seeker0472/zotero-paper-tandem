---
name: papertandem-translation
description: 为 Zotero 10 中的论文生成、审校、更新或同步 PaperTandem 中文译文包。适用于已有论文 PDF、DOI 或 Zotero 附件 key，并需要图文译文与原 PDF 双向定位的任务。
---

# 生成 PaperTandem 译文包

从 PaperTandem 项目根目录运行 `python3 tools/papertandem.py`。缺少依赖时，有 Nix 就用项目的 `nix develop`，其他环境用 Python 虚拟环境安装 `requirements.txt` 并准备 Node.js。 [环境配置](../../docs/development.md#开发环境)

按需查阅 [命令示例](references/example.md)、[双栏论文校正案例](references/fast18-layout.md) 和 [译文包格式](../../docs/format.md)。

1. 用 DOI、标题或条目 key 定位个人库中的论文。用 `inspect` 确认 PDF 版本，再用 `get-pdf` 复制该附件的实际字节。用户要求新增论文时，可用 `import-pdf --parent` 添加存储附件，或通过 `--doi`、`--metadata` 创建条目。
2. 默认每篇需生成或审校译文的论文启动一个子代理，单篇任务也照此分派。主代理为每篇提供独立工作目录、PDF 路径、附件 key、目标语言和共用术语约定。各篇并行，达到并发上限时分批启动。子代理工具不可用时，由主代理继续完成。子代理负责该篇译校、打包和导出，主代理负责汇总和写入 Zotero。
3. 运行 `extract`，保留原始提取稿，在副本中校正 `source.json`。对照原 PDF 检查跨栏顺序、标题层级、图表、公式、脚注及页码。多子图、代码和复杂公式用完整裁图保留细节，图注另作可选中的译文。位置有疑问时降级到段落或对应页。
4. 先通读并统一术语。长文可按页分批，每批按原始 ID 返回译文，汇总后再合译。续句跨栏或跨页时，先将 ID 移到同一段连续位置，再合并翻译组，保留各自的来源矩形。逐段核对数字、单位、引用、代码和公式，确保每个保留的 ID 和其 `⟦PT…⟧` 标记各出现一次。
5. `pack` 检查源 ID 和占位符。用 `export-html` 导出预览，上传前对照原 PDF 和裁图文件检查版面。主代理逐篇 `upload`，使用返回的 `attachmentKey` 运行 `validate 译文.zip --attachment KEY`，核对 ZIP、存储的译文附件和源 PDF 的 SHA-256。常规验收以脚本结果为准。仅当用户要求界面实测，或排查确需原生交互的故障时，才读屏或截屏。 [阅读器交互复测](../../docs/development.md#按需复测阅读器交互)
6. API 写入由 Zotero 授权弹窗或已授权的 `ZOTERO_LOCAL_API_KEY` 处理。需要立即同步时，用 `upload` 返回的译文 `attachmentKey` 执行 `sync --attachment KEY --wait`，令牌从 Zotero 工具菜单取得并通过 `PAPERTANDEM_SYNC_TOKEN` 传入。等待超时用 `sync-status ID --wait` 继续查询。`completed` 表示发起端完成，接收端下载和打开须单独确认。
7. 有单独的笔记修改请求时，读取现有笔记，合并改动，再用 `update-note` 写回审阅过的完整 HTML。Better Notes 的 Markdown 自动同步由其自身设置控制。
