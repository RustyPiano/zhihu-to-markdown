// ==UserScript==
// @name         知乎专栏转Markdown
// @name:en      Zhihu to Markdown
// @namespace    https://github.com/RustyPiano/zhihu-to-markdown
// @version      1.1.0
// @description  一键复制知乎专栏文章和回答为 Markdown，保留公式、代码、图片、作者和原文链接。
// @description:en  Copy Zhihu articles and answers as Markdown with LaTeX, code, images and source links.
// @author       RustyPiano
// @license      MIT
// @homepage     https://github.com/RustyPiano/zhihu-to-markdown
// @supportURL   https://github.com/RustyPiano/zhihu-to-markdown/issues
// @match        https://zhuanlan.zhihu.com/p/*
// @match        https://www.zhihu.com/question/*
// @match        https://www.zhihu.com/answer/*
// @icon         https://static.zhihu.com/heifetz/favicon.ico
// @grant        GM_setClipboard
// @run-at       document-idle
// @noframes
// ==/UserScript==

(function () {
    'use strict';

    const isPost = location.hostname === 'zhuanlan.zhihu.com';
    const itemSelector = isPost ? '.Post-Main' : '.AnswerItem';
    const bodySelector = isPost
        ? '.Post-RichText, .Post-RichTextContainer .RichText.ztext'
        : '.RichContent-inner .RichText.ztext';

    function escapeText(text) {
        return text.replace(/[\\`*_[\]~$]/g, '\\$&')
            .replace(/&(?=#?\w+;)/g, '&amp;').replace(/</g, '&lt;')
            .replace(/^(\s*)([>#]|\+ |- |---)/, '$1\\$2')
            .replace(/^(\s*\d+)([.)])(?=\s)/, '$1\\$2');
    }

    function urlOf(raw) {
        if (!raw?.trim() || !URL.canParse(raw, location.href)) return '';
        let url = new URL(raw, location.href);
        if (url.hostname === 'link.zhihu.com') {
            const target = url.searchParams.get('target');
            if (target && URL.canParse(target)) url = new URL(target);
        }
        if (!['https:', 'http:', 'mailto:'].includes(url.protocol)) return '';
        return url.href.replace(/\(/g, '%28').replace(/\)/g, '%29');
    }

    function link(text, url) {
        if (!url) return text;
        return `[${text || escapeText(url)}](${url})`;
    }

    function parseLink(el) {
        const url = urlOf(el.getAttribute('href'));
        const card = el.matches('.LinkCard, [data-draft-type="link-card"]');
        const title = el.dataset.text || el.querySelector('.LinkCard-title')?.textContent;
        const text = card && title ? escapeText(title.trim()) : render(el);
        if (el.matches('.RichContent-EntityWord') || /^https?:\/\/(zhida|www)\.zhihu\.com\/search\b/.test(url)) {
            return text;
        }
        return link(text, url);
    }

    function imageUrl(img) {
        if (!img) return '';
        for (const attr of ['data-original', 'data-actualsrc', 'data-src', 'src']) {
            const url = urlOf(img.getAttribute(attr));
            if (/^https?:/.test(url)) return url;
        }
        return '';
    }

    function parseImage(img) {
        const src = imageUrl(img);
        const alt = escapeText(img.alt || '');
        return src ? `![${alt}](${src})` : alt;
    }

    function mathSource(el) {
        const script = el.querySelector('script[type^="math/tex"]');
        const annotation = el.querySelector('annotation[encoding="application/x-tex"]');
        const source = el.dataset.tex || annotation?.textContent || script?.textContent || el.alt;
        if (!source?.trim()) return { text: escapeText(el.textContent.trim()) };
        let tex = source.trim().replace(/\\bm\b/g, '\\boldsymbol');
        const bracketed = tex.startsWith('\\[') && tex.endsWith('\\]');
        const block = bracketed || tex.endsWith('\\\\') || script?.type.includes('mode=display')
            || el.matches('.ztext-math--block, [data-display="block"], [data-display="true"], .katex-display');
        if (bracketed || (tex.startsWith('\\(') && tex.endsWith('\\)'))) {
            tex = tex.slice(2, -2).trim();
        }
        if (block) tex = tex.replace(/\\\\$/, '').trim();
        return { text: block ? `$$\n${tex}\n$$` : `$${tex}$`, block };
    }

    function backticks(text, minimum) {
        const runs = text.match(/`+/g) || [];
        const length = runs.reduce((size, run) => Math.max(size, run.length + 1), minimum);
        return '`'.repeat(length);
    }

    function codeBlock(pre) {
        const code = pre.querySelector('code') || pre;
        const lang = code.className.match(/(?:^|\s)(?:language-|lang-)([\w+#.-]+)/)?.[1]
            || pre.dataset.language || pre.closest('[data-code-lang]')?.dataset.codeLang || '';
        const text = code.textContent;
        const fence = backticks(text, 3);
        return fence + lang.replace(/[^\w+#.-]/g, '') + '\n' + text
            + (text.endsWith('\n') ? '' : '\n') + fence;
    }

    function parseList(list) {
        const items = [];
        let index = list.start;
        let indent = '';
        for (const child of list.children) {
            if (child.matches('ul,ol') && items.length) {
                // 知乎有时把子列表放在 li 后面，作为兄弟节点。
                items.push(parseList(child).replace(/^./gm, indent + '$&'));
            } else if (child.matches('li')) {
                if (child.hasAttribute('value')) index = child.value;
                const marker = list.matches('ol') ? `${index++}. ` : '- ';
                indent = ' '.repeat(marker.length);
                const content = render(child);
                items.push(marker + content.replace(/\n(?=.)/g, '\n' + indent));
            }
        }
        return items.join('\n');
    }

    function parseTable(table) {
        const rows = Array.from(table.rows);
        if (!rows.length) return '';
        // Markdown 没有合并单元格，保留左上角内容，其余位置留空。
        const cells = rows.map(() => []);
        rows.forEach((row, y) => {
            let x = 0;
            for (const cell of row.cells) {
                while (cells[y][x] !== undefined) x++;
                const end = Math.min(rows.length, y + (cell.rowSpan || rows.length));
                for (let i = y; i < end && rows[i].parentElement === row.parentElement; i++) {
                    for (let j = x; j < x + cell.colSpan; j++) cells[i][j] = '';
                }
                cells[y][x] = render(cell).replace(/ *\n+/g, '<br>').replace(/\|/g, '\\|');
                x += cell.colSpan;
            }
        });
        const width = Math.max(...cells.map(row => row.length));
        if (!width) return '';
        if (!rows[0].querySelector('th') && !table.tHead) cells.unshift([]);
        cells.splice(1, 0, Array(width).fill('---'));
        const lines = cells.map(row => {
            while (row.length < width) row.push('');
            return '| ' + row.join(' | ') + ' |';
        });
        if (table.caption) lines.unshift(render(table.caption), '');
        return lines.join('\n');
    }

    function render(parent, inline = false) {
        const blocks = [];
        let line = '';

        function flush() {
            const content = inline ? line : line.trim();
            if (content) blocks.push(content);
            line = '';
        }

        function block(text) {
            flush();
            if (text) blocks.push(text);
        }

        for (const el of parent.childNodes) {
            if (el.nodeType === Node.TEXT_NODE) {
                const text = el.textContent.replace(/\s+/g, ' ');
                line += escapeText(text);
                continue;
            }
            if (el.nodeType !== Node.ELEMENT_NODE) continue;
            if (el.matches('noscript,script,style,button,svg,template,[hidden],.ztext-empty-paragraph')) continue;
            if (el.matches('.ztext-math, img.ee_img, img[data-tex], .katex-display, .katex')) {
                const math = mathSource(el);
                if (math.block) block(math.text);
                else line += math.text;
                continue;
            }
            if (el.matches('[data-search-entity]')) {
                line += escapeText(el.textContent);
                continue;
            }

            switch (el.tagName) {
                case 'BR':
                    line = line.replace(/ +$/, '') + '  \n';
                    break;
                case 'IMG':
                    line += parseImage(el);
                    break;
                case 'A':
                    line += parseLink(el);
                    break;
                case 'SUP':
                    if (el.dataset.url) {
                        line += link(escapeText(el.textContent.trim() || el.dataset.text || '参考'), urlOf(el.dataset.url));
                    } else {
                        line += render(el, true);
                    }
                    break;
                case 'B': case 'STRONG': case 'I': case 'EM': case 'S': case 'DEL': case 'STRIKE': {
                    const marker = el.matches('b,strong') ? '**' : el.matches('i,em') ? '*' : '~~';
                    const content = render(el);
                    if (content) line += marker + content + marker;
                    break;
                }
                case 'CODE': {
                    const text = el.textContent;
                    const fence = backticks(text, 1);
                    const pad = /^[` ]|[` ]$/.test(text) ? ' ' : '';
                    if (text) line += fence + pad + text + pad + fence;
                    break;
                }
                case 'PRE':
                    block(codeBlock(el));
                    break;
                case 'H1': case 'H2': case 'H3': case 'H4': case 'H5': case 'H6':
                    block('#'.repeat(Number(el.tagName[1])) + ' ' + render(el));
                    break;
                case 'HR':
                    block('---');
                    break;
                case 'BLOCKQUOTE':
                    block(render(el).split('\n').map(s => s ? '> ' + s : '>').join('\n'));
                    break;
                case 'OL': case 'UL':
                    block(parseList(el));
                    break;
                case 'TABLE':
                    block(parseTable(el));
                    break;
                case 'FIGCAPTION': {
                    const caption = render(el);
                    if (caption) line += '  \n*' + caption + '*';
                    break;
                }
                case 'P': case 'DIV': case 'FIGURE': case 'SECTION':
                    block(render(el));
                    break;
                default:
                    line += render(el, true);
            }
        }
        flush();
        return blocks.join('\n\n');
    }

    function sourceUrl(item) {
        if (isPost) return location.origin + location.pathname;
        const selector = 'meta[itemprop="url"][content*="/answer/"], .ContentItem-time a[href*="/answer/"]';
        const permalink = item.querySelector(selector);
        const path = urlOf(permalink?.content || permalink?.href).match(/^https:\/\/www\.zhihu\.com(\/(?:question\/\d+\/)?answer\/\d+)\b/);
        if (path) return location.origin + path[1];

        const question = location.pathname.match(/^\/question\/(\d+)/)?.[1];
        let id = item.getAttribute('name') || item.dataset.answerId;
        if (!id && item.dataset.zop) {
            // 有些回答 ID 超过 Number 的安全范围。
            try {
                id = JSON.parse(item.dataset.zop)?.itemId;
            } catch {
                throw new Error('无法识别回答链接，请刷新后重试');
            }
            if (typeof id === 'number' && !Number.isSafeInteger(id)) return '';
        }
        if (!/^\d+$/.test(id)) return '';
        return location.origin + (question ? '/question/' + question : '') + '/answer/' + id;
    }

    function coverUrl(item, title, body) {
        const cover = item.querySelector('img.Post-TitleImage, .Post-TitleImage img');
        const picture = item.previousElementSibling?.querySelector('picture img');
        const meta = item.querySelector(':scope > meta[itemprop="image"]')?.content;
        const url = imageUrl(cover) || (picture?.alt === title && imageUrl(picture)) || urlOf(meta);
        if (!url || !/^https?:/.test(url)) return '';
        const key = src => src.match(/(?:v2-)?[a-f\d]{32}/i)?.[0] || src;
        const first = body.querySelector('img');
        return first && key(imageUrl(first)) === key(url) ? '' : url;
    }

    function convertToMarkdown(item) {
        const body = item.querySelector(bodySelector);
        if (!body) throw new Error('正文尚未加载，请稍后再试');
        const collapsed = body.closest('.is-collapsed, .RichContent-inner--collapsed');
        if (collapsed || body.closest('.RichContent')?.querySelector('.ContentItem-expandButton')) {
            throw new Error('请先展开全文');
        }
        const content = render(body);
        if (!content) throw new Error('未找到可复制的正文');

        const heading = isPost ? item.querySelector('.Post-Title') : document.querySelector('.QuestionHeader-title');
        const title = heading?.textContent.trim() || document.title.replace(/\s*-\s*知乎$/, '').trim();
        const parts = [];
        if (title) parts.push('# ' + escapeText(title));
        if (isPost) {
            const cover = coverUrl(item, title, body);
            if (cover) parts.push('!' + link('封面', cover));
        }
        parts.push(content);

        const profile = item.querySelector('.AuthorInfo-head .UserLink-link');
        const author = profile || item.querySelector('.AuthorInfo-name');
        const name = author?.textContent.replace(/\u200b/g, '').trim();
        const url = sourceUrl(item);
        const credits = [];
        if (name) credits.push('作者：' + link(escapeText(name), urlOf(profile?.getAttribute('href'))));
        if (url) credits.push(link('查看原文', url));
        if (credits.length) parts.push('---', credits.join(' · '));
        return parts.join('\n\n');
    }

    const style = document.createElement('style');
    style.textContent = `
        .zhmd-copy {
            display: inline-flex; align-items: center; vertical-align: middle;
            margin-inline-start: 10px; padding: 3px 7px; border-radius: 5px;
            border: 0; color: #1772f6; background: transparent;
            font: 500 13px/20px system-ui, sans-serif; cursor: pointer; white-space: nowrap;
        }
        .zhmd-copy:hover, .zhmd-copy:focus-visible { background: rgba(23,114,246,.09); }
        .zhmd-copy[data-post] {
            position: fixed; right: 24px; bottom: 84px; z-index: 98;
            padding: 7px 13px; color: white; background: #1772f6;
            border-radius: 8px; box-shadow: 0 2px 8px rgba(0,0,0,.12);
        }
        .zhmd-copy[data-post]:hover:not([data-state]) { background: #065ed2; }
        .zhmd-copy[data-state=ok] { color: #008353; background: #e3f7ee; }
        .zhmd-copy[data-state=error] { color: #b13c22; background: #fff0ea; }
        html[data-theme=dark] .zhmd-copy:not([data-post]):not([data-state]) { color: #78b7ff; }
        .zhmd-dialog {
            max-width: min(620px, 86vw); padding: 18px; border: none; border-radius: 12px;
            margin: auto; color-scheme: light dark; color: CanvasText; background: Canvas;
        }
        .zhmd-dialog::backdrop { background: rgba(0,0,0,.38); }
        .zhmd-dialog textarea {
            width: min(580px, 78vw); height: 50vh; display: block; padding: 10px;
            border: 1px solid #999; border-radius: 6px; margin-top: 12px;
            font: 14px/1.5 monospace; box-sizing: border-box; color: inherit; background: inherit;
        }
        .zhmd-dialog button { float: right; color: #1772f6; cursor: pointer; margin-left: 14px; }
    `;
    document.head.append(style);

    function manualCopy(markdown) {
        const dialog = document.createElement('dialog');
        dialog.className = 'zhmd-dialog';
        dialog.setAttribute('aria-label', '手动复制 Markdown');
        const close = document.createElement('button');
        close.type = 'button';
        close.textContent = '关闭';
        close.onclick = () => dialog.close();
        const area = document.createElement('textarea');
        area.readOnly = true;
        area.value = markdown;
        area.setAttribute('aria-label', 'Markdown');
        dialog.append(close, '自动复制失败，请手动复制下方内容', area);
        dialog.onclose = () => dialog.remove();
        document.body.append(dialog);
        dialog.showModal();
        area.focus();
        area.select();
    }

    function addButton(item) {
        if (item.querySelector('.zhmd-copy')) return;
        const body = item.querySelector(bodySelector);
        if (!body) return;
        const button = document.createElement('button');
        button.className = 'zhmd-copy';
        button.type = 'button';
        button.setAttribute('aria-live', 'polite');
        const label = '复制 Markdown';
        button.textContent = label;
        let timer;
        function feedback(message, state) {
            clearTimeout(timer);
            button.textContent = message;
            button.dataset.state = state;
            timer = setTimeout(() => {
                button.textContent = label;
                delete button.dataset.state;
            }, 2400);
        }

        button.onclick = async event => {
            event.stopPropagation();
            let markdown;
            try {
                markdown = convertToMarkdown(item);
            } catch (error) {
                feedback(error.message, 'error');
                return;
            }
            try {
                if (typeof GM_setClipboard === 'function') {
                    await GM_setClipboard(markdown, 'text');
                } else {
                    await navigator.clipboard.writeText(markdown);
                }
                feedback('已复制', 'ok');
            } catch {
                manualCopy(markdown);
            }
        };

        const header = item.querySelector('.AuthorInfo-head');
        if (isPost) {
            button.dataset.post = '';
            item.append(button);
        } else if (header) {
            header.append(button);
        } else {
            body.closest('.RichContent-inner').before(button);
        }
    }

    document.querySelectorAll(itemSelector).forEach(addButton);
    const observer = new MutationObserver(records => {
        const items = new Set();
        for (const record of records) {
            for (const node of record.addedNodes) {
                if (node.nodeType !== Node.ELEMENT_NODE || node.matches('.zhmd-copy')) continue;
                const item = node.closest(itemSelector);
                if (!item) {
                    node.querySelectorAll(itemSelector).forEach(el => items.add(el));
                } else if (!node.parentElement?.closest(bodySelector)) {
                    items.add(item);
                }
            }
        }
        items.forEach(addButton);
    });
    observer.observe(document.body, { childList: true, subtree: true });
})();
