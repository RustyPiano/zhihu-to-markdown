import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { dirname } from 'node:path';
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
    await page.addScriptTag({ path: 'node_modules/client-zip/worker.js' });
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
    await page.locator('.zhmd-status.visible').filter({ hasText: '全文已复制为Markdown' }).waitFor();
    assert.equal(await target.textContent(), 'Markdown');
    return page.evaluate(() => window.copied);
}

test('问题描述、其他回答和新加载的回答相互独立', async t => {
    const id = '1999999999999999999';
    const page = await open(t, answerUrl, `<h1 class="QuestionHeader-title">如何计算？</h1>
        <div class="RichText ztext">问题描述</div>${answer(4, '甲')}${answer(23, '乙')}`);
    assert.equal(await copy(page, 1), `# 如何计算？\n\n乙\n\n---\n\n原文链接：[${answerUrl}](${answerUrl})  \n作者：[作者23](https://www.zhihu.com/people/a23)`);
    await page.evaluate(html => document.body.insertAdjacentHTML('beforeend', html), answer(id, '丙'));
    assert.match(await copy(page, 2), new RegExp('丙[\\s\\S]*answer/' + id + '[\\s\\S]*作者' + id));
    assert.equal(await page.locator(button).count(), 3);
});

test('折叠回答不覆盖剪贴板，展开后复制当前全文', async t => {
    const page = await open(t, 'https://www.zhihu.com/question/12', answer(23, '摘要').replace('class="RichContent"', 'class="RichContent is-collapsed"'));
    await page.locator(button).click();
    assert.equal(await page.locator('.zhmd-status').innerText(), '请先展开全文');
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
         <div class="ContentItem-time" role="button">编辑于 2026-06-30 22:25<span>・广东</span></div>
         <div class="AuthorInfo-head"><a class="UserLink-link" href="//www.zhihu.com/people/a">甲</a></div>`);
    assert.equal(await copy(page), `# 示例

![封面](https://pic.zhimg.com/cover.jpg)

![](https://pic.zhimg.com/original.jpg)  \n*曲线*

---

原文链接：[${articleUrl}](${articleUrl})  \n作者：[甲](https://www.zhihu.com/people/a)  \n时间：编辑于 2026-06-30 22:25・广东`);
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
    assert.ok((await copy(page)).includes('> **[链接]** [文章](https://example.com/a%28b%29)\n\n搜索词  \n文本 \\[x\\]\\*'));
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
    assert.equal(await copy(page), `内容\n\n---\n\n原文链接：[${answerUrl}](${answerUrl})`);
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
    assert.equal(await page.locator('.zhmd-status').innerText(), '未找到可复制的正文');
    assert.equal(await page.evaluate(() => window.copied), undefined);
});

async function menuAction(page, label) {
    await page.locator('.zhmd-more').first().hover();
    await page.getByRole('button', { name: label, exact: true }).click();
}

test('加载中的链接卡片从外层读取标题，不输出占位图和标记值', async t => {
    const page = await article(t, '<a class="LinkCard" data-text="目录" href="/p/321"><span class="LinkCard-title loading" data-text="true"></span></a>'
        + '<a class="LinkCard" href="/p/456"><img src="/avatar.jpg"></a>');
    const md = await copy(page);
    assert.match(md, /\[目录\]\(https:\/\/zhuanlan.zhihu.com\/p\/321\)/);
    assert.doesNotMatch(md, /true|avatar/);
});

test('上下标、英文边界、脚注复用、视频与代码换行', async t => {
    const page = await article(t, `<p>H<sub>2</sub>O x<sup>2</sup> <b>large </b>language<em> model</em></p>
        <p>引文<sup data-url="https://example.org" data-text="出处">1</sup>再引<sup data-url="https://example.org" data-text="出处">1</sup></p>
        <a class="VideoCard" href="/video/77"><img src="/poster"></a>
        <pre><code>if ready:<br>    run()</code></pre>`);
    const md = await copy(page);
    assert.ok(md.includes('H<sub>2</sub>O x<sup>2</sup> **large** language *model*'));
    assert.ok(md.includes('if ready:\n    run()'));
    assert.ok(md.includes('引文[^1]再引[^1]'));
    assert.equal(md.match(/\[\^1\]: \[出处\]\(https:\/\/example.org\/\)/g).length, 1);
    assert.ok(md.includes('[查看视频](https://zhuanlan.zhihu.com/video/77)'));
});

test('独占段落的矩阵和编号、图片公式、表格中的独立公式', async t => {
    const tex = String.raw`\begin{bmatrix}a&b\\c&d\end{bmatrix}\tag{2}`;
    const page = await article(t, `<p><span class="ztext-math" data-tex="${tex}"></span> </p>
        <p>求<span class="ztext-math"><img alt="x^2"></span></p>
        <table><tr><td><span class="ztext-math" data-display="block" data-tex="a+b"></span></td></tr></table>`);
    const md = await copy(page);
    assert.ok(md.includes('$$\n' + tex + '\n$$'));
    assert.ok(md.includes('求$x^2$'));
    assert.ok(md.includes('| $a+b$ |'));
});

test('图片或公式缺少来源时给出具体提示', async t => {
    const page = await article(t, '<p>见图<img src="data:image/gif;base64,AAAA"><span class="ztext-math"></span></p>');
    assert.match(await copy(page), /〔图片未加载〕〔公式未加载〕/);
    assert.match(await page.locator('.zhmd-status').innerText(), /1 张图片未加载，1 处公式缺少源码/);
});

const exportCard = '<a class="LinkCard" data-text="标题" href="/p/321"><span class="tag">回答</span></a>';
const exportHeader = '<div class="AuthorInfo-name">甲</div><div class="ContentItem-time">编辑于 2026-06-30 22:25・广东</div>';
const exportFooter = `> **[回答]** [标题](https://zhuanlan.zhihu.com/p/321)\n\n---\n\n原文链接：[${articleUrl}](${articleUrl})  \n作者：甲  \n时间：编辑于 2026-06-30 22:25・广东`;

test('工具栏延迟挂载不重复，正文模式排除头尾，普通下载不请求图片', async t => {
    const page = await article(t, '<p>正文</p>' + exportCard, exportHeader + '<img class="Post-TitleImage" src="/one.jpg">');
    await page.evaluate(() => {
        document.querySelector('article').insertAdjacentHTML('beforeend', '<div class="ContentItem-actions"></div>');
        window.GM_xmlhttpRequest = () => { window.requested = true; };
    });
    await page.locator('.ContentItem-actions .zhmd').waitFor();
    assert.equal(await page.locator(button).count(), 1);
    await menuAction(page, '仅复制正文');
    assert.equal(await page.locator('.zhmd-status.visible').innerText(), '正文已复制为Markdown');
    assert.equal(await page.evaluate(() => window.copied), '正文\n\n[标题](https://zhuanlan.zhihu.com/p/321)');
    const [file] = await Promise.all([page.waitForEvent('download'), menuAction(page, '下载全文')]);
    assert.equal(file.suggestedFilename(), '示例.md');
    assert.equal(await page.locator('.zhmd-status.visible').innerText(), 'Markdown 已导出');
    const downloaded = await readFile(await file.path(), 'utf8');
    assert.equal(downloaded, await copy(page));
    assert.ok(downloaded.endsWith(exportFooter));
    assert.equal(await page.evaluate(() => window.requested), undefined);
});

test('菜单与快捷键复制选区，保留行内格式和来源，不复制其他段落', async t => {
    const page = await article(t, '<p>前文<b>重点</b> <span class="ztext-math" data-tex="x^2">图形</span></p><p>尾段</p>',
        '<div class="AuthorInfo-head"><a class="UserLink-link" href="//www.zhihu.com/people/a">甲</a></div>'
        + '<div class="ContentItem-time">编辑于 2026-06-30 22:25・广东</div>');
    const footer = `\n\n---\n\n原文链接：[${articleUrl}](${articleUrl})  \n作者：[甲](https://www.zhihu.com/people/a)`;
    await page.evaluate(() => {
        const selection = window.getSelection();
        selection.setBaseAndExtent(document.querySelector('b').firstChild, 0, document.querySelector('.ztext-math').firstChild, 1);
    });
    await menuAction(page, '复制选区');
    assert.equal(await page.locator('.zhmd-status.visible').innerText(), '选区已复制为Markdown');
    assert.equal(await page.evaluate(() => window.copied), '**重点** $x^2$' + footer);
    await page.evaluate(() => window.getSelection().selectAllChildren(document.querySelector('b')));
    await page.keyboard.press('Alt+Shift+KeyM');
    assert.equal(await page.evaluate(() => window.copied), '**重点**' + footer);
});

test('多个回答之间的选区不会误复制', async t => {
    const page = await open(t, answerUrl, answer(11, '第一条') + answer(22, '第二条'));
    await page.evaluate(() => window.getSelection().selectAllChildren(document.body));
    await page.locator('.zhmd-more').first().hover();
    assert.ok(await page.getByText('复制选区').isDisabled());
    await page.keyboard.press('Escape');
    assert.ok(await page.locator('.zhmd-menu').isHidden());
});

test('离线包校验文件，重复图片只请求一次，保留普通链接、代码和失败图片网址', async t => {
    const src = 'https://pic1.zhimg.com/a.png';
    const page = await article(t, `<p><img src="${src}"><img src="${src}"><a href="${src}">图源</a></p>
        <pre>${src}</pre><img src="https://pic2.zhimg.com/b.jpg"><img src="https://example.org/not.jpg">
        <img data-original="https://pic3.zhimg.com/b.jpg" src="https://pic3.zhimg.com/small.png">` + exportCard, exportHeader);
    await page.evaluate(() => {
        window.requests = [];
        window.GM_xmlhttpRequest = req => {
            window.requests.push([req.url, req.anonymous, req.redirect]);
            if (req.url.endsWith('/b.jpg')) return req.onerror();
            const canvas = document.createElement('canvas');
            canvas.toBlob(blob => req.onload({ status: 200, response: blob }));
        };
    });
    const [file] = await Promise.all([page.waitForEvent('download'), menuAction(page, '下载全文和图片')]);
    assert.equal(file.suggestedFilename(), '示例.zip');
    const zip = await file.path();
    execFileSync('unzip', ['-t', zip]);
    // Git for Windows 的 unzip 会先展开工作目录中的 *.md。
    const md = execFileSync('unzip', ['-p', zip, '*.md'], { encoding: 'utf8', cwd: dirname(zip) });
    assert.ok(md.endsWith(exportFooter));
    assert.equal(md.match(/!\[\]\(images\/001.png\)/g).length, 2);
    assert.ok(md.includes('[图源](' + src + ')') && md.includes('\n' + src + '\n'));
    assert.ok(md.includes('https://pic2.zhimg.com/b.jpg'));
    assert.ok(md.includes('https://example.org/not.jpg'));
    assert.ok(md.includes('![](images/004.png)'));
    assert.equal(execFileSync('unzip', ['-p', zip, 'images/001.png']).subarray(1,4).toString(), 'PNG');
    assert.deepEqual(await page.evaluate(() => window.requests),
        [[src, true, 'error'], ['https://pic2.zhimg.com/b.jpg', true, 'error'],
            ['https://pic3.zhimg.com/b.jpg', true, 'error'], ['https://pic3.zhimg.com/small.png', true, 'error']]);
    assert.match(await page.locator('.zhmd-status').innerText(), /Markdown 和图片已打包，2 张图片保留在线链接/);
});

test('全文为卡片添加引用和类型标签，选区保留普通链接', async t => {
    const page = await article(t, ['回答', '文字', '链接'].map(tag =>
        `<a class="LinkCard" data-text="标题" href="/p/321"><span class="tag">${tag}</span></a>`
    ).join(''));
    const md = await copy(page);
    const target = '[标题](https://zhuanlan.zhihu.com/p/321)';
    assert.ok(md.includes(['回答', '文字', '链接'].map(tag => `> **[${tag}]** ${target}`).join('\n\n')));
    await page.evaluate(() => window.getSelection().selectAllChildren(document.querySelector('.Post-RichText')));
    await page.keyboard.press('Alt+Shift+KeyM');
    assert.equal(await page.evaluate(() => window.copied), target.repeat(3) + `\n\n---\n\n原文链接：[${articleUrl}](${articleUrl})`);
});

test('悬停向上展开，移入菜单保持，离开延时关闭并复位箭头', async t => {
    const page = await article(t, '<p>正文</p>', '<div style="height:300px"></div>');
    const more = page.locator('.zhmd-more');
    const menu = page.locator('.zhmd-menu');
    const arrow = () => more.evaluate(el => getComputedStyle(el, '::after').transform);
    const closed = await arrow();
    await page.locator(button).hover();
    assert.equal(await more.getAttribute('aria-expanded'), 'true');
    assert.notEqual(await arrow(), closed);
    assert.deepEqual(await menu.locator('button').allTextContents(), ['下载全文和图片', '下载全文', '复制选区', '仅复制正文']);
    const box = await menu.boundingBox();
    assert.ok(box.y + box.height < (await more.boundingBox()).y);
    await menu.hover();
    await page.waitForTimeout(320);
    assert.ok(await menu.isVisible());
    await page.mouse.move(600, 500);
    assert.ok(await menu.isVisible());
    await menu.waitFor({ state: 'hidden' });
    assert.equal(await arrow(), closed);
    await more.hover();
    await page.keyboard.press('Escape');
    assert.equal(await more.getAttribute('aria-expanded'), 'false');
    assert.equal(await arrow(), closed);
});

test('切换回答与点击外部同步更新箭头，向下展开时正文最近', async t => {
    const page = await open(t, answerUrl, answer(23, '甲') + '<div style="height:250px"></div>' + answer(24, '乙'));
    const more = page.locator('.zhmd-more');
    const expanded = () => more.evaluateAll(nodes => nodes.map(el => el.getAttribute('aria-expanded')));
    await more.first().hover();
    assert.deepEqual(await expanded(), ['true', 'false']);
    assert.deepEqual(await page.locator('.zhmd-menu button').allTextContents(), ['仅复制正文', '复制选区', '下载全文', '下载全文和图片']);
    await more.last().hover();
    assert.deepEqual(await expanded(), ['false', 'true']);
    await page.mouse.click(600, 500);
    assert.deepEqual(await expanded(), ['false', 'false']);
});

test('复制成功后 Toast 自动消失，按钮保持原样', async t => {
    const page = await article(t, '正文');
    await copy(page);
    const toast = page.locator('.zhmd-status');
    assert.equal(await toast.innerText(), '全文已复制为Markdown');
    assert.equal(await toast.getAttribute('data-kind'), 'success');
    await toast.waitFor({ state: 'hidden' });
    assert.equal(await page.locator(button).textContent(), 'Markdown');
});

test('打包期间显示进度，完成后恢复图标并显示成功提示', async t => {
    const page = await article(t, '<img src="https://pic1.zhimg.com/a.png">');
    await page.evaluate(() => {
        window.GM_xmlhttpRequest = req => {
            window.finishImage = () => document.createElement('canvas').toBlob(blob => req.onload({ status: 200, response: blob }));
        };
    });
    await menuAction(page, '下载全文和图片');
    await page.locator('.zhmd-status.visible[data-kind=progress]').waitFor();
    assert.equal(await page.locator(button).getAttribute('aria-busy'), 'true');
    assert.ok(await page.locator('.zhmd-copy svg').isHidden());
    await Promise.all([page.waitForEvent('download'), page.evaluate(() => window.finishImage())]);
    assert.equal(await page.locator('.zhmd-status').innerText(), 'Markdown 和图片已打包');
    assert.ok(await page.locator('.zhmd-copy svg').isVisible());
});
