---
name: papertandem-translation
description: 为 Zotero 10 中的论文生成、审校、更新或同步 PaperTandem 中文译文包。适用于已有论文 PDF、DOI 或 Zotero 附件 key，并需要图文译文与原 PDF 双向定位的任务。
---

# 生成 PaperTandem 译文包

从 PaperTandem 项目根目录运行 `python3 tools/papertandem.py`。提取和裁图需要 PyMuPDF，校验和打包需要 Node.js。按需查阅 [命令示例](references/example.md)、[双栏论文校正案例](references/fast18-layout.md) 和 [译文包格式](../../docs/format.md)。

1. 用 DOI、标题或条目 key 定位个人库中的论文。用 `inspect` 确认 PDF 版本，再用 `get-pdf` 复制该附件的实际字节。用户要求新增论文时，可用 `import-pdf --parent` 添加存储附件，或通过 `--doi`、`--metadata` 创建条目。
2. 运行 `extract`，保留原始提取稿，在副本中校正 `source.json`。对照原 PDF 检查跨栏顺序、标题层级、图表、公式、脚注及页码。多子图、代码和复杂公式用完整裁图保留细节，图注另作可选中的译文。位置有疑问时降级到段落或对应页。
3. 先通读并统一术语。长文可按页分批，每批按原始 ID 返回译文，汇总后再合译。续句跨栏或跨页时，先将 ID 移到同一段连续位置，再合并翻译组，保留各自的来源矩形。逐段核对数字、单位、引用、代码和公式，确保每个保留的 ID 和其 `⟦PT…⟧` 标记各出现一次。
4. 运行 `pack`、`validate` 和 `export-html`，核对清单的 PDF key 和 SHA-256，检查排版与图片。`upload` 后在实际 Zotero PDF 阅读器抽查双向选择、原文定位、原生选区和图注或脚注。分别记录静态检查与阅读器实测结果。
5. API 写入由 Zotero 授权弹窗或已授权的 `ZOTERO_LOCAL_API_KEY` 处理。需要立即同步时，用 `upload` 返回的译文 `attachmentKey` 执行 `sync --attachment KEY --wait`，令牌从 Zotero 工具菜单取得并通过 `PAPERTANDEM_SYNC_TOKEN` 传入。等待超时用 `sync-status ID --wait` 继续查询。`completed` 表示发起端完成，接收端下载和打开须单独确认。
6. 有单独的笔记修改请求时，读取现有笔记，合并改动，再用 `update-note` 写回审阅过的完整 HTML。Better Notes 的 Markdown 自动同步由其自身设置控制。
