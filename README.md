# 知乎转 Markdown

把知乎专栏文章或单条回答复制到 Typora、Obsidian 等编辑器。保留公式、代码缩进和图片，文末附作者和原文链接。

**[安装脚本](https://raw.githubusercontent.com/RustyPiano/zhihu-to-markdown/main/zhihu_to_markdown.user.js)** · [查看源码](./zhihu_to_markdown.user.js) · [反馈问题](https://github.com/RustyPiano/zhihu-to-markdown/issues/new)

## 使用

先安装 [Tampermonkey](https://www.tampermonkey.net/)，再点击上方的安装链接并确认。已经打开的知乎页面需要刷新。如果浏览器只显示源码，也可以在 Tampermonkey 中新建脚本，用完整源码替换模板并保存。

- **专栏文章**　点击页面右下角的「复制 Markdown」。有头图时，头图放在标题下方。
- **问题页和回答详情页**　找到想保存的回答，点击作者旁的「复制 Markdown」。如果回答折叠了，先点「阅读全文」。

按钮显示「已复制」后，在编辑器里粘贴即可。浏览器拒绝自动复制时，脚本会选中生成的 Markdown，按 `Ctrl+C` 或 `⌘C` 即可复制。

脚本沿用原安装名称「知乎专栏转Markdown」。从 1.0 升级时，如果脚本管理器提示新增页面，请确认允许访问知乎问题页和回答短链接。

## 复制结果示例

````markdown
# 如何计算向量的长度？

给定向量 $\boldsymbol{x}=(3,4)$，它的长度为

$$
\|\boldsymbol{x}\| = \sqrt{3^2+4^2} = 5
$$

```python
from math import hypot

def length(x, y):
    return hypot(x, y)
```

---

作者：[作者名](作者主页) · [查看原文](回答永久链接)
````

## 转换细节

- 公式优先读取原始 LaTeX。行内公式使用 `$…$`，独立公式使用 `$$`。兼容知乎末尾的 `\\` 标记，将 `\bm` 转为 `\boldsymbol`。编辑器需要开启数学公式渲染。
- 保留标题、引用、嵌套列表、代码块和表格。合并单元格的内容放在左上角，其余位置留空。
- 图片优先使用原图地址，保留题注。脚本不下载图片，离线时或原图失效后可能无法显示。
- 保留链接卡片的标题和目标网址，去掉知乎搜索词的自动链接。
- 脚本只读取当前页面已加载的内容，在浏览器内转换，不上传正文或剪贴板内容。

## 反馈与开发

遇到格式问题，请在 [Issue](https://github.com/RustyPiano/zhihu-to-markdown/issues/new) 中附上可公开访问的链接、浏览器和脚本版本，以及出错的几行 Markdown 和预期结果。

脚本是单个 JavaScript 文件，使用时无需构建。开发测试使用 Node.js 24 和 Playwright，在本地页面中检查转换结果，不需要登录知乎。

```sh
npm ci
npx playwright install chromium webkit
npm test
BROWSER=webkit npm test
```

## 致谢

感谢 [XiaoBaiXBS](https://github.com/RustyPiano/zhihu-to-markdown/issues/1) 提出保留头图与来源的建议，[3plus10i](https://github.com/RustyPiano/zhihu-to-markdown/pull/2) 贡献图片、表格、链接卡片与按钮交互的改进，以及 [toyaix](https://github.com/toyaix/zhihu-to-markdown/commit/d6ad03d62ed7e1925d0891a9b5df550e297b83da) 对嵌套列表和链接处理的改进。

[MIT License](./LICENSE)
