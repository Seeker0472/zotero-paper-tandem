# PaperTandem 译文包格式 v1

将 UTF-8 编码的 `manifest.json`、`document.json` 和 `alignment.json` 放在 ZIP 根目录。正文引用的图片放在 `images/` 内。三个 JSON 文件都必须存在。正文可以包含可阅读但暂时无法定位的内容。

## 附件标记与清单

译文包与源 PDF 共用一个 Zotero 父条目及文献库。将 ZIP 保存为 `imported_file` 附件，添加 `paper-tandem:pdf:<源 PDF 附件 key>` 标签。生成工具还写入 `paper-tandem:language:<语言>`，用于区分同一个 PDF 的多个目标语言。插件缺省读取 `zh-CN`，用实际 PDF 字节的 SHA-256 检查换版。更新同一 PDF 和语言时复用原译文 ZIP 附件。

```json
{
  "version": 1,
  "sourceKey": "7BST93WD",
  "sourceSHA256": "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
  "language": "zh-CN"
}
```

- `sourceKey` 是八位 Zotero 附件 key，`sourceSHA256` 是 64 位小写十六进制值。
- `language` 使用由连字符分隔的语言标签，例如 `zh-CN` 和 `zh-Hant`。匹配语言时忽略大小写。
- ZIP 上限为 192 MiB。清单上限为 64 KiB。正文和对齐 JSON 各最多 24 MiB。每个 JSON 上限均按解压后字节计算。

## 正文结构

`document.json` 根节点包含按阅读顺序排列的 `blocks`，可提供 `title` 和 `footnotes`。标题、段落、列表项、图注、表注和脚注内的句组 ID 可作为选区联动的目标。拆译或合译允许一个源句组对应多个目标 ID。句组内的 `content` 按顺序拼接。需要空格的语言在片段内保留空格。

```json
{
  "title": "扩散实验",
  "blocks": [
    {
      "id": "p1",
      "type": "paragraph",
      "groups": [
        {
          "id": "s1",
          "content": [
            "我们测量了",
            { "type": "strong", "content": ["粒子密度"] },
            " ρ",
            { "type": "sub", "content": ["0"] },
            "。",
            { "type": "footnote", "id": "fn1", "label": "1" }
          ]
        }
      ]
    },
    {
      "id": "fig1",
      "type": "figure",
      "label": "图 1",
      "image": "images/figure-1.png",
      "alt": "观测点随时间分散",
      "caption": [{ "id": "cap1", "content": ["观测到的粒子分布。"] }],
      "location": { "pageIndex": 1, "rects": [[60, 230, 480, 580]] }
    }
  ],
  "footnotes": [
    {
      "id": "fn1",
      "label": "1",
      "groups": [{ "id": "fn1-s1", "content": ["数值取初始时刻。"] }],
      "location": { "pageIndex": 0 }
    }
  ]
}
```

| 块 `type` | 字段 |
| --- | --- |
| `heading` | `id`、`groups`，可提供 `level`（1–6） |
| `paragraph` | `id`、`groups` |
| `list` | `id`、布尔值 `ordered`、`items`。每项包含独立的 `id` 和 `groups` |
| `figure`、`table`、`equation` | `id`、`label`，以及 `image`、`text` 或 `location` 中至少一项。可提供 `alt`、`caption` 和 `notes`，后两者使用句组数组 |

每个句组是 `{id, content}`。行内内容可使用 JSON 字符串、`{type, content}` 格式片段（`strong`、`em`、`sub`、`sup`），以及以下两种结构。

- `{type: "formula", text?, image?, alt?}`。提供公式文本、局部裁图或两者。复杂公式采用裁图，文本可作无图时的替代。
- `{type: "footnote", id, label}`。`id` 引用根节点 `footnotes` 内的对象。每条脚注有独立的 `id`、`label` 和 `groups`，可提供 `location`。正文引文标记直接作为文字保存。

正文中的块、列表项、句组和脚注共用一个 ID 命名空间。ID 长度为 1–96 个字符，以 ASCII 字母或数字开头，其余字符允许 ASCII 字母、数字、`_`、`.`、`:` 和 `-`。

图片接受 PNG、JPEG、WebP 和 GIF。路径以 `images/` 开头，最长 200 个字符。每段以 ASCII 字母或数字开头，其余字符允许 ASCII 字母、数字、`.`、`_` 和 `-`。单张图解压后最多 32 MiB，引用图片合计最多 128 MiB。插件从 ZIP 读取已引用的图片，译文与素材离线可读。

## 对齐与原页坐标

```json
{
  "groups": [
    {
      "id": "src1",
      "sourceText": "We measured the particle density.",
      "targets": ["s1"],
      "locations": [{ "pageIndex": 0, "rects": [[70, 660, 241, 672]] }]
    },
    {
      "id": "src-fig1",
      "sourceText": "",
      "targets": ["fig1"],
      "granularity": "region",
      "locations": [{ "pageIndex": 1, "rects": [[60, 230, 480, 580]] }]
    }
  ]
}
```

- 对齐 ID 在 `alignment.json` 内唯一。`targets` 引用正文中的 ID。`sourceText` 保存原文。图表和公式区域允许空的原文。
- `pageIndex` 从零开始。`rects` 使用 PDF 用户空间的左下原点，顺序是 `[左, 下, 右, 上]`，与 Zotero 阅读器的 PDF 批注一致。PDF 页的 CropBox 可有非零偏移。转换固定用解析器的页变换矩阵，显示缩放和旋转由阅读器处理。
- 同句跨行、跨栏时按行或按可辨认片段保留多个矩形。跨页时为每页写一个 `location`。仅知道页码时可省略 `rects`。未确认任何页时可用 `locations: []`。
- `granularity` 默认为 `sentence`。`paragraph` 指向位置可靠的整段，供句定位不可用时高亮。`region` 用于图表及公式。脚注及图注只要有可靠的文字位置，也可使用 `sentence`。至少在双栏、重复句和跨页环境各核对一组坐标。
- 原文到译文的联动优先按页和矩形定位。页上缺少可用的矩形时，可以用该页唯一的原文匹配补充。重复文本用矩形区分。译文到原文的联动从所选句组的目标 ID 找原页位置，使用同一份对齐数据。没有足够位置信息时仍保留可浏览的译文。
- 合译跨栏或跨页的一个句子时，在校正稿中把源 ID 放入同一段的连续位置，保留每个 ID 对应的页索引和矩形。独立裁图的区块通过本身的 `location` 提供区域对齐，图注则保留各句的文字位置。

图表、公式和脚注对象的 `location` 用于跳回原页，选区联动使用 `alignment.json`。同一对象可以同时具备两种定位。
