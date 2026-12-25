# 知乎转 Markdown

一键复制知乎专栏文章、单条回答或选中的段落。保留 LaTeX 公式、代码缩进、图片和出处，也可以把文章和图片一起下载，离线阅读。

**[从 Greasy Fork 安装](https://greasyfork.org/zh-CN/scripts/562646)** · [从 GitHub 安装](https://raw.githubusercontent.com/RustyPiano/zhihu-to-markdown/main/zhihu_to_markdown.user.js) · [操作演示](./docs/demo.gif) · [English](./README_EN.md)

![知乎专栏节选和实际生成的 Markdown 对照](./docs/comparison.png)

示例节选自一隅认知的[黄金分割法专栏文章](https://zhuanlan.zhihu.com/p/581010160)。演示页用原文片段展示脚本输出，便于左右对照。

## 使用

先安装 [Tampermonkey](https://www.tampermonkey.net/)，再从上方两个渠道任选一个安装脚本。刷新知乎页面，在文章或回答的操作栏点击「复制 Markdown」，然后粘贴到编辑器。空间不足时，按钮会缩短为「Markdown」或「MD」。

- **只要正文**　点击旁边的下拉箭头，选择「仅复制正文」，省去标题、头图和文末出处。
- **摘录一段**　在同一篇正文内选中文字，按 `Alt+Shift+M`（Mac 上是 `⌥⇧M`），或从下拉菜单选择「复制选中内容」。摘录会保留作者和原文链接。
- **保存文件**　选择「下载 Markdown」获取 `.md` 文件。需要离线看图时，选择「下载 Markdown 和图片」，解压后把 `.md` 文件与 `images` 目录放在一起。

回答折叠时请先展开全文。浏览器拒绝自动复制时，脚本会选中生成的 Markdown，按 `Ctrl+C` 或 `⌘C` 即可。脚本管理器中沿用原名「知乎专栏转Markdown」，更新无需重复安装。

## 内容和权限

- 独立公式与行内公式分别使用 `$$` 和 `$`。保留矩阵和公式编号，兼容知乎末尾的 `\\` 标记，并将 `\bm` 转成 `\boldsymbol`。请在编辑器中开启数学公式渲染。
- 保留上下标、脚注、引用、嵌套列表和表格。合并单元格写在左上角，其他位置留空。视频和链接卡片保留链接。
- 普通复制和单独下载 Markdown 使用在线图片。打包时才会向 `zhimg.com` 请求图片，不附带登录 Cookie。原图不可用时尝试页面显示的版本。仍然失败的图片保留在线链接，脚本会提示数量。部分动图只有封面。
- 转换在浏览器内完成。脚本不上传正文或剪贴板内容。脚本管理器通过 `@require` 加载固定版本的 [client-zip](https://github.com/Touffy/client-zip)，并在脚本头中指定 SHA-256 校验值。

## 反馈和开发

请在 [Issue](https://github.com/RustyPiano/zhihu-to-markdown/issues/new) 中附上公开页面链接、浏览器与脚本版本、出错的几行 Markdown 和预期结果。

编辑 [用户脚本](./zhihu_to_markdown.user.js) 即可开发，无需构建。使用 Node.js 24、Playwright 和 `unzip` 运行测试。

```sh
npm ci
npx playwright install chromium webkit
npm test
BROWSER=webkit npm test
```

[实页验证样本](./docs/verification.md) · [版本记录](https://github.com/RustyPiano/zhihu-to-markdown/releases)

## 致谢

感谢 [XiaoBaiXBS](https://github.com/RustyPiano/zhihu-to-markdown/issues/1) 提出保留头图与来源的建议，[3plus10i](https://github.com/RustyPiano/zhihu-to-markdown/pull/2) 贡献图片、表格、链接卡片与按钮交互的改进，以及 [toyaix](https://github.com/toyaix/zhihu-to-markdown/commit/d6ad03d62ed7e1925d0891a9b5df550e297b83da) 对嵌套列表和链接处理的改进。

[MIT License](./LICENSE)
