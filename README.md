# PaperTandem for Zotero

使用现代 Coding Agent 在 Zotero 里解锁双语对照阅读体验。原文和译文可通过选区双向定位。

译文由 AI Agent 一次生成，和 PDF 一起存在 Zotero 的论文条目下，随 Zotero 同步。

[安装插件](#安装插件) · [翻译第一篇论文](#翻译第一篇论文)

![PaperTandem 双语阅读界面，左边是英文 PDF，右边是中文译文。](docs/images/reading.png)

*在右边选中「并排」两个字，左边亮起对应的英文句子。勾选「显示原文整句」后，也可以直接在右边读和复制这句英文。*

## 安装插件

适用于 Zotero 桌面版 **10.0.9 起的 10.0.x 版本**。

在 Zotero 打开「工具 → 插件」，点右上角的齿轮，选「从文件安装插件」，然后选择这个 XPI 文件。

想从源码编译的话，在项目目录运行下面的命令。安装包会生成在 `dist/` 里。

```bash
python3 tools/build.py
```

之后打开一份 PDF，阅读器上方会出现「双语对照」按钮。

## 翻译第一篇论文

1. **在 Zotero 里选一篇论文。** 让 Zotero 保持打开。第一次可以挑个人库里一篇已经下载、能用鼠标选中文字的 PDF。
2. **打开本机连接。** 在 Zotero 的「设置 → 高级」勾选「允许此计算机上的其他应用程序与 Zotero 通讯」。这样翻译工具就能找到你的论文。
3. **把论文交给 Codex 等工具。** 在同一台电脑上用它打开 PaperTandem 项目目录。把下面的《论文标题》换成 Zotero 里的题名，再发给它。

   ```text
   先读 skills/papertandem-translation/SKILL.md。
   帮我把 Zotero 里的《论文标题》译成简体中文。
   ```

   生成译文时可用 `nix develop` 准备环境，也可使用 Python 虚拟环境和单独安装的 Node.js。如果 Zotero 弹窗询问是否允许写入，确认允许。 [环境配置](docs/development.md#开发环境)

4. **回 Zotero 打开原 PDF。** 论文条目下会多一个叫「PaperTandem · zh-CN」的 ZIP 文件。这就是译文数据包。双击同一条目下的原 PDF，再点「双语对照」。

## 阅读时怎么用

- **看对应译文。** 在左边拖选原文，右边会高亮与之对应的译文。
- **查原句。** 在右边拖选译文，左边会跳到原文。能定位到具体文字时，左边会短暂高亮。勾选右栏顶部的「显示原文整句」，就能在右边读和复制原句。
- **两边分开读。** 取消勾选「跟随选区」。需要回到原文时，选中译文，再点弹出的定位按钮。

换电脑时，先在两台电脑上启用 Zotero 的附件同步。另一台电脑装好插件后，同步这篇论文并下载 PDF 和译文 ZIP。如果右栏提示「译文包尚未下载」，点「下载并重试」。两个文件都在本地后，可以离线读。

## 其他文档

- [翻译命令和完整示例](skills/papertandem-translation/references/example.md)
- [双栏论文怎么校正版面](skills/papertandem-translation/references/fast18-layout.md)
- [译文包格式](docs/format.md) · [开发与测试](docs/development.md)
