---
name: papertandem-translation
description: 为 Zotero 10 中的论文生成、校验、更新或同步 PaperTandem 中文译文包。适用于 agent 已有论文 PDF、DOI 或 Zotero 附件 key，并需要可以选区联动的本地译文。
---

# 生成 PaperTandem 译文包

在 PaperTandem 项目根目录运行 `python3 tools/papertandem.py`。提取和裁图需要 PyMuPDF，校验和打包需要 Node.js。附带 [操作示例](references/example.md) 和项目内 [译文包格式](../../docs/format.md)。

1. 先用 DOI、标题或条目 key 定位个人库中的论文。用 `inspect` 确认所选 PDF 版本，并用 `get-pdf` 复制 Zotero 中实际保存的 PDF。用户要求新增论文时，复用匹配条目，或通过 `import-pdf --doi` / `--metadata` 创建条目和存储附件。
2. 对保存后的 PDF 运行 `extract`。查看生成的 `source.json` 与原 PDF，核对跨栏阅读顺序、标题、段落、图表、公式、脚注及页码。使用解析器坐标或经核对的原页位置。无法确认句子位置时，保留段落或页码。对于裁图，用 `crop` 产生可以引用的素材。
3. 阅读整篇论文，统一术语后填写 `translations.json`。对每段核对原文、引用、数字、单位、公式占位符及完整性。保持 `⟦PT…⟧` 标记原样，每个标记在对应译文中出现一次。需要合译时，只合并同一正文段、列表项、图注或脚注内连续的原文 ID。翻译正文、图注和脚注的文字，同时保留图表和公式的原始信息。
4. 运行 `pack` 和 `validate`。确认清单中的 key 和 SHA-256 对应目标 PDF，再运行 `upload`。本地 API 写入使用 Zotero 授权弹窗或用户已提供的 `ZOTERO_LOCAL_API_KEY`。
5. 用户需要主动同步时，等上传返回成功，再用返回的附件 key 执行 `sync --attachment KEY --wait`。专用令牌来自 Zotero 的工具菜单，通过 `PAPERTANDEM_SYNC_TOKEN` 传入。同步任务超时仍可用 `sync-status ID --wait` 查询。只有返回 `completed` 才报告发起端同步完成；在接收端单独核对下载和打开。
6. 有单独的笔记修改请求时，先读取现有笔记，合并改动，并用 `update-note` 写回审阅过的完整 HTML。Better Notes 的 Markdown 自动同步由其自身设置控制。
