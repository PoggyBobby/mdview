/* MDView page runtime. Shared by the macOS and Linux apps.
   Host -> page: MDV.boot / fileChanged / saved / getText / isDirty / save / setMode / toggleEdit / format /
                 find / findNext / findPrev / toggleTOC / scrollToHeading / exportData / setExporting / start
   Page -> host: window.webkit.messageHandlers.mdv.postMessage({type, ...}) with types
     scroll, toc, wikilink, copy, title, open, openPanel, rendered,
     save {text}, dirty {dirty}, pref {key, value}, action {name} */
(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const content = $('content'), toc = $('toc'), editor = $('editor'), bar = $('bar'), findbar = $('findbar'), findInput = $('find-input'), findCount = $('find-count');
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const post = (type, body) => { try { window.webkit.messageHandlers.mdv.postMessage(Object.assign({ type }, body || {})); } catch (e) { } };
  const isMac = /Mac|iPhone|iPad/.test(navigator.platform);
  const barH = () => bar.offsetHeight || 0;
  const isDark = () => window.matchMedia('(prefers-color-scheme: dark)').matches;
  const HIGHLIGHT_LIMIT = 40000;   // characters per code block; larger blocks are shown plain for speed

  // ---------- front matter ----------
  function splitFrontMatter(md) {
    const m = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(md);
    return m ? { fm: m[1], body: md.slice(m[0].length) } : { fm: null, body: md };
  }
  const unquote = s => String(s).trim().replace(/^(['"])(.*)\1$/, '$2');
  function parseFrontMatter(yaml) {           // small YAML subset: key: scalar | key: [a, b] | key:\n  - a
    const out = {}; let key = null;
    for (const line of yaml.split(/\r?\n/)) {
      const kv = /^([A-Za-z0-9_.-]+)\s*:\s*(.*)$/.exec(line);
      if (kv) { key = kv[1]; const v = kv[2].trim(); out[key] = v === '' ? [] : v; continue; }
      const li = /^\s+-\s*(.*)$/.exec(line);
      if (li && key !== null) { if (!Array.isArray(out[key])) out[key] = out[key] ? [out[key]] : []; out[key].push(li[1].trim()); }
    }
    return out;
  }
  function listValue(v) {
    if (v === undefined || v === null) return [];
    if (Array.isArray(v)) return v.map(unquote).filter(Boolean);
    v = String(v).trim();
    if (/^\[.*\]$/.test(v)) return v.slice(1, -1).split(',').map(unquote).filter(Boolean);
    return v ? v.split(/[,\s]+/).map(unquote).filter(Boolean) : [];
  }

  // ---------- marked configuration ----------
  const slugCounts = Object.create(null);
  function slug(html) {
    let s = html.replace(/<[^>]+>/g, '').replace(/&[a-z#0-9]+;/gi, ' ').toLowerCase()
      .replace(/[^\p{L}\p{N}\s_-]/gu, '').trim().replace(/[\s_]+/g, '-');
    if (!s) s = 'section';
    const n = slugCounts[s] || 0; slugCounts[s] = n + 1;
    return n ? `${s}-${n}` : s;
  }
  const safeId = s => String(s).replace(/[^\w-]/g, '_');
  const renderer = {
    heading({ tokens, depth }) {
      const html = this.parser.parseInline(tokens);
      const id = slug(html);
      return `<h${depth} id="${id}"><a class="anchor" href="#${id}" aria-hidden="true">#</a>${html}</h${depth}>\n`;
    },
    code({ text, lang }) {
      const l = (lang || '').trim().split(/\s+/)[0].toLowerCase();
      if (l === 'mermaid') return `<div class="mermaid" data-src="${esc(text)}"></div>\n`;
      let body, cls = 'hljs';
      if (l && text.length <= HIGHLIGHT_LIMIT && hljs.getLanguage(l)) {
        body = hljs.highlight(text, { language: l, ignoreIllegals: true }).value; cls += ' language-' + esc(l);
      } else body = esc(text);
      return `<div class="codeblock">${l ? `<span class="lang">${esc(l)}</span>` : ''}<button class="copy" type="button">Copy</button><pre><code class="${cls}">${body}</code></pre></div>\n`;
    },
    blockquote({ tokens }) {
      let html = this.parser.parse(tokens);
      const m = /^<p>\[!([A-Za-z]+)\]([+-]?)[ \t]*([^\n<]*)(?:\n|<br>)?/.exec(html);
      if (m) {
        const type = m[1].toLowerCase();
        const title = m[3].trim() || type.charAt(0).toUpperCase() + type.slice(1);
        html = html.slice(m[0].length);
        html = html.startsWith('</p>') ? html.slice(4) : '<p>' + html;
        return `<div class="callout callout-${esc(type)}"><div class="callout-title">${esc(title)}</div><div class="callout-body">${html}</div></div>\n`;
      }
      return `<blockquote>\n${html}</blockquote>\n`;
    }
  };
  const wikilink = {
    name: 'wikilink', level: 'inline',
    start(src) { return src.indexOf('[['); },
    tokenizer(src) {
      const m = /^(!?)\[\[([^\]|#]+?)(?:#([^\]|]*))?(?:\|([^\]]*))?\]\]/.exec(src);
      if (!m) return;
      return { type: 'wikilink', raw: m[0], embed: !!m[1], target: m[2].trim(), anchor: (m[3] || '').trim(), text: (m[4] || m[2]).trim() };
    },
    renderer(t) {
      if (t.embed) {
        if (/\.(png|jpe?g|gif|svg|webp|bmp|avif|heic|tiff?)$/i.test(t.target)) {
          const w = /^\d+$/.test(t.text) ? ` width="${t.text}"` : '';
          return `<img src="${esc(t.target)}" alt="${esc(t.target)}"${w}>`;
        }
        return `<span class="embed">[[${esc(t.target)}]]</span>`;
      }
      return `<a class="wikilink" href="wiki:${encodeURIComponent(t.target)}${t.anchor ? '#' + encodeURIComponent(t.anchor) : ''}">${esc(t.text)}</a>`;
    }
  };
  const highlight = {
    name: 'mark', level: 'inline',
    start(src) { return src.indexOf('=='); },
    tokenizer(src) {
      const m = /^==([^=\n](?:[^\n]*?[^=\n])?)==/.exec(src);
      if (m) return { type: 'mark', raw: m[0], tokens: this.lexer.inlineTokens(m[1]) };
    },
    renderer(t) { return `<mark>${this.parser.parseInline(t.tokens)}</mark>`; }
  };
  function tex(src, display) {
    if (!window.katex) return `<code>${esc(src)}</code>`;
    try { return katex.renderToString(src, { displayMode: display, throwOnError: false, output: 'htmlAndMathml' }); }
    catch (e) { return `<span class="math-error">${esc(src)}</span>`; }
  }
  const mathBlock = {
    name: 'mathBlock', level: 'block',
    start(src) { return src.indexOf('$$'); },
    tokenizer(src) {
      const m = /^\$\$\n?([\s\S]+?)\n?\$\$[ \t]*(?:\n+|$)/.exec(src);
      if (m) return { type: 'mathBlock', raw: m[0], text: m[1].trim() };
    },
    renderer(t) { return `<div class="math-block">${tex(t.text, true)}</div>\n`; }
  };
  const mathInline = {
    name: 'mathInline', level: 'inline',
    start(src) { return src.indexOf('$'); },
    tokenizer(src) {
      let m = /^\$\$([^$\n]+?)\$\$/.exec(src);
      if (m) return { type: 'mathInline', raw: m[0], text: m[1].trim(), display: true };
      m = /^\$(?!\s)((?:\\\$|[^$\n])+?)\$(?!\d)/.exec(src);
      if (m && !/\s$/.test(m[1])) return { type: 'mathInline', raw: m[0], text: m[1], display: false };
    },
    renderer(t) { return tex(t.text, t.display); }
  };
  const fn = { defs: {}, order: [] };
  const footnoteDef = {
    name: 'footnoteDef', level: 'block',
    start(src) { const m = /^\[\^[^\]\n]+\]:/m.exec(src); return m ? m.index : -1; },
    tokenizer(src) {
      const m = /^\[\^([^\]\n]+)\]:[ \t]*([^\n]*(?:\n[ \t]{2,}[^\n]*)*)(?:\n|$)/.exec(src);
      if (!m) return;
      fn.defs[m[1].trim()] = m[2].replace(/\n[ \t]+/g, ' ').trim();
      return { type: 'footnoteDef', raw: m[0] };
    },
    renderer() { return ''; }
  };
  const footnoteRef = {
    name: 'footnoteRef', level: 'inline',
    start(src) { return src.indexOf('[^'); },
    tokenizer(src) {
      const m = /^\[\^([^\]\n]+)\](?!:)/.exec(src);
      if (!m) return;
      const id = m[1].trim();
      if (!fn.order.includes(id)) fn.order.push(id);
      return { type: 'footnoteRef', raw: m[0], id };
    },
    renderer(t) {
      const n = fn.order.indexOf(t.id) + 1, id = safeId(t.id);
      return `<sup class="fn-ref" id="fnref-${id}"><a href="#fn-${id}" title="${esc(t.id)}">${n}</a></sup>`;
    }
  };
  const inlineOnly = new marked.Marked({ gfm: true, extensions: [wikilink, highlight, mathInline] });
  function footnotesHTML() {
    if (!fn.order.length) return '';
    const items = fn.order.map(id => {
      const body = fn.defs[id] !== undefined ? inlineOnly.parseInline(fn.defs[id]) : '<em>Missing footnote</em>';
      return `<li id="fn-${safeId(id)}">${body}<a class="fn-back" href="#fnref-${safeId(id)}" title="Back">↩</a></li>`;
    });
    return `<section class="footnotes"><hr><ol>${items.join('')}</ol></section>\n`;
  }
  const countLines = (str, end) => { let n = 0, i = -1; while ((i = str.indexOf('\n', i + 1)) !== -1 && (end === undefined || i < end)) n++; return n; };
  /* Renders top-level blocks one at a time so each can carry its source line (data-line), which is what
     keeps the editor and the preview pointing at the same place. */
  function renderBody(body, lineOffset) {
    fn.defs = {}; fn.order = [];
    const tokens = marked.lexer(body);
    let out = '', line = lineOffset;
    for (const tok of tokens) {
      const one = [tok]; one.links = tokens.links;
      const h = marked.parser(one);
      if (h) out += h.replace(/^(\s*<[a-zA-Z][\w-]*)/, `$1 data-line="${line}"`);
      line += countLines(tok.raw);
    }
    return out + footnotesHTML();
  }
  marked.use({ gfm: true, breaks: false, renderer, extensions: [footnoteDef, footnoteRef, wikilink, highlight, mathBlock, mathInline] });

  function sanitize(root) {
    root.querySelectorAll('script,iframe,object,embed,link,meta,base,form,frame').forEach(e => e.remove());
    root.querySelectorAll('*').forEach(el => {
      for (const a of Array.from(el.attributes)) {
        const n = a.name.toLowerCase();
        if (n.startsWith('on') || ((n === 'href' || n === 'src' || n === 'xlink:href' || n === 'action') && /^\s*(javascript|vbscript|data:text\/html)/i.test(a.value))) el.removeAttribute(a.name);
      }
    });
  }

  // ---------- mermaid (loaded on first use) ----------
  let mermaidLoad = null, mermaidSeq = 0;
  function loadMermaid() {
    if (window.mermaid) return Promise.resolve();
    if (!mermaidLoad) mermaidLoad = new Promise((res, rej) => {
      const s = document.createElement('script'); s.src = 'mdview://app/vendor/mermaid.min.js';
      s.onload = res; s.onerror = () => { mermaidLoad = null; rej(new Error('mermaid.min.js failed to load')); };
      document.head.appendChild(s);
    });
    return mermaidLoad;
  }
  async function renderMermaid(generation) {
    const nodes = Array.from(content.querySelectorAll('.mermaid[data-src]'));
    if (!nodes.length) return;
    try { await loadMermaid(); } catch (e) { nodes.forEach(n => { n.classList.add('error'); n.innerHTML = `<pre>${esc(e.message)}</pre>`; }); return; }
    if (generation !== renderGen) return;        // document re-rendered meanwhile
    mermaid.initialize({ startOnLoad: false, theme: isDark() ? 'dark' : 'neutral', securityLevel: 'strict', suppressErrorRendering: true });
    for (const n of nodes) {
      const src = n.dataset.src; delete n.dataset.src;
      try { const { svg } = await mermaid.render('mmd' + (++mermaidSeq), src); if (generation === renderGen) n.innerHTML = svg; }
      catch (e) { n.classList.add('error'); n.innerHTML = `<pre>${esc(String(e && e.message || e))}</pre>`; }
    }
  }
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { if (lastMarkdown !== null && content.querySelector('.mermaid')) renderDoc(lastMarkdown); });

  // ---------- outline with scroll-spy ----------
  let headings = [], tocItems = new Map(), spyPending = false;
  function buildTOC() {
    headings = Array.from(content.querySelectorAll('h1,h2,h3,h4')); tocItems = new Map();
    const frag = document.createDocumentFragment();
    const h6 = document.createElement('h6'); h6.textContent = 'Outline'; frag.appendChild(h6);
    if (!headings.length) { const p = document.createElement('p'); p.className = 'toc-empty'; p.textContent = 'No headings'; frag.appendChild(p); }
    else {
      const ul = document.createElement('ul');
      headings.forEach(h => {
        const c = h.cloneNode(true); c.querySelectorAll('a.anchor').forEach(a => a.remove());
        const li = document.createElement('li'); li.className = 'toc-' + h.tagName.toLowerCase();
        const a = document.createElement('a'); a.href = '#' + h.id; a.textContent = c.textContent.trim(); a.title = a.textContent;
        li.appendChild(a); ul.appendChild(li); tocItems.set(h.id, li);
      });
      frag.appendChild(ul);
    }
    toc.replaceChildren(frag);
    spy();
  }
  function spy() {
    if (!headings.length || !document.body.classList.contains('toc-open')) return;
    let active = headings[0];
    for (const h of headings) { if (h.getBoundingClientRect().top <= barH() + 50) active = h; else break; }
    const li = tocItems.get(active.id);
    if (!li || li.classList.contains('active')) return;
    toc.querySelectorAll('li.active').forEach(x => x.classList.remove('active'));
    li.classList.add('active');
    li.scrollIntoView({ block: 'nearest' });
  }

  // ---------- find ----------
  let hits = [], cur = -1, query = '';
  function clearHits() {
    for (const m of hits) { const p = m.parentNode; if (!p) continue; p.replaceChild(document.createTextNode(m.textContent), m); p.normalize(); }
    hits = []; cur = -1;
  }
  function markHits(q) {
    clearHits(); query = q;
    if (!q) { findCount.textContent = ''; return; }
    const ql = q.toLowerCase();
    const walker = document.createTreeWalker(content, NodeFilter.SHOW_TEXT);
    const nodes = []; let n; while ((n = walker.nextNode())) if (n.nodeValue.toLowerCase().includes(ql)) nodes.push(n);
    for (const node of nodes) {
      const text = node.nodeValue, lower = text.toLowerCase();
      const frag = document.createDocumentFragment(); let last = 0, idx = lower.indexOf(ql);
      while (idx >= 0) {
        frag.appendChild(document.createTextNode(text.slice(last, idx)));
        const m = document.createElement('mark'); m.className = 'hit'; m.textContent = text.slice(idx, idx + q.length);
        frag.appendChild(m); hits.push(m); last = idx + q.length; idx = lower.indexOf(ql, last);
      }
      frag.appendChild(document.createTextNode(text.slice(last)));
      node.parentNode.replaceChild(frag, node);
    }
    updateCount();
  }
  function updateCount() { findCount.textContent = query ? (hits.length ? `${cur + 1}/${hits.length}` : 'No matches') : ''; }
  function go(delta) {
    if (!hits.length) { updateCount(); return; }
    if (cur >= 0) hits[cur].classList.remove('current');
    cur = (cur + delta + hits.length) % hits.length;
    hits[cur].classList.add('current');
    hits[cur].scrollIntoView({ block: 'center' });
    updateCount();
  }
  function openFind() { if (!previewVisible()) setMode('read'); findbar.hidden = false; findInput.focus(); findInput.select(); if (findInput.value && !hits.length) { markHits(findInput.value); go(1); } }
  function closeFind() { findbar.hidden = true; clearHits(); query = ''; findCount.textContent = ''; findInput.blur(); }
  findInput.addEventListener('input', () => { markHits(findInput.value); go(1); });
  findInput.addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); go(e.shiftKey ? -1 : 1); }
    else if (e.key === 'Escape') { e.preventDefault(); closeFind(); }
  });
  $('find-next').addEventListener('click', () => go(1));
  $('find-prev').addEventListener('click', () => go(-1));
  $('find-close').addEventListener('click', closeFind);
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && !findbar.hidden) closeFind(); });

  // ---------- clicks ----------
  function scrollToId(id) {
    let el = document.getElementById(id);
    if (!el) { const want = id.toLowerCase(); el = Array.from(content.querySelectorAll('h1,h2,h3,h4,h5,h6')).find(h => h.id.replace(/-\d+$/, '') === want || h.textContent.replace(/^#/, '').trim().toLowerCase() === want) || null; }
    if (el) { el.scrollIntoView({ block: 'start' }); return true; }
    return false;
  }
  document.addEventListener('click', e => {
    const btn = e.target.closest('button.copy');
    if (btn) {
      const code = btn.parentNode.querySelector('code'); const text = code ? code.innerText : '';
      const done = () => { btn.textContent = 'Copied'; btn.classList.add('done'); setTimeout(() => { btn.textContent = 'Copy'; btn.classList.remove('done'); }, 1200); };
      const viaApp = () => { post('copy', { text }); done(); };
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done, viaApp); else viaApp();
      return;
    }
    const a = e.target.closest('a'); if (!a) return;
    if (a.dataset.path) { e.preventDefault(); post('open', { path: a.dataset.path }); return; }
    const href = a.getAttribute('href') || '';
    if (href.startsWith('#')) {
      e.preventDefault();
      const id = decodeURIComponent(href.slice(1));
      scrollToId(id);
      if (!previewVisible() || (mode === 'split' && a.closest('#toc'))) {      // outline click while editing: move the caret too
        const block = (document.getElementById(id) || content).closest('[data-line]');
        if (block) { placeCaretAtLine(+block.dataset.line); editor.focus({ preventScroll: true }); }
      }
      return;
    }
    if (href.startsWith('wiki:')) {
      e.preventDefault();
      const [t, anchor] = href.slice(5).split('#');
      post('wikilink', { target: decodeURIComponent(t), anchor: anchor ? decodeURIComponent(anchor) : '' });
    }
  });
  document.addEventListener('dblclick', e => {
    if (document.body.classList.contains('start')) return;
    if (mode !== 'read' || !canEdit || !e.target.closest('main')) return;
    if (e.target.closest('a, button, input, summary, pre, code, svg')) return;
    if (window.getSelection().toString().trim()) return;
    const block = e.target.closest('[data-line]');
    setMode(editLayout, block ? +block.dataset.line : undefined);
  });
  $('start-open').addEventListener('click', () => post('openPanel', {}));
  $('start-new').addEventListener('click', () => post('action', { name: 'new' }));

  // ---------- scroll memory + spy ----------
  let scrollTimer = null;
  window.addEventListener('scroll', () => {
    clearTimeout(scrollTimer); scrollTimer = setTimeout(() => post('scroll', { y: Math.round(window.scrollY) }), 300);
    if (!spyPending) { spyPending = true; requestAnimationFrame(() => { spyPending = false; spy(); }); }
  }, { passive: true });

  // ---------- document state ----------
  let first = true, lastMarkdown = null, renderGen = 0, lastMs = 0, blocks = [];
  let mode = 'read', editLayout = 'split', canEdit = false, savedText = '', eol = '\n', dirty = false, editorLoaded = false;
  let pendingSave = null, renderTimer = null, lastCaretSync = 0;
  const norm = t => t.replace(/\r\n?/g, '\n');
  const toDisk = t => eol === '\n' ? t : t.replace(/\n/g, eol);
  const currentText = () => editorLoaded ? editor.value : savedText;
  const narrow = () => window.innerWidth <= 720;
  const previewVisible = () => mode === 'read' || (mode === 'split' && !narrow());

  function renderDoc(md) {
    const t0 = performance.now(), y = window.scrollY, gen = ++renderGen;
    lastMarkdown = md;
    for (const k in slugCounts) delete slugCounts[k];
    hits = []; cur = -1;
    const { fm, body } = splitFrontMatter(md);
    const meta = fm !== null ? parseFrontMatter(fm) : {};
    const title = unquote(Array.isArray(meta.title) ? (meta.title[0] || '') : (meta.title || ''));
    const tags = listValue(meta.tags !== undefined ? meta.tags : meta.tag).map(t => t.replace(/^#/, ''));
    let html = '';
    if (title || tags.length) {
      html += '<div class="doc-head">';
      if (title && !/^\s*#\s/.test(body)) html += `<h1 class="fm-title">${esc(title)}</h1>`;
      if (tags.length) html += `<div class="chips">${tags.map(t => `<span class="chip">#${esc(t)}</span>`).join('')}</div>`;
      html += '</div>';
    }
    if (fm !== null) {
      const yaml = hljs.getLanguage('yaml') ? hljs.highlight(fm, { language: 'yaml', ignoreIllegals: true }).value : esc(fm);
      html += `<details class="frontmatter"><summary>Properties</summary><pre><code class="hljs language-yaml">${yaml}</code></pre></details>`;
    }
    html += renderBody(body, countLines(md, md.length - body.length));
    const t = document.createElement('template'); t.innerHTML = html; sanitize(t.content);
    content.replaceChildren(t.content);
    blocks = Array.from(content.children).filter(el => el.dataset.line !== undefined).map(el => ({ el, line: +el.dataset.line }));
    buildTOC();
    if (query) { markHits(query); if (hits.length) go(1); }
    if (!first) window.scrollTo(0, y);
    document.title = title || fileName;
    post('title', { title });
    lastMs = Math.round(performance.now() - t0);
    post('rendered', { ms: lastMs, chars: md.length });
    renderMermaid(gen);
  }
  function scheduleRender() {
    clearTimeout(renderTimer);
    renderTimer = setTimeout(() => {
      renderTimer = null; renderDoc(editor.value);
      if (mode === 'split') scrollPreviewToLine(caretLine(), false);
    }, Math.min(1500, Math.max(90, lastMs * 2)));
  }
  function flushRender() { if (renderTimer !== null) { clearTimeout(renderTimer); renderTimer = null; renderDoc(editor.value); } }

  // ---------- editor <-> preview positions ----------
  function blockFor(line) {
    let lo = 0, hi = blocks.length - 1, at = 0;
    while (lo <= hi) { const mid = (lo + hi) >> 1; if (blocks[mid].line <= line) { at = mid; lo = mid + 1; } else hi = mid - 1; }
    return at;
  }
  function previewLine() {                    // source line of the block at the top of the preview
    if (window.scrollY < 4 || !blocks.length) return 0;
    const top = barH() + 4;
    for (const b of blocks) if (b.el.getBoundingClientRect().bottom > top) return b.line;
    return blocks[blocks.length - 1].line;
  }
  function scrollPreviewToLine(line, alignTop) {
    if (!blocks.length || !previewVisible()) return;
    if (line < blocks[0].line) { if (alignTop) window.scrollTo(0, 0); return; }
    const i = blockFor(line), b = blocks[i], r = b.el.getBoundingClientRect(), next = blocks[i + 1];
    const frac = Math.min(1, (line - b.line) / Math.max(1, (next ? next.line : b.line + 1) - b.line));
    const y = r.top + frac * r.height;
    if (alignTop) window.scrollBy(0, y - barH() - 18);
    else if (y < barH() + 30 || y > window.innerHeight - 70) window.scrollBy(0, y - window.innerHeight * 0.4);
  }
  const caretLine = () => editorLoaded ? countLines(editor.value, editor.selectionStart) : 0;
  let mirror = null;
  function caretY(idx) {                      // pixel offset of a text position inside the (wrapping) editor
    if (!mirror) {
      mirror = document.createElement('div'); mirror.setAttribute('aria-hidden', 'true');
      mirror.style.cssText = 'position:absolute;visibility:hidden;pointer-events:none;top:0;left:-99999px;white-space:pre-wrap;overflow-wrap:break-word;box-sizing:border-box;';
      document.body.appendChild(mirror);
    }
    const cs = getComputedStyle(editor);
    for (const k of ['fontFamily', 'fontSize', 'fontWeight', 'lineHeight', 'letterSpacing', 'tabSize', 'paddingTop', 'paddingLeft', 'paddingRight']) mirror.style[k] = cs[k];
    mirror.style.width = editor.clientWidth + 'px';
    mirror.textContent = editor.value.slice(0, idx);
    const mark = document.createElement('span'); mark.textContent = '​'; mirror.appendChild(mark);
    const y = mark.offsetTop; mirror.textContent = '';
    return y;
  }
  function placeCaretAtLine(line) {
    const v = editor.value; let idx = 0;
    for (let n = 0; n < line; n++) { const j = v.indexOf('\n', idx); if (j < 0) break; idx = j + 1; }
    editor.setSelectionRange(idx, idx);
    editor.scrollTop = Math.max(0, caretY(idx) - 70);
    updateStatus();
  }

  // ---------- modes ----------
  function setMode(m, atLine) {
    if (m !== 'read' && m !== 'split' && m !== 'edit') return;
    if ((m !== 'read' && !canEdit) || m === mode) return;
    const line = atLine !== undefined ? atLine : (previewVisible() ? previewLine() : caretLine());
    flushRender();
    if (!editorLoaded) { editor.value = savedText; editorLoaded = true; }
    const wasReading = mode === 'read';
    mode = m;
    document.body.classList.toggle('mode-split', m === 'split');
    document.body.classList.toggle('mode-edit', m === 'edit');
    document.querySelectorAll('.seg button').forEach(btn => { const on = btn.dataset.mode === m; btn.classList.toggle('on', on); btn.setAttribute('aria-selected', on); });
    if (m !== 'read') {
      if (editLayout !== m) { editLayout = m; post('pref', { key: 'editLayout', value: m }); }
      if (!findbar.hidden && !previewVisible()) closeFind();
      if (wasReading) placeCaretAtLine(line);
      editor.focus({ preventScroll: true });
    } else editor.blur();
    scrollPreviewToLine(line, true);
    updateStatus();
    post('mode', { mode: m });
  }
  function setDirty(d) {
    if (d === dirty) return;
    dirty = d;
    document.body.classList.toggle('dirty', d);
    $('tb-save').disabled = !d;
    $('tb-state').textContent = d ? 'Edited' : '';
    post('dirty', { dirty: d });
  }
  function loadDisk(md) {                     // take the on-disk text as the new baseline
    eol = /\r\n/.test(md) ? '\r\n' : '\n';
    savedText = norm(md);
    if (editorLoaded && editor.value !== savedText) {
      const at = editor.selectionStart, top = editor.scrollTop;
      editor.value = savedText;
      editor.setSelectionRange(Math.min(at, savedText.length), Math.min(at, savedText.length)); editor.scrollTop = top;
    }
    hideBanner(); setDirty(false); renderDoc(savedText); updateStatus();
  }
  function save() {
    if (!canEdit || !dirty) return;
    pendingSave = editor.value;
    post('save', { text: toDisk(pendingSave) });
  }

  // ---------- banner (conflicts and errors) ----------
  function showBanner(text, actions, isError) {
    $('banner-text').textContent = text;
    const box = $('banner-actions'); box.replaceChildren();
    for (const [label, fn] of actions) { const b = document.createElement('button'); b.type = 'button'; b.textContent = label; b.addEventListener('click', fn); box.appendChild(b); box.append(' '); }
    $('banner').classList.toggle('error', !!isError); $('banner').hidden = false;
  }
  function hideBanner() { $('banner').hidden = true; }

  // ---------- editing commands ----------
  function edit(start, end, text, selA, selB) {      // replace a range, keeping the native undo stack when possible
    editor.focus({ preventScroll: true });
    const before = editor.value, want = before.slice(0, start) + text + before.slice(end);
    editor.setSelectionRange(start, end);
    if (want !== before) {
      try { if (text === '') document.execCommand('delete'); else document.execCommand('insertText', false, text); } catch (e) { }
      if (editor.value !== want) { editor.value = before; editor.setRangeText(text, start, end, 'end'); editor.dispatchEvent(new Event('input', { bubbles: true })); }
    }
    if (selA !== undefined) editor.setSelectionRange(selA, selB === undefined ? selA : selB);
    else editor.setSelectionRange(start + text.length, start + text.length);
  }
  function lineRange() {                      // the whole lines touched by the selection
    const v = editor.value; let s = editor.selectionStart, e = editor.selectionEnd;
    if (e > s && v[e - 1] === '\n') e--;
    const a = v.lastIndexOf('\n', s - 1) + 1; let b = v.indexOf('\n', e); if (b < 0) b = v.length;
    return [a, b];
  }
  function wrap(mark) {
    const v = editor.value, s = editor.selectionStart, e = editor.selectionEnd, n = mark.length;
    const partOfBold = mark === '*' && v.slice(s - 2, s) === '**' && v.slice(s - 3, s) !== '***';
    if (!partOfBold && s >= n && v.slice(s - n, s) === mark && v.slice(e, e + n) === mark) { edit(s - n, e + n, v.slice(s, e), s - n, e - n); return; }
    const sel = v.slice(s, e);
    if (sel.length >= 2 * n + 1 && sel.startsWith(mark) && sel.endsWith(mark)) { edit(s, e, sel.slice(n, -n), s, e - 2 * n); return; }
    const lead = /^\s*/.exec(sel)[0].length, trail = sel.length > lead ? /\s*$/.exec(sel)[0].length : 0;
    const inner = sel.slice(lead, sel.length - trail);
    edit(s + lead, e - trail, mark + inner + mark, s + lead + n, s + lead + n + inner.length);
  }
  function prefixLines(kind) {
    const v = editor.value, collapsed = editor.selectionStart === editor.selectionEnd, [a, b] = lineRange();
    const lines = v.slice(a, b).split('\n');
    const has = { ul: /^\s*[-*+]\s+(?!\[[ xX]\]\s)/, ol: /^\s*\d+[.)]\s+/, task: /^\s*[-*+]\s+\[[ xX]\]\s+/, quote: /^\s*>\s?/ }[kind];
    const filled = lines.filter(l => l.trim()), all = filled.length > 0 && filled.every(l => has.test(l));
    let n = 0;
    const out = lines.map(l => {
      if (!l.trim() && lines.length > 1) return l;
      if (kind === 'quote') return all ? l.replace(/^(\s*)>\s?/, '$1') : '> ' + l;
      const m = /^(\s*)(?:[-*+]\s+\[[ xX]\]\s+|[-*+]\s+|\d+[.)]\s+)?(.*)$/.exec(l);
      return m[1] + (all ? '' : kind === 'ul' ? '- ' : kind === 'ol' ? (++n) + '. ' : '- [ ] ') + m[2];
    }).join('\n');
    edit(a, b, out, collapsed ? a + out.length : a, a + out.length);
  }
  function heading() {
    const v = editor.value, s = editor.selectionStart, a = v.lastIndexOf('\n', s - 1) + 1; let b = v.indexOf('\n', a); if (b < 0) b = v.length;
    const line = v.slice(a, b), m = /^(#{1,6})\s+/.exec(line), level = m ? m[1].length : 0, next = level >= 3 ? 0 : level + 1;
    const out = (next ? '#'.repeat(next) + ' ' : '') + line.slice(m ? m[0].length : 0);
    edit(a, b, out, a + out.length);
  }
  function link() {
    const v = editor.value, s = editor.selectionStart, e = editor.selectionEnd, sel = v.slice(s, e);
    if (/^(https?:\/\/|mailto:)\S+$/.test(sel)) { edit(s, e, `[text](${sel})`, s + 1, s + 5); return; }
    const text = sel || 'text';
    edit(s, e, `[${text}](url)`, s + text.length + 3, s + text.length + 6);
  }
  function insertBlock(text, selA, selB) {   // put text on its own lines, with blank lines around it
    const v = editor.value, s = editor.selectionStart, e = editor.selectionEnd;
    const pre = s === 0 ? '' : v[s - 1] !== '\n' ? '\n\n' : (s > 1 && v[s - 2] !== '\n') ? '\n' : '';
    const post = e >= v.length ? '\n' : v[e] !== '\n' ? '\n\n' : (e + 1 < v.length && v[e + 1] !== '\n') ? '\n' : '';
    const at = s + pre.length;
    edit(s, e, pre + text + post, at + (selA === undefined ? text.length : selA), at + (selB === undefined ? (selA === undefined ? text.length : selA) : selB));
  }
  function codeBlock() {
    const sel = editor.value.slice(editor.selectionStart, editor.selectionEnd).replace(/\n$/, '');
    if (sel) insertBlock('```\n' + sel + '\n```', 4, 4 + sel.length); else insertBlock('```\n\n```', 3);
  }
  function format(name) {
    if (mode === 'read') { if (!canEdit) return; setMode(editLayout); }
    switch (name) {
      case 'bold': wrap('**'); break;
      case 'italic': wrap('*'); break;
      case 'strike': wrap('~~'); break;
      case 'code': if (editor.value.slice(editor.selectionStart, editor.selectionEnd).includes('\n')) codeBlock(); else wrap('`'); break;
      case 'link': link(); break;
      case 'heading': heading(); break;
      case 'ul': case 'ol': case 'task': case 'quote': prefixLines(name); break;
      case 'codeblock': codeBlock(); break;
      case 'table': insertBlock('| Column | Column |\n| --- | --- |\n| Cell | Cell |', 2, 8); break;
      case 'hr': insertBlock('---'); break;
    }
  }
  function onEnter(e) {                       // continue lists and quotes, keep indentation
    const s = editor.selectionStart; if (s !== editor.selectionEnd) return;
    const v = editor.value, ls = v.lastIndexOf('\n', s - 1) + 1, line = v.slice(ls, s);
    let le = v.indexOf('\n', s); if (le < 0) le = v.length;
    const restEmpty = !v.slice(s, le).trim();
    const m = /^(\s*)(?:([-*+])|(\d+)([.)]))(\s+)(\[[ xX]\]\s+)?(.*)$/.exec(line);
    if (m) {
      e.preventDefault();
      if (!m[7].trim() && restEmpty) { edit(ls, le, ''); return; }                    // empty item ends the list
      edit(s, s, '\n' + m[1] + (m[2] || (parseInt(m[3], 10) + 1) + m[4]) + m[5] + (m[6] ? '[ ] ' : ''));
      return;
    }
    const q = /^(\s*(?:>\s?)+)(.*)$/.exec(line);
    if (q) { e.preventDefault(); if (!q[2].trim() && restEmpty) edit(ls, le, ''); else edit(s, s, '\n' + q[1]); return; }
    const ind = /^[ \t]+/.exec(line);
    if (ind) { e.preventDefault(); edit(s, s, '\n' + ind[0]); }
  }
  function onTab(e) {
    e.preventDefault();
    const v = editor.value, s = editor.selectionStart, en = editor.selectionEnd, multi = v.slice(s, en).includes('\n');
    const [a, b] = lineRange(), block = v.slice(a, b);
    if (!multi && !e.shiftKey && !/^\s*(?:[-*+]|\d+[.)])\s/.test(block)) { edit(s, en, '    '); return; }
    const lines = block.split('\n');
    const out = lines.map(l => e.shiftKey ? l.replace(/^(?: {1,4}|\t)/, '') : (l ? '    ' + l : l));
    const text = out.join('\n'); if (text === block) return;
    const d0 = out[0].length - lines[0].length, d = text.length - block.length;
    edit(a, b, text, multi ? a : Math.max(a, s + d0), multi ? a + text.length : Math.max(a, en + d));
  }

  // ---------- editor events ----------
  let statusIdx = -1, countTimer = null;
  function updateStatus() {
    if (mode === 'read' || !editorLoaded) return;
    const v = editor.value, s = editor.selectionStart, e = editor.selectionEnd;
    const ls = v.lastIndexOf('\n', s - 1) + 1;
    $('st-pos').textContent = `Ln ${countLines(v, s) + 1}, Col ${s - ls + 1}` + (e > s ? `  (${e - s} selected)` : '');
    clearTimeout(countTimer);
    countTimer = setTimeout(() => {
      const words = (editor.value.match(/[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu) || []).length;
      $('st-count').textContent = `${words.toLocaleString()} word${words === 1 ? '' : 's'} · ${editor.value.length.toLocaleString()} characters`;
    }, 200);
  }
  function caretMoved() {
    if (mode === 'read' || editor.selectionStart === statusIdx) return;
    statusIdx = editor.selectionStart; updateStatus();
    if (mode === 'split' && renderTimer === null) { lastCaretSync = Date.now(); scrollPreviewToLine(caretLine(), false); }
  }
  editor.addEventListener('input', () => { setDirty(editor.value !== savedText); scheduleRender(); statusIdx = editor.selectionStart; lastCaretSync = Date.now(); updateStatus(); });
  editor.addEventListener('keydown', e => {
    if (e.isComposing) return;
    if (e.key === 'Enter' && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey) onEnter(e);
    else if (e.key === 'Tab' && !e.metaKey && !e.ctrlKey && !e.altKey) onTab(e);
  });
  editor.addEventListener('keyup', caretMoved);
  editor.addEventListener('mouseup', () => setTimeout(caretMoved, 0));
  document.addEventListener('selectionchange', () => { if (document.activeElement === editor) caretMoved(); });
  editor.addEventListener('scroll', () => {   // free scrolling: keep the preview roughly alongside
    if (mode !== 'split' || narrow() || Date.now() - lastCaretSync < 250) return;
    const max = editor.scrollHeight - editor.clientHeight; if (max <= 0) return;
    const docMax = document.documentElement.scrollHeight - window.innerHeight;
    window.scrollTo(0, Math.round(editor.scrollTop / max * docMax));
  }, { passive: true });
  document.addEventListener('keydown', e => {
    const cmd = isMac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
    if (!cmd || e.altKey || document.body.classList.contains('start')) return;
    const k = e.key.toLowerCase();
    if (k === 's' && !e.shiftKey) { e.preventDefault(); save(); }
    else if (k === 'e' && !e.shiftKey) { e.preventDefault(); MDV.toggleEdit(); }
    else if (document.activeElement === editor && !e.shiftKey && (k === 'b' || k === 'i' || k === 'k')) { e.preventDefault(); format(k === 'b' ? 'bold' : k === 'i' ? 'italic' : 'link'); }
  });

  // ---------- toolbar ----------
  const menu = $('menu');
  const closeMenu = () => { menu.hidden = true; $('tb-more').classList.remove('on'); };
  document.querySelectorAll('.seg button').forEach(b => b.addEventListener('click', () => setMode(b.dataset.mode)));
  $('tb-toc').addEventListener('click', () => MDV.toggleTOC());
  $('tb-find').addEventListener('click', () => { if (findbar.hidden) openFind(); else closeFind(); });
  $('tb-save').addEventListener('click', save);
  $('tb-more').addEventListener('click', e => { e.stopPropagation(); menu.hidden = !menu.hidden; $('tb-more').classList.toggle('on', !menu.hidden); });
  menu.addEventListener('click', e => { const b = e.target.closest('button[data-action]'); if (b) { closeMenu(); post('action', { name: b.dataset.action }); } });
  document.addEventListener('click', e => { if (!menu.hidden && !e.target.closest('#menu')) closeMenu(); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && !menu.hidden) closeMenu(); });
  window.addEventListener('blur', closeMenu);
  $('fmt').addEventListener('mousedown', e => { if (e.target.closest('button')) e.preventDefault(); });   // keep the editor's selection
  $('fmt').addEventListener('click', e => { const b = e.target.closest('button[data-fmt]'); if (b) format(b.dataset.fmt); });

  // ---------- public API ----------
  let fileName = document.title;
  window.MDV = {
    render(md) { this.fileChanged(md); },
    fileChanged(md) {                         // the file changed on disk
      const t = norm(md);
      if (t === currentText()) { eol = /\r\n/.test(md) ? '\r\n' : '\n'; savedText = t; setDirty(false); hideBanner(); return; }
      if (!dirty) { loadDisk(md); return; }
      showBanner('This file changed on disk while you were editing.', [
        ['Reload from disk', () => loadDisk(md)],
        ['Keep my version', () => { savedText = t; hideBanner(); }]
      ]);
    },
    boot(md, scrollY, extra) {
      extra = extra || {};
      if (md === null || md === undefined) { this.start(extra.recents || []); first = false; return; }
      fileName = extra.name || document.title;
      $('tb-name').textContent = fileName; $('tb-name').title = extra.path || fileName;
      canEdit = extra.canEdit !== false && !document.body.classList.contains('nochrome');
      document.body.classList.toggle('readonly', !canEdit);
      if (extra.editLayout === 'edit' || extra.editLayout === 'split') editLayout = extra.editLayout;
      $('tb-toc').classList.toggle('on', document.body.classList.contains('toc-open'));
      document.querySelector('.seg button[data-mode="read"]').classList.add('on');
      loadDisk(md);
      first = false;
      if (extra.startMode) setMode(extra.startMode === 'edit' || extra.startMode === 'split' ? extra.startMode : editLayout);
      else if (scrollY > 0) requestAnimationFrame(() => window.scrollTo(0, scrollY));
    },
    setMode(m) { setMode(m); return mode; },
    toggleEdit() { setMode(mode === 'read' ? editLayout : 'read'); return mode; },
    mode: () => mode,
    format,
    save,
    saved(ok, message) {
      if (ok) { if (pendingSave !== null) savedText = pendingSave; pendingSave = null; hideBanner(); setDirty(currentText() !== savedText); }
      else showBanner('Could not save' + (message ? ': ' + message : '.'), [['Dismiss', hideBanner]], true);
    },
    isDirty: () => dirty,
    getText: () => toDisk(currentText()),
    setExporting(on) { flushRender(); document.body.classList.toggle('exporting', !!on); return true; },
    start(recents) {
      document.body.classList.add('start');
      const box = $('start-recent'); box.replaceChildren();
      if (!recents || !recents.length) return;
      const h6 = document.createElement('h6'); h6.textContent = 'Recent'; box.appendChild(h6);
      const ul = document.createElement('ul');
      for (const r of recents) {
        const li = document.createElement('li'), a = document.createElement('a'), name = document.createElement('strong'), dir = document.createElement('span');
        a.href = '#'; a.dataset.path = r.path; name.textContent = r.name; dir.textContent = r.dir;
        a.append(name, dir); li.appendChild(a); ul.appendChild(li);
      }
      box.appendChild(ul);
    },
    scrollToHeading(name) { return scrollToId(name); },
    toggleTOC() { const open = document.body.classList.toggle('toc-open'); $('tb-toc').classList.toggle('on', open); post('toc', { open }); if (open) spy(); return open; },
    find: openFind,
    findNext() { if (findbar.hidden) openFind(); else go(1); },
    findPrev() { if (findbar.hidden) openFind(); else go(-1); },
    exportData() {
      flushRender();
      const clone = content.cloneNode(true);
      clone.querySelectorAll('mark.hit').forEach(m => m.replaceWith(document.createTextNode(m.textContent)));
      clone.querySelectorAll('button.copy').forEach(b => b.remove());
      clone.querySelectorAll('[data-line]').forEach(el => el.removeAttribute('data-line'));
      return { html: clone.innerHTML, title: document.title, math: !!clone.querySelector('.katex'), dark: isDark() };
    }
  };
})();
