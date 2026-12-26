// ==UserScript==
// @name         知乎专栏转Markdown
// @name:en      Zhihu to Markdown
// @namespace    https://github.com/RustyPiano/zhihu-to-markdown
// @version      1.2.0
// @description  复制专栏、回答或选区为 Markdown，保留公式、代码和来源，支持打包图片离线保存。
// @description:en  Copy articles, answers or selections as Markdown. Save an offline ZIP with images, math and source links.
// @author       RustyPiano
// @license      MIT
// @homepage     https://github.com/RustyPiano/zhihu-to-markdown
// @supportURL   https://github.com/RustyPiano/zhihu-to-markdown/issues
// @match        https://zhuanlan.zhihu.com/p/*
// @match        https://www.zhihu.com/question/*
// @match        https://www.zhihu.com/answer/*
// @icon         https://static.zhihu.com/heifetz/favicon.ico
// @require      https://cdn.jsdelivr.net/npm/client-zip@2.6.0/worker.js#sha256=29589e4484698ddb53b14c9e5f07e60982ad6102c0e1bbd367b7f5a3db19a40d
// @grant        GM_setClipboard
// @grant        GM_xmlhttpRequest
// @connect      zhimg.com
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

    function parseLink(el, state) {
        const url = urlOf(el.getAttribute('href'));
        const cardTitle = el.querySelector('.LinkCard-title, .CPSCommonCard-title');
        const title = cardTitle?.textContent.trim() || el.dataset.text?.trim() || el.title;
        const card = cardTitle || el.matches('.LinkCard, [data-draft-type="link-card"]');
        const text = card ? escapeText(title || el.textContent.trim() || '查看链接') : render(el, state);
        if (el.matches('.RichContent-EntityWord') || /^https?:\/\/(zhida|www)\.zhihu\.com\/search\b/.test(url)) {
            return text;
        }
        if (state.fullCopy && card) {
            const tag = el.querySelector('.tag')?.textContent.trim() || '链接';
            const label = el.dataset.text?.trim();
            return { quote: `> **[${escapeText(tag)}]** ${link(label ? escapeText(label) : text, url)}` };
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

    function imageMarkdown(state, src, alt, displayed = '') {
        if (!src) {
            state.missingImages++;
            return alt || '〔图片未加载〕';
        }
        if (state.images) {
            // 只替换本次生成的图片地址，不改正文链接或代码里的同名 URL。
            if (!state.images.has(src)) state.images.set(src, { token: crypto.randomUUID(), displayed });
            src = state.images.get(src).token;
        }
        return `![${alt}](${src})`;
    }

    const mathSelector = '.ztext-math, img.ee_img, img[data-tex], .katex-display, .katex';

    function mathSource(el, state) {
        const script = el.querySelector('script[type^="math/tex"]');
        const annotation = el.querySelector('annotation[encoding="application/x-tex"]');
        const img = el.matches('img') ? el : el.querySelector('img');
        const source = el.dataset.tex || annotation?.textContent || script?.textContent
            || img?.dataset.tex || img?.alt || el.querySelector('.math-holder')?.textContent;
        if (!source?.trim()) {
            state.missingMath++;
            if (imageUrl(img)) return { text: imageMarkdown(state, imageUrl(img), '公式') };
            return { text: escapeText(el.textContent.trim()) || '〔公式未加载〕' };
        }
        let tex = source.trim().replace(/\\bm\b/g, '\\boldsymbol');
        const bracketed = tex.startsWith('\\[') && tex.endsWith('\\]');
        const standalone = el.parentElement?.matches('p') && Array.from(el.parentElement.childNodes)
            .every(node => node === el || node.nodeName === 'BR' || (node.nodeType === Node.TEXT_NODE && !node.textContent.trim()));
        const display = bracketed || standalone || tex.endsWith('\\\\') || script?.type.includes('mode=display')
            || el.matches('.ztext-math--block, [data-display="block"], [data-display="true"], .katex-display');
        if (bracketed || (tex.startsWith('\\(') && tex.endsWith('\\)'))) tex = tex.slice(2, -2).trim();
        if (display) tex = tex.replace(/\\\\$/, '').trim();
        if (el.closest('td,th')) tex = tex.replace(/\s*\n\s*/g, ' ');
        const block = display && !el.closest('td,th');
        return { text: block ? `$$\n${tex}\n$$` : `$${tex}$`, block };
    }

    function reference(el, state) {
        const url = urlOf(el.dataset.url);
        const title = escapeText((el.dataset.text || el.dataset.title || '').trim());
        const note = link(title, url);
        if (!note) return '';
        if (!state.notes.has(note)) state.notes.set(note, state.notes.size + 1);
        return '[^' + state.notes.get(note) + ']';
    }

    function video(el, state) {
        const anchor = el.matches('a') ? el : el.querySelector('a[href]');
        const target = anchor?.href || el.dataset.url || el.currentSrc || el.getAttribute('src') || el.querySelector('source')?.src;
        return link(escapeText(el.dataset.name || el.title || '查看视频'), urlOf(target) || state.url);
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
        const clone = code.cloneNode(true);
        clone.querySelectorAll('br').forEach(br => br.replaceWith('\n'));
        const text = clone.textContent;
        const fence = backticks(text, 3);
        return fence + lang.replace(/[^\w+#.-]/g, '') + '\n' + text
            + (text.endsWith('\n') ? '' : '\n') + fence;
    }

    function parseList(list, state) {
        const items = [];
        let index = list.start;
        let indent = '';
        for (const child of list.children) {
            if (child.matches('ul,ol') && items.length) {
                // 知乎有时把子列表放在 li 后面，作为兄弟节点。
                items.push(parseList(child, state).replace(/^./gm, indent + '$&'));
            } else if (child.matches('li')) {
                if (child.hasAttribute('value')) index = child.value;
                const marker = list.matches('ol') ? `${index++}. ` : '- ';
                indent = ' '.repeat(marker.length);
                const content = render(child, state);
                items.push(marker + content.replace(/\n(?=.)/g, '\n' + indent));
            }
        }
        return items.join('\n');
    }

    function parseTable(table, state) {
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
                cells[y][x] = render(cell, state).replace(/ *\n+/g, '<br>').replace(/\|/g, '\\|');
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
        if (table.caption) lines.unshift(render(table.caption, state), '');
        return lines.join('\n');
    }

    function render(parent, state, inline = false) {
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
                const text = el.textContent.replace(/\u200b/g, '').replace(/\s+/g, ' ');
                line += escapeText(line.endsWith(' ') ? text.trimStart() : text);
                continue;
            }
            if (el.nodeType !== Node.ELEMENT_NODE) continue;
            if (el.matches('noscript,script,style,button,svg,template,[hidden],.ztext-empty-paragraph')) continue;
            if (el.matches(mathSelector)) {
                const math = mathSource(el, state);
                if (math.block) block(math.text);
                else line += math.text;
                continue;
            }
            if (el.matches('video, .VideoCard, .ZVideoItem, [data-draft-type="video"], iframe[src]')) {
                block(video(el, state));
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
                case 'IMG': {
                    const src = imageUrl(el);
                    if (el.matches('.ztext-gif') && src && src === urlOf(el.dataset.thumbnail)) state.posters++;
                    const displayed = state.images && urlOf(el.currentSrc || el.getAttribute('src'));
                    line += imageMarkdown(state, src, escapeText(el.alt || ''), displayed);
                    break;
                }
                case 'A': {
                    const parsed = parseLink(el, state);
                    if (parsed.quote) block(parsed.quote);
                    else line += parsed;
                    break;
                }
                case 'SUB': case 'SUP': {
                    if (el.matches('sup[data-url], sup[data-text], sup[data-draft-type="reference"]')) {
                        const mark = reference(el, state);
                        if (mark) {
                            line += mark;
                            break;
                        }
                    }
                    const tag = el.localName;
                    line += `<${tag}>${render(el, state, true)}</${tag}>`;
                    break;
                }
                case 'B': case 'STRONG': case 'I': case 'EM': case 'S': case 'DEL': case 'STRIKE': {
                    const marker = el.matches('b,strong') ? '**' : el.matches('i,em') ? '*' : '~~';
                    const raw = render(el, state, true);
                    const content = raw.trim();
                    if (raw.startsWith(' ') && line && !line.endsWith(' ')) line += ' ';
                    if (content) line += marker + content + marker;
                    if (raw.endsWith(' ')) line += ' ';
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
                case 'H1': case 'H2': case 'H3': case 'H4': case 'H5': case 'H6': {
                    const title = el.childNodes.length === 1 && el.firstElementChild?.matches('b,strong')
                        ? el.firstElementChild : el;
                    block('#'.repeat(Number(el.tagName[1])) + ' ' + render(title, state));
                    break;
                }
                case 'HR':
                    block('---');
                    break;
                case 'BLOCKQUOTE':
                    block(render(el, state).split('\n').map(s => s ? '> ' + s : '>').join('\n'));
                    break;
                case 'OL': case 'UL':
                    block(parseList(el, state));
                    break;
                case 'TABLE':
                    block(parseTable(el, state));
                    break;
                case 'FIGCAPTION': {
                    const caption = render(el, state);
                    if (caption) line += '  \n*' + caption + '*';
                    break;
                }
                case 'DIV':
                    if (el.matches('.RichText-ConditionalImagePortal')) {
                        line += render(el, state);
                        break;
                    }
                    block(render(el, state));
                    break;
                case 'P': case 'FIGURE': case 'SECTION':
                    block(render(el, state));
                    break;
                default:
                    line += render(el, state, true);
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

    function selectionIn(body) {
        const selected = window.getSelection();
        if (!body || !selected?.rangeCount || selected.isCollapsed) return null;
        const range = selected.getRangeAt(0);
        if (!body.contains(range.commonAncestorContainer)) return null;
        return range.cloneRange();
    }

    function selectedContent(range, body) {
        // 公式是一个整体。仅选中渲染后的某个字符时仍须保留完整的 TeX。
        for (const side of ['start', 'end']) {
            const node = range[side + 'Container'];
            const el = node.nodeType === Node.TEXT_NODE ? node.parentElement : node;
            const formula = el.closest(mathSelector);
            if (!formula) continue;
            if (side === 'start') range.setStartBefore(formula);
            else range.setEndAfter(formula);
        }
        const common = range.commonAncestorContainer;
        let parent = common.nodeType === Node.TEXT_NODE ? common.parentElement : common;
        let fragment = range.cloneContents();
        while (parent && parent !== body) {
            const wrapper = parent.cloneNode(false);
            wrapper.append(fragment);
            fragment = wrapper;
            parent = parent.parentElement;
        }
        const container = document.createDocumentFragment();
        container.append(fragment);
        return container;
    }

    function convertToMarkdown(item, mode, range) {
        const body = item.querySelector(bodySelector);
        if (!body) throw new Error('正文尚未加载，请稍后再试');
        const excerpt = mode === 'selection';
        if (excerpt && (!range || range.collapsed || !body.contains(range.commonAncestorContainer))) {
            throw new Error('请在同一篇正文内选择内容');
        }
        const collapsed = body.closest('.is-collapsed, .RichContent-inner--collapsed');
        if (!excerpt && (collapsed || body.closest('.RichContent')?.querySelector('.ContentItem-expandButton'))) {
            throw new Error('请先展开全文');
        }
        const heading = isPost ? item.querySelector('.Post-Title') : document.querySelector('.QuestionHeader-title');
        const title = heading?.textContent.trim() || document.title.replace(/\s*-\s*知乎$/, '').trim();
        const profile = item.querySelector('.AuthorInfo-head .UserLink-link');
        const author = profile || item.querySelector('.AuthorInfo-name');
        const name = author?.textContent.replace(/\u200b/g, '').trim();
        const state = {
            fullCopy: mode === 'copy',
            url: sourceUrl(item),
            notes: new Map(),
            images: mode === 'zip' ? new Map() : null,
            missingImages: 0, missingMath: 0, posters: 0, online: 0,
        };
        const parts = [];
        if (!excerpt && mode !== 'body') {
            if (title) parts.push('# ' + escapeText(title));
            if (isPost) {
                const cover = coverUrl(item, title, body);
                if (cover) parts.push(imageMarkdown(state, cover, '封面'));
            }
        }
        const content = render(excerpt ? selectedContent(range, body) : body, state);
        if (!content) throw new Error('未找到可复制的正文');
        parts.push(content);
        for (const [note, index] of state.notes) parts.push(`[^${index}]: ${note}`);

        const credits = [];
        const multiline = state.fullCopy || excerpt;
        if (multiline && state.url) credits.push('原文链接：' + link(state.url, state.url));
        if (name) credits.push('作者：' + link(escapeText(name), urlOf(profile?.getAttribute('href'))));
        if (!multiline && state.url) credits.push(link('查看原文', state.url));
        if (state.fullCopy) {
            const time = item.querySelector('.ContentItem-time.full')
                || item.querySelector('.ContentItem-time[role="button"]')
                || item.querySelector('.ContentItem-time');
            const stamp = time?.textContent.replace(/\s+/g, ' ').trim();
            if (stamp) credits.push('时间：' + stamp);
        }
        if (mode !== 'body' && credits.length) parts.push('---', credits.join(multiline ? '  \n' : ' · '));
        const base = !isPost && name ? title + ' - ' + name : title;
        const filename = Array.from(base.replace(/[\\/:*?"<>|\x00-\x1f]/g, ' ').replace(/\s+/g, ' '))
            .slice(0, 60).join('').trim().replace(/[. ]+$/, '') || '知乎';
        const reserved = /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(filename);
        return { markdown: parts.join('\n\n'), filename: reserved ? '_' + filename : filename, state };
    }

    function warnings(state) {
        const messages = [];
        if (state.missingImages) messages.push(`${state.missingImages} 张图片未加载`);
        if (state.missingMath) messages.push(`${state.missingMath} 处公式缺少源码`);
        if (state.posters) messages.push(`${state.posters} 张动图仅有封面`);
        if (state.online) messages.push(`${state.online} 张图片保留在线链接`);
        return messages.join('，');
    }

    function download(blob, name) {
        const anchor = document.createElement('a');
        anchor.download = name;
        anchor.href = URL.createObjectURL(blob);
        anchor.click();
        setTimeout(() => URL.revokeObjectURL(anchor.href), 30000);
    }

    function requestImage(src) {
        const url = new URL(src);
        if (!/(^|\.)zhimg\.com$/i.test(url.hostname) || url.port || url.username || url.password) {
            throw new Error('非知乎图片');
        }
        url.protocol = 'https:';
        if (typeof GM_xmlhttpRequest !== 'function') {
            return fetch(url, { credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(15000) })
                .then(response => {
                    if (!response.ok) throw new Error('图片不可用');
                    return response.blob();
                });
        }
        return new Promise((resolve, reject) => {
            GM_xmlhttpRequest({
                method: 'GET', url: url.href, anonymous: true, redirect: 'error',
                headers: { Referer: location.origin + '/' },
                responseType: 'blob', timeout: 15000,
                onload: response => {
                    if (response.status === 200) resolve(response.response);
                    else reject(new Error('图片不可用'));
                },
                onerror: reject, ontimeout: reject, onabort: reject,
            });
        });
    }

    async function saveZip(result, progress) {
        const { state, filename } = result;
        if (typeof downloadZip !== 'function') throw new Error('打包组件未加载，请更新脚本');
        const files = [];
        let markdown = result.markdown;
        let completed = 0;
        const images = [...state.images];
        const pending = images.entries();

        async function worker() {
            for (const [index, [src, { token, displayed }]] of pending) {
                let path = src;
                for (const url of new Set([src, displayed])) {
                    if (!url) continue;
                    let blob;
                    try {
                        blob = await requestImage(url);
                    } catch {
                        continue;
                    }
                    const type = blob?.type?.split(';')[0].match(/^image\/(jpeg|png|gif|webp|avif|bmp)$/i)?.[1];
                    if (!type || !blob.size) continue;
                    const ext = type === 'jpeg' ? 'jpg' : type;
                    path = 'images/' + String(index + 1).padStart(3, '0') + '.' + ext;
                    files.push({ name: path, input: blob });
                    break;
                }
                if (path === src) state.online++;
                markdown = markdown.replaceAll(token, () => path);
                progress(`正在保存图片 ${++completed}/${images.length}`);
            }
        }
        await Promise.all(Array.from({ length: Math.min(3, images.length) }, worker));
        files.unshift({ name: filename + '.md', input: markdown });
        const zip = await downloadZip(files).blob();
        download(zip, filename + '.zip');
    }

    const style = document.createElement('style');
    style.textContent = `
        .zhmd {
            display: inline-flex; align-items: center; vertical-align: middle;
            margin-inline-start: 10px; color: var(--MapInfoSub, #8491a5); width: 130px;
            flex: 0 1 130px; min-width: 60px; container-type: inline-size;
            font: 14px/1.5 system-ui, sans-serif;
        }
        .ContentItem-actions:has(> .zhmd) > .ContentItem-action { margin-inline-start: 14px; }
        .zhmd button, .zhmd-menu button {
            cursor: pointer; color: inherit; font: inherit; background: none;
            border: 0; padding: 0; white-space: nowrap; text-align: left;
        }
        .zhmd button { height: 32px; }
        .zhmd-copy { display: inline-flex; align-items: center; gap: 6px; }
        .zhmd-copy svg { flex: none; }
        .zhmd-more[aria-expanded=true]::after { transform: translateY(1px) rotate(225deg); }
        .zhmd .zhmd-more { width: 22px; text-align: center; }
        .zhmd-more::after {
            content: ''; display: inline-block; height: 5px; width: 5px;
            border-right: 1.5px solid; border-bottom: 1.5px solid;
            transform: translateY(-3px) rotate(45deg);
        }
        .zhmd-copy:disabled { cursor: progress; }
        .zhmd-copy[aria-busy=true] svg { display: none; }
        .zhmd-copy[aria-busy=true]::before {
            content: ''; width: 16px; height: 16px; box-sizing: border-box;
            border: 2px solid currentColor; border-right-color: transparent;
            border-radius: 50%; animation: zhmd-spin .8s linear infinite;
        }
        @keyframes zhmd-spin { to { transform: rotate(360deg); } }
        @container (width < 120px) {
            .zhmd-copy span { font-size: 0; }
            .zhmd-copy span::before { content: 'MD'; font: 14px system-ui; }
        }
        @container (width < 70px) {
            .zhmd-copy span { display: none; }
        }
        .zhmd-menu, .zhmd-dialog, .zhmd-status {
            margin: 0; border: 1px solid #8883; border-radius: 9px;
            padding: 5px; color: #252934; background: white;
            box-shadow: 0 4px 22px #172d4c21; font: 14px/1.5 system-ui, sans-serif;
        }
        .zhmd-menu { position: fixed; inset: auto; }
        .zhmd-menu button {
            display: block; padding: 8px 12px; border-radius: 5px; width: 100%;
        }
        .zhmd-menu button:hover, .zhmd-menu button:focus-visible { background: #8590a61c; }
        .zhmd-menu button:disabled { opacity: .5; cursor: default; }
        .zhmd-status {
            position: fixed; inset: auto auto 72px 50%; transform: translateX(-50%);
            padding: 9px 15px; max-width: 86vw; width: max-content; z-index: 9999;
            display: flex; align-items: center; gap: 8px; pointer-events: none;
            opacity: 0; visibility: hidden; transition: opacity .15s, visibility 0s .15s;
        }
        .zhmd-status.visible { opacity: 1; visibility: visible; transition-delay: 0s; }
        .zhmd-status svg { flex: none; }
        .zhmd-status[data-kind=success] svg { color: #16a36b; }
        .zhmd-status[data-kind=warning] svg { color: #d68b14; }
        .zhmd-status[data-kind=error] svg { color: #e45353; }
        .zhmd-status[data-kind=progress] svg { animation: zhmd-spin .8s linear infinite; }
        @media (prefers-reduced-motion: reduce) {
            .zhmd-status { transition: none; }
            .zhmd-status[data-kind=progress] svg, .zhmd-copy[aria-busy=true]::before { animation: none; }
        }
        .zhmd-dialog { margin: auto; max-width: min(620px, 86vw); padding: 18px; }
        .zhmd-dialog::backdrop { background: rgba(0,0,0,.38); }
        .zhmd-dialog textarea {
            width: min(580px, 78vw); height: 50vh; display: block; padding: 10px;
            border: 1px solid #999; border-radius: 6px; margin-top: 12px;
            font: 14px/1.5 monospace; box-sizing: border-box; color: inherit; background: inherit;
        }
        .zhmd-dialog button { float: right; color: #1772f6; cursor: pointer; margin-left: 14px; }
        html[data-theme=dark] .zhmd { color: var(--MapInfoSub, #929aab); }
        html[data-theme=dark] :is(.zhmd-menu,.zhmd-dialog,.zhmd-status) { background: #252932; color: #eee; }
    `;
    document.head.append(style);

    function manualCopy(markdown, warning) {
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
        dialog.append(close, '自动复制失败，请手动复制下方内容', warning ? '。' + warning : '', area);
        dialog.onclose = () => dialog.remove();
        document.body.append(dialog);
        dialog.showModal();
        area.focus();
        area.select();
    }

    const status = document.createElement('div');
    status.className = 'zhmd-status';
    status.setAttribute('role', 'status');
    status.innerHTML = '<svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path/></svg><span></span>';
    document.body.append(status);
    const icons = {
        success: 'M4 12l5 5L20 6',
        warning: 'M12 3L2 21h20Z M12 9v5 M12 17v.1',
        error: 'M5 5l14 14 M19 5L5 19',
        progress: 'M12 3a9 9 0 1 1-9 9',
    };
    let statusTimer;
    function notify(message, kind = 'success') {
        clearTimeout(statusTimer);
        status.dataset.kind = kind;
        status.querySelector('path').setAttribute('d', icons[kind]);
        status.querySelector('span').textContent = message;
        status.classList.add('visible');
        const duration = { success: 1800, warning: 6500, error: 4000 }[kind];
        if (duration) statusTimer = setTimeout(() => status.classList.remove('visible'), duration);
    }

    async function perform(item, mode, range) {
        const button = item.querySelector('.zhmd-copy');
        if (!button || button.disabled) return;
        const more = item.querySelector('.zhmd-more');
        more.disabled = true;
        button.disabled = true;
        let outcome;
        status.classList.remove('visible');
        try {
            const result = convertToMarkdown(item, mode, range);
            if (mode === 'zip') {
                button.setAttribute('aria-busy', 'true');
                notify('正在打包 Markdown 和图片', 'progress');
                await saveZip(result, message => notify(message, 'progress'));
                outcome = 'Markdown 和图片已打包';
            } else if (mode === 'file') {
                download(new Blob([result.markdown], { type: 'text/markdown;charset=utf-8' }), result.filename + '.md');
                outcome = 'Markdown 已导出';
            } else {
                try {
                    if (typeof GM_setClipboard === 'function') await GM_setClipboard(result.markdown, 'text');
                    else await navigator.clipboard.writeText(result.markdown);
                } catch {
                    manualCopy(result.markdown, warnings(result.state));
                    return;
                }
                outcome = mode === 'selection' ? '选区已复制为Markdown' : '全文已复制为Markdown';
            }
            const warning = warnings(result.state);
            if (warning) notify(outcome + '，' + warning, 'warning');
            else notify(outcome);
        } catch (error) {
            notify(error.message, 'error');
        } finally {
            button.disabled = false;
            more.disabled = false;
            button.removeAttribute('aria-busy');
        }
    }

    const menu = document.createElement('div');
    menu.className = 'zhmd-menu';
    menu.popover = 'auto';
    document.body.append(menu);

    let activeTrigger;
    let hideTimer;
    function keepMenu() {
        clearTimeout(hideTimer);
    }
    function scheduleHide() {
        keepMenu();
        hideTimer = setTimeout(() => menu.hidePopover(), 250);
    }
    menu.onmouseenter = keepMenu;
    menu.onmouseleave = scheduleHide;
    menu.onbeforetoggle = event => {
        if (event.newState === 'closed') {
            keepMenu();
            activeTrigger?.setAttribute('aria-expanded', 'false');
            activeTrigger = null;
        }
    };

    function openMenu(item, trigger, range, keyboard = false) {
        keepMenu();
        if (activeTrigger) menu.hidePopover();
        menu.replaceChildren();
        const actions = [
            ['copy', '复制全文'], ['selection', '复制选区'],
            ['file', '下载全文'], ['zip', '下载全文和图片'],
        ];
        for (const [mode, label] of actions) {
            const option = document.createElement('button');
            option.type = 'button';
            option.textContent = label;
            option.disabled = mode === 'selection' && !range;
            option.onclick = () => {
                menu.hidePopover();
                perform(item, mode, range);
            };
            menu.append(option);
        }
        menu.showPopover();
        activeTrigger = trigger;
        trigger.setAttribute('aria-expanded', 'true');
        const rect = trigger.parentElement.getBoundingClientRect();
        const height = menu.offsetHeight;
        const above = rect.top >= height + 8 || rect.top > innerHeight - rect.bottom;
        const nearest = menu.firstElementChild;
        if (above) menu.replaceChildren(...Array.from(menu.children).reverse());
        const top = above ? rect.top - height - 4 : rect.bottom + 4;
        menu.style.top = Math.max(4, Math.min(top, innerHeight - height - 4)) + 'px';
        menu.style.left = Math.max(4, Math.min(rect.right - menu.offsetWidth, innerWidth - menu.offsetWidth - 4)) + 'px';
        if (keyboard) nearest.focus({ preventScroll: true });
    }

    function addButton(item) {
        const bar = item.querySelector('.ContentItem-actions');
        const existing = item.querySelector('.zhmd');
        if (existing) {
            if (bar && !bar.contains(existing)) bar.append(existing);
            return;
        }
        const body = item.querySelector(bodySelector);
        if (!body) return;
        const controls = document.createElement('span');
        controls.className = 'zhmd';
        const button = document.createElement('button');
        button.className = 'zhmd-copy';
        button.type = 'button';
        button.setAttribute('aria-label', '复制 Markdown');
        button.innerHTML = `<svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><path d="M7.024 3.75c0-.966.784-1.75 1.75-1.75h10.477c.966 0 1.75.783 1.75 1.75v11.498a1.75 1.75 0 0 1-1.75 1.75H8.774a1.75 1.75 0 0 1-1.75-1.75V3.75Zm1.75-.25a.25.25 0 0 0-.25.25v11.498c0 .139.112.25.25.25h10.477a.25.25 0 0 0 .25-.25V3.75a.25.25 0 0 0-.25-.25H8.774Z"/><path d="M5.5 7.5H3.75a.25.25 0 0 0-.25.25v11.498c0 .139.112.25.25.25h10.008a.25.25 0 0 0 .25-.25V17.5h1.5v1.998a1.75 1.75 0 0 1-1.75 1.75H3.75A1.75 1.75 0 0 1 2 19.498V7.75C2 6.784 2.784 6 3.75 6H5.5v1.5Z"/></svg><span>Markdown</span>`;
        button.onclick = () => {
            menu.hidePopover();
            perform(item, 'copy');
        };
        const more = document.createElement('button');
        more.type = 'button';
        more.className = 'zhmd-more';
        more.setAttribute('aria-label', '更多 Markdown 操作');
        more.setAttribute('aria-expanded', 'false');
        let range;
        let closing;
        controls.onpointerenter = event => {
            if (event.pointerType !== 'mouse' || more.disabled) return;
            keepMenu();
            if (activeTrigger !== more) openMenu(item, more, selectionIn(item.querySelector(bodySelector)));
        };
        controls.onpointerleave = () => {
            if (activeTrigger === more) scheduleHide();
        };
        more.onpointerdown = () => {
            closing = more.getAttribute('aria-expanded') === 'true';
            range = selectionIn(item.querySelector(bodySelector));
        };
        more.onclick = event => {
            if (closing || more.getAttribute('aria-expanded') === 'true') menu.hidePopover();
            else openMenu(item, more, range || selectionIn(item.querySelector(bodySelector)), !event.detail);
            closing = false;
            range = null;
        };
        controls.onclick = event => event.stopPropagation();
        controls.onmousedown = event => event.preventDefault();
        controls.append(button, more);
        const header = item.querySelector('.AuthorInfo-head, .Post-Header');
        if (bar || header) (bar || header).append(controls);
        else body.before(controls);
    }

    document.addEventListener('keydown', event => {
        if (event.code !== 'KeyM' || !event.altKey || !event.shiftKey || event.ctrlKey || event.metaKey
            || event.repeat || event.defaultPrevented || event.target.closest('input,textarea,[contenteditable=true]')) return;
        const node = window.getSelection()?.anchorNode;
        const body = (node?.nodeType === Node.TEXT_NODE ? node.parentElement : node)?.closest?.(bodySelector);
        const item = body?.closest(itemSelector);
        if (!item) return;
        const range = selectionIn(body);
        if (range) {
            event.preventDefault();
            perform(item, 'selection', range);
        }
    });

    document.querySelectorAll(itemSelector).forEach(addButton);
    const observer = new MutationObserver(records => {
        const items = new Set();
        for (const record of records) {
            for (const node of record.addedNodes) {
                if (node.nodeType !== Node.ELEMENT_NODE || node.matches('.zhmd,.zhmd-status')) continue;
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
