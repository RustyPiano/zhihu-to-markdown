import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { chromium, webkit } from 'playwright';

const engine = process.env.BROWSER || 'chromium';
let browser;
before(async () => { browser = await { chromium, webkit }[engine].launch(); });
after(async () => { await browser?.close(); });

const articleUrl = 'https://zhuanlan.zhihu.com/p/113';
const answerUrl = 'https://www.zhihu.com/question/12/answer/23';
const button = '.zhmd-copy';

async function open(t, url, html) {
    const page = await browser.newPage();
    t.after(() => page.close());
    page.setDefaultTimeout(3000);
    await page.route('**/*', route => route.request().isNavigationRequest()
        ? route.fulfill({ contentType: 'text/html; charset=utf-8', body: '<!doctype html>' + html })
        : route.abort());
    await page.goto(url);
    await page.evaluate(() => {
        window.GM_setClipboard = text => { window.copied = text; };
    });
    await page.addScriptTag({ path: 'zhihu_to_markdown.user.js' });
    return page;
}

function article(t, content, header = '') {
    return open(t, articleUrl + '?utm_source=share#comments', `
        <div class="RichText ztext">干扰文本</div>
        <article class="Post-Main">
            <h1 class="Post-Title">示例</h1>${header}
            <div class="RichText ztext Post-RichText">${content}</div>
        </article>`);
}

function answer(id, text) {
    return `<div class="ContentItem AnswerItem" name="${id}">
        <div class="AuthorInfo-head"><span class="AuthorInfo-name"><a class="UserLink-link"
          href="//www.zhihu.com/people/a${id}">作者${id}</a></span></div>
        <div class="RichContent"><div class="RichContent-inner">
            <span class="RichText ztext CopyrightRichText-richText">${text}</span>
        </div></div>
    </div>`;
}

async function copy(page, index = 0) {
    const target = page.locator(button).nth(index);
    await target.click();
    await target.filter({ hasText: '已复制' }).waitFor();
    return page.evaluate(() => window.copied);
}

test('问题描述、其他回答和新加载的回答相互独立', async t => {
    const id = '1999999999999999999';
    const page = await open(t, answerUrl, `<h1 class="QuestionHeader-title">如何计算？</h1>
        <div class="RichText ztext">问题描述</div>${answer(4, '甲')}${answer(23, '乙')}`);
    assert.equal(await copy(page, 1), `# 如何计算？\n\n乙\n\n---\n\n作者：[作者23](https://www.zhihu.com/people/a23) · [查看原文](${answerUrl})`);
    await page.evaluate(html => document.body.insertAdjacentHTML('beforeend', html), answer(id, '丙'));
    assert.match(await copy(page, 2), new RegExp('丙[\\s\\S]*作者' + id + '.*answer/' + id));
    assert.equal(await page.locator(button).count(), 3);
});

test('折叠回答不覆盖剪贴板，展开后复制当前全文', async t => {
    const page = await open(t, 'https://www.zhihu.com/question/12', answer(23, '摘要').replace('class="RichContent"', 'class="RichContent is-collapsed"'));
    await page.locator(button).click();
    assert.equal(await page.locator(button).innerText(), '请先展开全文');
    assert.equal(await page.evaluate(() => window.copied), undefined);
    await page.evaluate(() => {
        document.querySelector('.RichContent').classList.remove('is-collapsed');
        document.querySelector('.ztext').innerHTML = '<p>完整正文</p>';
    });
    assert.match(await copy(page), /完整正文[\s\S]*answer\/23/);
});

test('专栏头图、作者、正文图片和干净的原文链接', async t => {
    const page = await article(t, `<figure><noscript><img src="old.jpg"></noscript><img
        src="data:image/gif;base64,AAAA" data-original="//pic.zhimg.com/original.jpg"
        data-actualsrc="//pic.zhimg.com/small.jpg"><figcaption>曲线</figcaption></figure>`,
        `<meta itemprop="image" content="https://pic.zhimg.com/cover.jpg">
         <div class="AuthorInfo-head"><a class="UserLink-link" href="//www.zhihu.com/people/a">甲</a></div>`);
    assert.equal(await copy(page), `# 示例

![封面](https://pic.zhimg.com/cover.jpg)

![](https://pic.zhimg.com/original.jpg)  \n*曲线*

---

作者：[甲](https://www.zhihu.com/people/a) · [查看原文](${articleUrl})`);
});

test('头图与正文首图相同时只保留正文图片', async t => {
    const page = await article(t, '<img alt="示意图" src="/one.jpg">', '<img class="Post-TitleImage" src="/one.jpg">');
    assert.equal((await copy(page)).match(/one\.jpg/g).length, 1);
});

test('代码保留空行、缩进、反引号和语言，引用与列表保留层级', async t => {
    const page = await article(t, '<blockquote><p>示例</p><pre><code class="language-python">def f():\n    if x:\n\n\n        return "```"</code></pre></blockquote>'
        + '<ol start="10"><li>父项<ul><li>子项</li></ul></li><li>下一项</li></ol>'
        + '<p><code>a`b</code></p>');
    const md = await copy(page);
    assert.ok(md.includes('> ````python\n> def f():\n>     if x:\n>\n>\n>         return "```"\n> ````'));
    assert.ok(md.includes('10. 父项\n\n    - 子项\n11. 下一项'));
    assert.ok(md.includes('``a`b``'));
});

test('行内和独立公式、旧格式图片、Typora 和缺少 data-tex 的情况', async t => {
    const page = await article(t, String.raw`<p>向量<span class="ztext-math" data-tex="\bm{x}">重复渲染</span></p>
        <span class="ztext-math" data-tex="a\\b\\"></span>
        <span class="ztext-math"><script type="math/tex;mode=display">c+d</script></span>
        <img class="ee_img" alt="y"><span class="ztext-math">原始字符</span>`);
    const md = await copy(page);
    assert.ok(md.includes('向量$\\boldsymbol{x}$\n\n$$\na\\\\b\n$$\n\n$$\nc+d\n$$\n\n$y$原始字符'));
    assert.doesNotMatch(md, /重复渲染/);
});

test('无表头、单元格换行、竖线和表格标题', async t => {
    const page = await article(t, '<table><caption>对比</caption><tr><td>a|b</td><td>1<br>2</td></tr><tr><td>c</td><td>3</td></tr></table>');
    assert.ok((await copy(page)).includes('对比\n\n|  |  |\n| --- | --- |\n| a\\|b | 1<br>2 |\n| c | 3 |'));
});

test('链接卡片去掉中转，搜索词保留文本，链接和正文转义', async t => {
    const page = await article(t, `<div class="RichText-LinkCardContainer"><a class="LinkCard" data-text="文章"
        href="https://link.zhihu.com/?target=https%3A%2F%2Fexample.com%2Fa%28b%29">其他文字</a></div>
        <p><a href="https://www.zhihu.com/search?q=z">搜索词</a><br><a href="javascript:void(0)">文本</a> [x]*</p>`);
    assert.ok((await copy(page)).includes('[文章](https://example.com/a%28b%29)\n\n搜索词  \n文本 \\[x\\]\\*'));
});

test('剪贴板拒绝时只显示纯文本，支持键盘退出', async t => {
    const page = await article(t, '<pre>&lt;/textarea&gt;&lt;b&gt;示例&lt;/b&gt;</pre>');
    await page.evaluate(() => { window.GM_setClipboard = () => Promise.reject(new Error('denied')); });
    await page.locator(button).click();
    assert.match(await page.getByRole('textbox').inputValue(), /<\/textarea><b>示例<\/b>/);
    assert.equal(await page.locator('dialog b').count(), 0);
    await page.keyboard.press('Escape');
    await page.locator('dialog').waitFor({ state: 'detached' });
});

test('官方永久链接优先于页面地址和作者主页', async t => {
    const page = await open(t, 'https://www.zhihu.com/answer/23', `
        <div class="AnswerItem">
            <meta itemprop="url" content="https://www.zhihu.com/people/user">
            <meta itemprop="url" content="${answerUrl}?source=feed">
            <div class="RichContent-inner"><span class="RichText ztext">内容</span></div>
        </div>`);
    assert.equal(await copy(page), `内容\n\n---\n\n[查看原文](${answerUrl})`);
});

test('跨行和跨列的表格保持列位置', async t => {
    const page = await article(t, `<table>
        <tr><th>类别</th><th colspan="2">数据</th></tr>
        <tr><td rowspan="2">甲</td><td>1</td><td>2</td></tr>
        <tr><td>3</td><td>4</td></tr></table>`);
    assert.ok((await copy(page)).includes('| 类别 | 数据 |  |\n| --- | --- | --- |\n| 甲 | 1 | 2 |\n|  | 3 | 4 |'));
});

test('正文延迟出现，剪贴板使用浏览器接口', async t => {
    const page = await open(t, articleUrl, '<article class="Post-Main"></article>');
    assert.equal(await page.locator(button).count(), 0);
    await page.evaluate(() => {
        delete window.GM_setClipboard;
        Object.defineProperty(navigator, 'clipboard', {
            value: { async writeText(text) { window.copied = text; } }
        });
        document.querySelector('article').innerHTML = '<div class="Post-RichText">hello<span> world </span>again</div>';
    });
    assert.match(await copy(page), /^hello world again/);
});

test('内容为空时不报告复制成功', async t => {
    const page = await article(t, '<p class="ztext-empty-paragraph"></p>');
    await page.locator(button).click();
    assert.equal(await page.locator(button).innerText(), '未找到可复制的正文');
    assert.equal(await page.evaluate(() => window.copied), undefined);
});
