# 将一篇论文译成中文

以下命令从 PaperTandem 仓库根目录运行。示例 key 需要替换为 Zotero 实际返回的值。

## 定位原始附件

```bash
python3 tools/papertandem.py find '论文题名或 DOI'
python3 tools/papertandem.py inspect PUBA2222
mkdir -p /tmp/papertandem-example
python3 tools/papertandem.py get-pdf PDFA2222 /tmp/papertandem-example/paper.pdf
python3 tools/papertandem.py extract /tmp/papertandem-example/paper.pdf /tmp/papertandem-example/work --pdf-key PDFA2222
```

首次添加 PDF 时，可以对下载好的 PDF 执行 `python3 tools/papertandem.py import-pdf paper.pdf --doi 10.1234/example`。也可以用 `--metadata item.json` 提供已核对的 Zotero 元数据，或用 `--parent PUBA2222` 追加已有条目的附件。继续用返回的 PDF key 下载 Zotero 存储副本并提取。

## 校正原文结构并填写译文

假设 `source.json` 中同一段落有连续的 `p1-s1`、`p1-s2`。`p1-s1` 的 `input` 为 `The method uses ⟦PT1⟧.`，标记存有行内公式。另有一段图注，其 ID 是 `fig1-s1`。译文可以这样填写。

```json
{
  "title": "本地文献处理方法",
  "groups": [
    { "source": ["p1-s1", "p1-s2"], "text": "该方法使用 ⟦PT1⟧，并在本地保留结果。" },
    { "source": ["fig1-s1"], "text": "本地处理流程。" }
  ]
}
```

实际 ID 以 `extract` 生成的文件为准。阅读源 PDF 时，若需要保留原始版面，可裁出一个区域供 `source.json` 中的 `figure`、`table`、`equation` 或行内公式引用。坐标以 PDF 左下为原点，页索引从 0 开始。

```bash
python3 tools/papertandem.py crop /tmp/papertandem-example/paper.pdf /tmp/papertandem-example/work 2 74 215 521 510 images/figure-1.png
```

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

`segments[ID]` 保存 `sourceText`、带标记的 `input`、`locations` 和可选的 `tokens`。将脚注移到 `footnotes` 时保留独立 ID 和原 PDF 位置；使用 `{"type":"footnote","id":"note-1","label":"1"}` 标记在正文出现的位置。每个源 ID 只出现于一个结构位置和一项译文。

## 校验、上传和同步

```bash
python3 tools/papertandem.py pack /tmp/papertandem-example/work /tmp/papertandem-example/work/translations.json /tmp/papertandem-example/translation.zip
python3 tools/papertandem.py validate /tmp/papertandem-example/translation.zip
python3 tools/papertandem.py upload /tmp/papertandem-example/translation.zip
```

如需立即同步，在 Zotero 的「工具 → PaperTandem：复制本机同步令牌」取得令牌，通过环境变量 `PAPERTANDEM_SYNC_TOKEN` 提供。这里用 `ZIPA2222` 表示上传命令返回的译文包附件 key。

```bash
python3 tools/papertandem.py sync --attachment ZIPA2222 --wait
```
