# 将一篇论文译成中文

以下命令从 PaperTandem 仓库根目录运行。示例 key 要替换成 Zotero 实际返回的值。

## 定位原始附件

```bash
python3 tools/papertandem.py find '论文题名或 DOI'
python3 tools/papertandem.py inspect PUBA2222
workspace=$(mktemp -d)
pdf_key=PDFA2222
python3 tools/papertandem.py get-pdf "$pdf_key" "$workspace/paper.pdf"
python3 tools/papertandem.py extract "$workspace/paper.pdf" "$workspace/draft" --pdf-key "$pdf_key"
cp -a "$workspace/draft" "$workspace/review"
```

如需新增论文，可以对下载好的 PDF 执行 `import-pdf paper.pdf --doi 10.1234/example`，也可以用 `--metadata item.json` 提供已核对的 Zotero 元数据，或用 `--parent PUBA2222` 给已有条目添加 PDF。继续用返回的 PDF key 下载 Zotero 存储副本并提取。

## 校正结构并填写译文

在 `review/source.json` 保留原始 ID、页索引和有把握的矩形，按实际阅读顺序调整块。对双栏论文整页校正的做法见 [FAST’18 案例](fast18-layout.md)。

假设校正稿的同一段落中有连续的 `p1-s1`、`p1-s2`，`p1-s1` 的 `input` 有一个行内公式标记 `⟦PT1⟧`。另有图注 `fig1-s1`。将译文写入 `review/translations.json`。

```json
{
  "title": "本地文献处理方法",
  "groups": [
    { "source": ["p1-s1", "p1-s2"], "text": "该方法使用 ⟦PT1⟧，并在本地保留结果。" },
    { "source": ["fig1-s1"], "text": "本地处理流程。" }
  ]
}
```

用 `crop` 保留完整布局。页索引从 0 开始，坐标以 PDF 左下为原点，依次为左、下、右、上。

```bash
python3 tools/papertandem.py crop "$workspace/paper.pdf" "$workspace/review" 2 74 215 521 510 images/figure-1.png
```

下面的正文块引用包内资源，并将只有文字的图注 ID 移入 `caption`。已经由裁图保留的重复图例可以从独立正文段和对应译文中去掉。

```json
{
  "type": "figure",
  "id": "figure-1",
  "label": "图 1",
  "alt": "本地处理流程图",
  "image": "images/figure-1.png",
  "caption": ["fig1-s1"],
  "location": { "pageIndex": 2, "rects": [[74, 215, 521, 510]] }
}
```

`segments[ID]` 保存 `sourceText`、带标记的 `input`、`locations` 和可选的 `tokens`。将脚注正文移入 `footnotes` 并保留位置，将正文对应的 token 值设为 `{"type":"footnote","id":"note-1","label":"1"}`。每个保留的源 ID 只出现在一个结构位置和一项译文中。

## 打包与校验

```bash
python3 tools/papertandem.py pack "$workspace/review" "$workspace/review/translations.json" "$workspace/translation.zip"
python3 tools/papertandem.py export-html "$workspace/translation.zip" "$workspace/preview.html"
```

`pack` 检查源 ID、占位符和包结构。上传前对照原 PDF、裁图文件和 HTML 预览，检查阅读顺序、公式、脚注、图例和裁切边界。只交付本地 ZIP 时，运行 `validate "$workspace/translation.zip"` 复核包结构。

## 写入 Zotero 并用脚本验收

```bash
python3 tools/papertandem.py upload "$workspace/translation.zip" > "$workspace/upload.json" &&
  attachment_key=$(python3 -c 'import json, sys; print(json.load(sys.stdin)["attachmentKey"])' < "$workspace/upload.json") &&
  python3 tools/papertandem.py validate "$workspace/translation.zip" --attachment "$attachment_key"
```

本地 API 的写入许可由 Zotero 弹窗授予。单次许可可能在分阶段上传时再次询问。用户选择「始终允许」后，CLI 会记住该 Zotero 实例对应的授权。已获授权的自动化也可通过 `ZOTERO_LOCAL_API_KEY` 传入写入凭据。

`validate --attachment` 通过本地 API 只读回查附件，核对父条目、标签、已存 ZIP 的字节和源 PDF 的 SHA-256。命令成功即完成常规验收。 [按需复测阅读器交互](../../../docs/development.md#按需复测阅读器交互)

## 按返回的附件 key 同步

需要立即同步时，从 Zotero 的「工具 → PaperTandem：复制本机同步令牌」获取令牌。`upload` 返回的 `attachmentKey` 是译文 ZIP 的 key，下面假设它为 `ZIPA2222`。在 Bash 终端无回显地粘贴令牌，环境变量的作用域限于子 shell。

```bash
(
  read -rs -p '粘贴 PaperTandem 同步令牌后回车 ' PAPERTANDEM_SYNC_TOKEN
  printf '\n'
  export PAPERTANDEM_SYNC_TOKEN
  python3 tools/papertandem.py sync --attachment ZIPA2222 --wait
)
```

等待超时后，使用返回的任务 ID 和同一令牌执行 `sync-status ID --wait`。如果任务失败，依据返回的错误处理账号、附件同步设置或冲突。`completed` 确认发起端的同步，在另一端还需同步、下载并打开译文。
