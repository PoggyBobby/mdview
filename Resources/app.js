/* MDView page runtime. Shared by the macOS and Linux apps.
   Host -> page: MDV.boot / fileChanged / saved / getText / isDirty / save / setMode / toggleEdit / format /
                 find / findNext / findPrev / toggleTOC / scrollToHeading / exportData / setExporting / start
   Page -> host: window.webkit.messageHandlers.mdv.postMessage({type, ...}) with types
     scroll, toc, wikilink, copy, title, open, openPanel, rendered,
     save {text}, dirty {dirty}, mode {mode}, pref {key, value}, action {name},
     setting {key, value}, image {id, name, mime, data}, notes {}, backlinks {},
     copyRich {html, text}, saveFile {name, data}, history {}, historyGet {id} */
(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const content = $('content'), toc = $('toc'), editor = $('editor'), bar = $('bar'), hl = $('hl'), scroller = $('scroller'), findbar = $('findbar'), findInput = $('find-input'), findCount = $('find-count');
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
      if (l === 'mermaid') return `<div class="mermaid" data-src="${esc(text)}" data-code="${esc(text)}"></div>\n`;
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
    renderer(t) { return `<div class="math-block" data-code="${esc(t.text)}"><button class="copy" type="button">Copy</button>${tex(t.text, true)}</div>\n`; }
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
      try { const { svg } = await mermaid.render('mmd' + (++mermaidSeq), src); if (generation === renderGen) n.innerHTML = '<button class="copy" type="button">Copy</button>' + svg; }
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
    $('toc-outline').replaceChildren(frag);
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
      const code = btn.parentNode.querySelector('code'); const text = btn.parentNode.dataset.code !== undefined ? btn.parentNode.dataset.code : (code ? code.innerText : '');
      const done = () => { btn.textContent = 'Copied'; btn.classList.add('done'); setTimeout(() => { btn.textContent = 'Copy'; btn.classList.remove('done'); }, 1200); };
      const viaApp = () => { post('copy', { text }); done(); };
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done, viaApp); else viaApp();
      return;
    }
    const box = e.target.closest('main input[type=checkbox]');
    if (box) { toggleTask(box); return; }
    const pic = e.target.closest('main img');
    if (pic && !pic.closest('a')) { $('lightbox').firstElementChild.src = pic.currentSrc || pic.src; $('lightbox').hidden = false; return; }
    const a = e.target.closest('a'); if (!a) return;
    if (a.dataset.path) { e.preventDefault(); post('open', { path: a.dataset.path, newWindow: e.metaKey || e.ctrlKey }); return; }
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
      post('wikilink', { target: decodeURIComponent(t), anchor: anchor ? decodeURIComponent(anchor) : '', newWindow: e.metaKey || e.ctrlKey });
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
  let mode = 'read', editLayout = 'split', canEdit = false, untitled = false, savedText = '', eol = '\n', dirty = false, editorLoaded = false;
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
    if (canEdit) t.content.querySelectorAll('li > input[type=checkbox][disabled]').forEach(b => { b.disabled = false; });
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
  // ---------- source view: the same text as the textarea, one element per line, coloured ----------
  let hlLines = [], hlStates = [0], hlOn = true;
  const INLINE = /`[^`\n]+`|\*\*(?=\S)(?:[^*\n]|\*(?!\*))+\*\*|__(?=\S)[^_\n]+__|~~(?=\S)[^~\n]+~~|==(?=\S)[^=\n]+==|!?\[\[[^\]\n]+\]\]|!?\[[^\]\n]*\]\([^)\n]*\)|\[\^[^\]\n]+\]|\*(?=\S)[^*\n]+\*|\b_(?=\S)[^_\n]+_\b|\$(?=\S)[^$\n]*[^$\s]\$(?!\d)|<\/?[a-zA-Z][^>\n]*>|https?:\/\/[^\s)>\]]+/g;
  const span = (cls, text) => `<span class="${cls}">${esc(text)}</span>`;
  function inlineHL(text) {
    let out = '', last = 0, m; INLINE.lastIndex = 0;
    while ((m = INLINE.exec(text))) {
      const t = m[0], c = t[0], k = t.lastIndexOf('](');
      out += esc(text.slice(last, m.index)); last = m.index + t.length;
      if (c === '`') out += span('t-code', t);
      else if (t.startsWith('**') || t.startsWith('__')) out += span('t-b', t);
      else if (t.startsWith('~~')) out += span('t-s', t);
      else if (t.startsWith('==')) out += span('t-hi', t);
      else if (t.startsWith('[^')) out += span('t-key', t);
      else if ((c === '[' || c === '!') && k > 0) out += span('t-link', t.slice(0, k + 1)) + span('t-url', t.slice(k + 1));
      else if (c === '[' || c === '!') out += span('t-link', t);
      else if (c === '*' || c === '_') out += span('t-i', t);
      else if (c === '$') out += span('t-math', t);
      else if (c === '<') out += span('t-tag', t);
      else out += span('t-url', t);
    }
    return out + esc(text.slice(last));
  }
  /* Colours one line. `st` is the state the line starts in: 0, 'fm' (front matter), 'm' (math block) or 'f' + the open fence. */
  function lineHL(text, st, i) {
    if (!hlOn) return [esc(text), 0];
    if (st === 'fm') {
      if (/^(---|\.\.\.)\s*$/.test(text)) return [span('t-meta', text), 0];
      const kv = /^([A-Za-z0-9_.-]+)(\s*:)(.*)$/.exec(text);
      return [kv ? span('t-key', kv[1]) + span('t-meta', kv[2]) + esc(kv[3]) : esc(text), 'fm'];
    }
    if (st === 'm') return [span('t-math', text), text.includes('$$') ? 0 : 'm'];
    if (st) {
      const fence = st.slice(1), t = text.trim();
      const closes = t.length >= fence.length && t.split(fence[0]).join('') === '';
      return closes ? [span('t-meta', text), 0] : [span('t-code', text), st];
    }
    if (i === 0 && /^---\s*$/.test(text)) return [span('t-meta', text), 'fm'];
    const f = /^\s{0,3}(`{3,}|~{3,})/.exec(text);
    if (f) return [span('t-meta', text), 'f' + f[1]];
    const tm = text.trim();
    if (tm.startsWith('$$')) return [span('t-math', text), tm.length > 2 && tm.slice(2).includes('$$') ? 0 : 'm'];
    const h = /^(#{1,6})(?=\s|$)/.exec(text);
    if (h) return [`<span class="t-h">${span('t-mark', h[1])}${inlineHL(text.slice(h[1].length))}</span>`, 0];
    if (/^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/.test(text)) return [span('t-mark', text), 0];
    let out = '', rest = text, m;
    if ((m = /^\s*(?:>\s?)+/.exec(rest))) {
      out += span('t-mark', m[0]); rest = rest.slice(m[0].length);
      if ((m = /^\[![A-Za-z]+\][+-]?/.exec(rest))) { out += span('t-key', m[0]); rest = rest.slice(m[0].length); }
    }
    if ((m = /^(\s*)([-*+]|\d+[.)])(\s+)(\[[ xX]\](?=\s|$))?/.exec(rest))) {
      out += m[1] + span('t-mark', m[2]) + m[3] + (m[4] ? span('t-key', m[4]) : ''); rest = rest.slice(m[0].length);
    } else if ((m = /^\[\^[^\]]+\]:/.exec(rest))) { out += span('t-key', m[0]); rest = rest.slice(m[0].length); }
    return [out + inlineHL(rest), 0];
  }
  /* Brings #hl in line with the textarea. Only the lines that changed are rebuilt; the lines after them are
     re-coloured only for as long as the state they start in differs (say, after opening a code fence). */
  function syncHL(force) {
    const lines = editor.value.split('\n');
    if (!force && lines[0] !== hlLines[0] && (/^---/.test(lines[0]) || /^---/.test(hlLines[0] || ''))) force = true;
    const old = force ? [] : hlLines, oldStates = force ? [0] : hlStates;
    if (force) hl.replaceChildren();
    let a = 0; const max = Math.min(lines.length, old.length);
    while (a < max && lines[a] === old[a]) a++;
    let bn = lines.length, bo = old.length;
    while (bn > a && bo > a && lines[bn - 1] === old[bo - 1]) { bn--; bo--; }
    if (a === bn && a === bo) return;
    if (bo > a) { const r = document.createRange(); r.setStartBefore(hl.children[a]); r.setEndAfter(hl.children[bo - 1]); r.deleteContents(); }
    const states = oldStates.slice(0, a + 1); let html = '';
    for (let i = a; i < bn; i++) { const [h, next] = lineHL(lines[i], states[i], i); html += `<div class="ln">${h}</div>`; states.push(next); }
    const after = hl.children[a] || null;
    if (html) { const t = document.createElement('template'); t.innerHTML = html; hl.insertBefore(t.content, after); }
    let i = bn, j = bo, el = after;
    while (i < lines.length && states[i] !== oldStates[j]) {
      const [h, next] = lineHL(lines[i], states[i], i); el.innerHTML = h; states.push(next); el = el.nextElementSibling; i++; j++;
    }
    for (let k = j + 1; k < oldStates.length; k++) states.push(oldStates[k]);
    hlLines = lines; hlStates = states;
  }
  function setEditorText(text) { editor.value = text; syncHL(); }
  function caretRect(idx) {                   // where a text position is on screen
    const v = editor.value, el = hl.children[countLines(v, idx)];
    if (!el) return hl.getBoundingClientRect();
    let off = idx - (v.lastIndexOf('\n', idx - 1) + 1), n;
    const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    while ((n = w.nextNode())) {
      if (off <= n.length) {
        const r = document.createRange(), atEnd = off === n.length;
        r.setStart(n, atEnd ? Math.max(0, off - 1) : off); r.setEnd(n, atEnd ? off : off + 1);
        const rects = r.getClientRects(), rc = rects[atEnd ? rects.length - 1 : 0];
        if (rc) { const x = atEnd ? rc.right : rc.left; return { left: x, right: x, top: rc.top, bottom: rc.bottom }; }
        break;
      }
      off -= n.length;
    }
    const b = el.getBoundingClientRect(), pad = parseFloat(getComputedStyle(hl).paddingLeft) || 0;
    return { left: b.left + pad, right: b.left + pad, top: b.top, bottom: b.bottom };
  }
  function revealCaret() {                    // keep the caret inside the visible part of the source view
    if (mode === 'read') return;
    const r = caretRect(editor.selectionStart), box = scroller.getBoundingClientRect();
    if (r.top < box.top + 12) scroller.scrollTop -= box.top + 40 - r.top;
    else if (r.bottom > box.bottom - 12) scroller.scrollTop += r.bottom - box.bottom + 60;
  }
  function lineStart(line) {
    const v = editor.value; let idx = 0;
    for (let n = 0; n < line; n++) { const j = v.indexOf('\n', idx); if (j < 0) break; idx = j + 1; }
    return idx;
  }
  function placeCaretAtLine(line) {
    const idx = lineStart(line), el = hl.children[Math.min(line, hl.children.length - 1)];
    editor.setSelectionRange(idx, idx);
    scroller.scrollTop = Math.max(0, (el ? el.offsetTop : 0) - 70);
    updateStatus();
  }

  // ---------- modes ----------
  function setMode(m, atLine) {
    if (m !== 'read' && m !== 'split' && m !== 'edit') return;
    if ((m !== 'read' && !canEdit) || m === mode) return;
    const line = atLine !== undefined ? atLine : (previewVisible() ? previewLine() : caretLine());
    flushRender();
    ensureEditor();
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
  function ensureEditor() { if (!editorLoaded) { editorLoaded = true; setEditorText(savedText); } }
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
      const at = editor.selectionStart;
      setEditorText(savedText);
      editor.setSelectionRange(Math.min(at, savedText.length), Math.min(at, savedText.length));
    }
    hideBanner(); setDirty(false); renderDoc(savedText); updateStatus();
  }
  function save() {
    if (!canEdit || (!dirty && !untitled)) return;
    ensureEditor();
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

  // ---------- tables ----------
  const SEP_ROW = /^\s*\|?\s*:?-{1,}:?\s*(\|\s*:?-{1,}:?\s*)*\|?\s*$/;
  function splitRow(line) {                   // "| a | b |" -> ["a", "b"]; "\|" stays inside its cell
    let t = line.trim(); if (t.startsWith('|')) t = t.slice(1); if (/(^|[^\\])\|$/.test(t)) t = t.slice(0, -1);
    const cells = []; let cur = '';
    for (let i = 0; i < t.length; i++) {
      if (t[i] === '\\' && t[i + 1] === '|') { cur += '\\|'; i++; }
      else if (t[i] === '|') { cells.push(cur.trim()); cur = ''; }
      else cur += t[i];
    }
    cells.push(cur.trim());
    return cells;
  }
  function tableAt(pos) {                     // the table the caret is in: {start, end, rows, row, col} or null
    const v = editor.value, isRow = l => /^\s*\|/.test(l);
    let a = v.lastIndexOf('\n', pos - 1) + 1, b = v.indexOf('\n', pos); if (b < 0) b = v.length;
    if (!isRow(v.slice(a, b))) return null;
    const caretLineStart = a;
    while (a > 0) { const p = v.lastIndexOf('\n', a - 2) + 1; if (!isRow(v.slice(p, a - 1))) break; a = p; }
    while (b < v.length) { let n = v.indexOf('\n', b + 1); if (n < 0) n = v.length; if (!isRow(v.slice(b + 1, n))) break; b = n; }
    const lines = v.slice(a, b).split('\n');
    if (lines.length < 2 || !SEP_ROW.test(lines[1]) || !lines[1].includes('-')) return null;
    const row = countLines(v.slice(a, caretLineStart + 1), undefined);
    const before = v.slice(caretLineStart, pos), col = Math.max(0, splitRow(before + '|x').length - 2 + (/^\s*\|/.test(before) ? 0 : 1));
    return { start: a, end: b, rows: lines.map(splitRow), row, col, indent: /^\s*/.exec(lines[0])[0] };
  }
  function formatTable(t) {                   // pad every column to its widest cell; returns {text, cellAt(row, col) -> [from, to]}
    const cols = Math.max(...t.rows.map(r => r.length)), align = [], width = [];
    for (let c = 0; c < cols; c++) {
      const sep = t.rows[1][c] || '---';
      align[c] = sep.startsWith(':') && sep.endsWith(':') ? 'c' : sep.endsWith(':') ? 'r' : sep.startsWith(':') ? 'l' : '';
      width[c] = Math.max(3, ...t.rows.map((r, i) => i === 1 ? 3 : (r[c] || '').length));
    }
    const spots = [], out = [];
    t.rows.forEach((r, i) => {
      let line = t.indent + '|'; const at = [];
      for (let c = 0; c < cols; c++) {
        let cell = r[c] || '';
        if (i === 1) cell = (align[c] === 'c' || align[c] === 'l' ? ':' : '-') + '-'.repeat(width[c] - 2) + (align[c] === 'c' || align[c] === 'r' ? ':' : '-');
        const pad = width[c] - cell.length, left = i !== 1 && align[c] === 'r' ? pad : i !== 1 && align[c] === 'c' ? pad >> 1 : 0;
        at.push([line.length + 1 + left, line.length + 1 + left + cell.length]);
        line += ' ' + ' '.repeat(left) + cell + ' '.repeat(pad - left) + ' |';
      }
      spots.push(at); out.push(line);
    });
    const offs = []; let o = 0; for (const l of out) { offs.push(o); o += l.length + 1; }
    return { text: out.join('\n'), cols, cellAt: (row, col) => spots[row][col].map(x => t.start + offs[row] + x) };
  }
  function tableKey(e) {                      // Tab / Shift+Tab move between cells, Enter adds a row; true when handled
    if (editor.selectionStart !== editor.selectionEnd && !tableAt(editor.selectionEnd)) return false;
    const t = tableAt(editor.selectionStart); if (!t) return false;
    e.preventDefault();
    let row = t.row, col = t.col;
    const cols = Math.max(...t.rows.map(r => r.length)), blank = () => Array(cols).fill('');
    if (e.key === 'Enter') {
      if (row >= 2 && t.rows[row].every(c => !c) ) {                   // Enter on an empty row: drop it and leave the table
        t.rows.splice(row, 1); const f = formatTable(t); edit(t.start, t.end, f.text + '\n', t.start + f.text.length + 1); return true;
      }
      row = Math.max(row, 1) + 1; t.rows.splice(row, 0, blank()); col = 0;
    } else if (e.shiftKey) {
      col--; if (col < 0) { row--; if (row === 1) row = 0; col = cols - 1; }
      if (row < 0) { row = 0; col = 0; }
    } else {
      col++; if (col >= cols) { row++; if (row === 1) row = 2; col = 0; }
      if (row >= t.rows.length) t.rows.push(blank());
    }
    const f = formatTable(t), [from, to] = f.cellAt(row, Math.min(col, f.cols - 1));
    edit(t.start, t.end, f.text, from, to);
    return true;
  }

  // ---------- brackets and quotes ----------
  const PAIRS = { '(': ')', '[': ']', '{': '}', '"': '"', '`': '`' }, WRAPS = Object.assign({ '*': '*' }, PAIRS);
  function pairKey(e) {                       // true when the key was handled
    if (settings.autoPair === false || e.metaKey || e.ctrlKey || e.altKey) return false;
    const v = editor.value, s = editor.selectionStart, en = editor.selectionEnd, k = e.key;
    if (k === 'Backspace') {
      if (s === en && s > 0 && PAIRS[v[s - 1]] && PAIRS[v[s - 1]] === v[s]) { e.preventDefault(); edit(s - 1, s + 1, ''); return true; }
      return false;
    }
    if (k.length !== 1) return false;
    if (s !== en) {
      if (!WRAPS[k]) return false;
      e.preventDefault(); edit(s, en, k + v.slice(s, en) + WRAPS[k], s + 1, en + 1); return true;
    }
    if ((k === ')' || k === ']' || k === '}' || k === '"' || k === '`') && v[s] === k) { e.preventDefault(); editor.setSelectionRange(s + 1, s + 1); return true; }   // type over the closer
    if (!PAIRS[k]) return false;
    const next = v[s] || '', prev = v[s - 1] || '';
    if (/[\p{L}\p{N}]/u.test(next)) return false;
    if ((k === '"' || k === '`') && (/[\p{L}\p{N}]/u.test(prev) || prev === k)) return false;
    e.preventDefault(); edit(s, s, k + PAIRS[k], s + 1); return true;
  }

  // ---------- pasting text ----------
  function pasteText(e) {                     // true when the paste was handled here
    const dt = e.clipboardData; if (!dt) return false;
    const text = dt.getData('text/plain') || '', html = dt.getData('text/html') || '';
    const s = editor.selectionStart, en = editor.selectionEnd, sel = editor.value.slice(s, en);
    if (s !== en && /^(https?:\/\/|mailto:)\S+$/.test(text.trim()) && !/^(https?:\/\/|mailto:)\S+$/.test(sel.trim()) && !sel.includes('\n')) {
      e.preventDefault(); edit(s, en, `[${sel}](${text.trim()})`); return true;        // a URL pasted onto text makes a link
    }
    if (settings.pasteMarkdown !== false && html && MDVConvert.isRich(html)) {
      const md = MDVConvert.htmlToMarkdown(html);
      if (md && md !== text.trim()) { e.preventDefault(); edit(s, en, md); return true; }
    }
    return false;
  }

  // ---------- task boxes in the preview ----------
  const TASK_RE = /^(\s*(?:>\s?)*(?:[-*+]|\d+[.)])\s+\[)([ xX])(\](?:\s|$))/;
  function toggleTask(box) {                  // tick a box in the preview -> flip the matching "[ ]" in the source
    if (!canEdit) return;
    if (renderTimer !== null) {               // the preview is a moment behind the source: catch up, then find the same box again
      const at = Array.from(content.querySelectorAll('input[type=checkbox]')).indexOf(box);
      flushRender();
      box = content.querySelectorAll('input[type=checkbox]')[at];
      if (!box) return;
      box.checked = !box.checked;
    }
    const block = box.closest('[data-line]');
    if (!block) return;
    const k = Array.from(block.querySelectorAll('input[type=checkbox]')).indexOf(box);
    const next = blocks[blockFor(+block.dataset.line) + 1], stop = next ? next.line : Infinity;
    ensureEditor();
    const v = editor.value, wasClean = !dirty;
    let line = +block.dataset.line, idx = lineStart(line), n = -1;
    while (line < stop && idx <= v.length) {
      let le = v.indexOf('\n', idx); if (le < 0) le = v.length;
      const m = TASK_RE.exec(v.slice(idx, le));
      if (m && ++n === k) {
        const at = idx + m[1].length, ch = m[2] === ' ' ? 'x' : ' ';
        if (mode === 'read') { editor.setRangeText(ch, at, at + 1, 'preserve'); editor.dispatchEvent(new Event('input', { bubbles: true })); }
        else { const a = editor.selectionStart, b = editor.selectionEnd; edit(at, at + 1, ch, a, b); }
        if (wasClean && mode === 'read' && !untitled) save();      // a tick while reading is saved straight away
        return;
      }
      if (le >= v.length) break;
      idx = le + 1; line++;
    }
  }

  // ---------- pasted and dropped images ----------
  let imageSeq = 0;
  function insertImage(file) {
    if (!canEdit) return;
    if (untitled) { showBanner('Save this file before adding images, so they have a folder to go in.', [['Dismiss', hideBanner]]); return; }
    if (file.size > 25 * 1024 * 1024) { showBanner('That image is larger than 25 MB.', [['Dismiss', hideBanner]], true); return; }
    const reader = new FileReader();
    reader.onload = () => post('image', { id: ++imageSeq, name: file.name || '', mime: file.type || '', data: String(reader.result).split(',')[1] || '' });
    reader.readAsDataURL(file);
  }
  const imageFiles = dt => Array.from((dt && dt.files) || []).filter(f => /^image\//.test(f.type));
  editor.addEventListener('paste', e => { const files = imageFiles(e.clipboardData); if (files.length) { e.preventDefault(); files.forEach(insertImage); } else pasteText(e); });
  editor.addEventListener('dragover', e => { if (e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files')) e.preventDefault(); });
  editor.addEventListener('drop', e => { const files = imageFiles(e.dataTransfer); if (files.length) { e.preventDefault(); editor.focus({ preventScroll: true }); files.forEach(insertImage); } });

  // ---------- [[wikilink]] completion ----------
  const complete = $('complete');
  let notes = null, notesAt = 0, compItems = [], compSel = 0, compStart = -1;
  function closeComplete() { if (!complete.hidden) { complete.hidden = true; compItems = []; } }
  function updateComplete() {
    if (mode === 'read' || untitled || editor.selectionStart !== editor.selectionEnd) { closeComplete(); return; }
    const s = editor.selectionStart, v = editor.value, m = /\[\[([^\[\]|#\n]*)$/.exec(v.slice(v.lastIndexOf('\n', s - 1) + 1, s));
    if (!m) { closeComplete(); return; }
    if (Date.now() - notesAt > 15000) { notesAt = Date.now(); post('notes', {}); }
    if (!notes) return;
    const q = m[1].toLowerCase(), starts = [], has = [];
    for (const note of notes) {
      const name = note.name, l = name.toLowerCase();
      if (l.startsWith(q)) { starts.push(name); if (starts.length >= 8) break; } else if (q && has.length < 8 && l.includes(q)) has.push(name);
    }
    compItems = starts.concat(has).slice(0, 8); compStart = s - m[1].length;
    if (!compItems.length) { closeComplete(); return; }
    if (complete.hidden) compSel = 0;
    compSel = Math.min(compSel, compItems.length - 1);
    complete.replaceChildren(...compItems.map((name, i) => {
      const li = document.createElement('li'); li.textContent = name; li.setAttribute('role', 'option'); li.dataset.i = i; if (i === compSel) li.className = 'on'; return li;
    }));
    complete.hidden = false;
    const r = caretRect(s), h = complete.offsetHeight, w = complete.offsetWidth;
    complete.style.left = Math.max(6, Math.min(r.left, window.innerWidth - w - 6)) + 'px';
    complete.style.top = (r.bottom + h + 10 > window.innerHeight ? Math.max(6, r.top - h - 4) : r.bottom + 4) + 'px';
  }
  function acceptComplete() {
    const name = compItems[compSel], s = editor.selectionStart; if (name === undefined) return;
    const closed = editor.value.slice(s, s + 2) === ']]';
    closeComplete();
    edit(compStart, s, name + (closed ? '' : ']]'), compStart + name.length + 2);
  }
  function completeKey(e) {                   // true when the key was used by the list
    if (complete.hidden) return false;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { compSel = (compSel + (e.key === 'ArrowDown' ? 1 : compItems.length - 1)) % compItems.length; updateComplete(); }
    else if (e.key === 'Enter' || e.key === 'Tab') acceptComplete();
    else if (e.key === 'Escape') closeComplete();
    else return false;
    e.preventDefault(); return true;
  }
  complete.addEventListener('mousedown', e => { const li = e.target.closest('li'); e.preventDefault(); if (li) { compSel = +li.dataset.i; acceptComplete(); } });
  editor.addEventListener('blur', closeComplete);
  scroller.addEventListener('scroll', closeComplete, { passive: true });

  // ---------- settings ----------
  const settingsBox = $('settings');
  let settings = {};
  function applySettings(next) {
    Object.assign(settings, next || {});
    document.documentElement.style.setProperty('--ed-size', (Math.min(28, Math.max(10, +settings.editorFontSize || 14))) + 'px');
    editor.spellcheck = settings.spellcheck !== false;
    const on = settings.highlight !== false;
    if (on !== hlOn) { hlOn = on; if (editorLoaded) syncHL(true); }
    settingsBox.querySelectorAll('[data-set]').forEach(el => {
      const v = settings[el.dataset.set];
      if (el.type === 'checkbox') el.checked = v !== false; else if (document.activeElement !== el) el.value = v === undefined || v === null ? '' : String(v);
    });
    $('set-version').textContent = settings.version ? 'mdview ' + settings.version : '';
    settingsBox.querySelector('[data-action="makeDefault"]').hidden = settings.canMakeDefault === false;
  }
  function openSettings() { closeMenu(); settingsBox.hidden = false; const first = settingsBox.querySelector('select'); if (first) first.focus(); }
  function closeSettings() { settingsBox.hidden = true; if (mode !== 'read') editor.focus({ preventScroll: true }); }
  settingsBox.addEventListener('change', e => {
    const el = e.target.closest('[data-set]'); if (!el) return;
    const value = el.type === 'checkbox' ? el.checked : el.dataset.kind === 'number' ? +el.value : el.value.trim();
    applySettings({ [el.dataset.set]: value });
    post('setting', { key: el.dataset.set, value });
  });
  settingsBox.addEventListener('click', e => {
    if (e.target === settingsBox || e.target.id === 'set-done') { closeSettings(); return; }
    const b = e.target.closest('button[data-action]'); if (b) post('action', { name: b.dataset.action });
  });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && !settingsBox.hidden) { e.stopPropagation(); closeSettings(); } }, true);

  // ---------- quick open ----------
  const palette = $('palette'), palInput = $('pal-input'), palList = $('pal-list');
  let palItems = [], palSel = 0;
  function score(name, q) {                   // higher is better, -1 is no match: prefix, word start, substring, then letters in order
    const l = name.toLowerCase();
    if (!q) return 0;
    if (l.startsWith(q)) return 1000 - l.length;
    const i = l.indexOf(q);
    if (i >= 0) return (/[\s\-_/.]/.test(l[i - 1]) ? 700 : 500) - i;
    let at = -1; for (const ch of q) { at = l.indexOf(ch, at + 1); if (at < 0) return -1; }
    return 100 - l.length;
  }
  function renderPalette() {
    const q = palInput.value.trim().toLowerCase();
    palItems = (notes || []).map(n => ({ n, s: score(n.name, q) })).filter(x => x.s >= 0).sort((a, b) => b.s - a.s || a.n.name.localeCompare(b.n.name)).slice(0, 40).map(x => x.n);
    palSel = Math.min(palSel, Math.max(0, palItems.length - 1));
    if (!palItems.length) { const li = document.createElement('li'); li.className = 'empty'; li.textContent = notes ? 'No matching notes' : 'Looking for notes…'; palList.replaceChildren(li); return; }
    palList.replaceChildren(...palItems.map((n, i) => {
      const li = document.createElement('li'), b = document.createElement('b'), d = document.createElement('span');
      b.textContent = n.name; d.textContent = n.dir || ''; li.append(b, d); li.dataset.i = i; li.setAttribute('role', 'option'); if (i === palSel) li.className = 'on';
      return li;
    }));
    const on = palList.querySelector('.on'); if (on) on.scrollIntoView({ block: 'nearest' });
  }
  function openPalette() {
    if (document.body.classList.contains('start') && !notes) notes = [];
    closeMenu(); notesAt = Date.now(); post('notes', {});
    palette.hidden = false; palInput.value = ''; palSel = 0; renderPalette(); palInput.focus();
  }
  function closePalette() { palette.hidden = true; if (mode !== 'read') editor.focus({ preventScroll: true }); }
  function pickPalette(newWindow) { const n = palItems[palSel]; if (!n) return; closePalette(); post('open', { path: n.path, newWindow: !!newWindow }); }
  palInput.addEventListener('input', () => { palSel = 0; renderPalette(); });
  palInput.addEventListener('keydown', e => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); if (palItems.length) { palSel = (palSel + (e.key === 'ArrowDown' ? 1 : palItems.length - 1)) % palItems.length; renderPalette(); } }
    else if (e.key === 'Enter') { e.preventDefault(); pickPalette(e.metaKey || e.ctrlKey); }
    else if (e.key === 'Escape') { e.preventDefault(); closePalette(); }
  });
  palette.addEventListener('click', e => { const li = e.target.closest('li[data-i]'); if (li) { palSel = +li.dataset.i; pickPalette(e.metaKey || e.ctrlKey); } else if (e.target === palette) closePalette(); });

  // ---------- version history ----------
  const historyBox = $('history'), histList = $('hist-list');
  const closeHistory = () => { historyBox.hidden = true; };
  function openHistory() {
    if (untitled || !canEdit) return;
    closeMenu(); historyBox.hidden = false;
    const li = document.createElement('li'); li.className = 'empty'; li.textContent = 'Loading…'; histList.replaceChildren(li);
    post('history', {});
  }
  function showHistory(items) {
    if (!items || !items.length) { const li = document.createElement('li'); li.className = 'empty'; li.textContent = 'No earlier versions yet. One is kept each time you save.'; histList.replaceChildren(li); return; }
    histList.replaceChildren(...items.map(v => {
      const li = document.createElement('li'), b = document.createElement('b'), d = document.createElement('span');
      b.textContent = new Date(v.time).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }); d.textContent = `${Number(v.size).toLocaleString()} characters`;
      li.append(b, d); li.dataset.id = v.id; return li;
    }));
  }
  histList.addEventListener('click', e => { const li = e.target.closest('li[data-id]'); if (li) { closeHistory(); post('historyGet', { id: li.dataset.id }); } });
  historyBox.addEventListener('click', e => { if (e.target === historyBox) closeHistory(); });
  $('lightbox').addEventListener('click', () => { $('lightbox').hidden = true; });
  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape') return;
    if (!$('lightbox').hidden) { $('lightbox').hidden = true; e.stopPropagation(); }
    else if (!historyBox.hidden) { closeHistory(); e.stopPropagation(); }
  }, true);

  // ---------- copy and export ----------
  function cleanHTML() {                      // the rendered document (or the selection inside it) as plain, class-free-ish HTML
    flushRender();
    const sel = window.getSelection(); let node;
    if (sel.rangeCount && !sel.isCollapsed && content.contains(sel.anchorNode) && content.contains(sel.focusNode)) { node = document.createElement('div'); node.appendChild(sel.getRangeAt(0).cloneContents()); }
    else node = content.cloneNode(true);
    node.querySelectorAll('button.copy, a.anchor, .lang, details.frontmatter, mark.hit').forEach(x => x.tagName === 'MARK' ? x.replaceWith(x.textContent) : x.remove());
    node.querySelectorAll('.katex-html').forEach(x => x.remove());
    node.querySelectorAll('[data-line]').forEach(x => x.removeAttribute('data-line'));
    node.querySelectorAll('img').forEach(i => { i.setAttribute('src', i.src); });
    return { html: node.innerHTML, text: node.innerText || node.textContent || '' };
  }
  function copyRich() {
    const { html, text } = cleanHTML(); let done = false;
    const put = e => { e.clipboardData.setData('text/html', html); e.clipboardData.setData('text/plain', text); e.preventDefault(); done = true; };
    document.addEventListener('copy', put, true);
    try { document.execCommand('copy'); } catch (e) { } finally { document.removeEventListener('copy', put, true); }
    if (!done) post('copyRich', { html, text });                       // the page could not reach the clipboard itself
  }
  function exportDOCX() {
    if (!MDVConvert) return;
    flushRender();
    MDVConvert.docx(content, document.title).then(bytes => {
      let bin = ''; for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
      post('saveFile', { name: fileName.replace(/\.[^.]+$/, '') + '.docx', data: btoa(bin) });
    }, err => showBanner('Could not build the Word file: ' + (err && err.message || err), [['Dismiss', hideBanner]], true));
  }
  function command(name) {                    // actions the page does itself; everything else goes to the app
    switch (name) {
      case 'settings': openSettings(); break;
      case 'quickOpen': openPalette(); break;
      case 'history': openHistory(); break;
      case 'copyRich': copyRich(); break;
      case 'copyHTML': post('copy', { text: cleanHTML().html }); break;
      case 'exportDOCX': exportDOCX(); break;
      default: post('action', { name });
    }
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
    statusIdx = editor.selectionStart; updateStatus(); revealCaret(); updateComplete();
    if (mode === 'split' && renderTimer === null) { lastCaretSync = Date.now(); scrollPreviewToLine(caretLine(), false); }
  }
  editor.addEventListener('input', () => {
    syncHL(); setDirty(editor.value !== savedText); scheduleRender();
    statusIdx = editor.selectionStart; lastCaretSync = Date.now(); updateStatus();
    if (mode !== 'read') { revealCaret(); updateComplete(); }
  });
  editor.addEventListener('scroll', () => { editor.scrollTop = 0; editor.scrollLeft = 0; });      // the textarea itself never scrolls; #scroller does
  editor.addEventListener('keydown', e => {
    if (e.isComposing || completeKey(e)) return;
    const plain = !e.metaKey && !e.ctrlKey && !e.altKey;
    if (plain && (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) && tableKey(e)) return;
    if (e.key === 'Enter' && !e.shiftKey && plain) onEnter(e);
    else if (e.key === 'Tab' && plain) onTab(e);
    else pairKey(e);
  });
  editor.addEventListener('keyup', caretMoved);
  editor.addEventListener('mouseup', () => setTimeout(caretMoved, 0));
  document.addEventListener('selectionchange', () => { if (document.activeElement === editor) caretMoved(); });
  scroller.addEventListener('scroll', () => { // free scrolling: keep the preview roughly alongside
    if (mode !== 'split' || narrow() || Date.now() - lastCaretSync < 250) return;
    const max = scroller.scrollHeight - scroller.clientHeight; if (max <= 0) return;
    const docMax = document.documentElement.scrollHeight - window.innerHeight;
    window.scrollTo(0, Math.round(scroller.scrollTop / max * docMax));
  }, { passive: true });
  document.addEventListener('keydown', e => {
    const cmd = isMac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
    if (!cmd || e.altKey) return;
    const k = e.key.toLowerCase();
    if (k === ',' && !e.shiftKey) { e.preventDefault(); if (settingsBox.hidden) openSettings(); else closeSettings(); return; }
    if (k === 't' && !e.shiftKey) { e.preventDefault(); if (palette.hidden) openPalette(); else closePalette(); return; }
    if ((k === '[' || k === ']') && !e.shiftKey) { e.preventDefault(); post('action', { name: k === '[' ? 'back' : 'forward' }); return; }
    if (document.body.classList.contains('start') || !settingsBox.hidden) return;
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
  menu.addEventListener('click', e => { const b = e.target.closest('button[data-action]'); if (!b) return; closeMenu(); command(b.dataset.action); });
  $('tb-back').addEventListener('click', () => post('action', { name: 'back' }));
  $('tb-fwd').addEventListener('click', () => post('action', { name: 'forward' }));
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
      applySettings(extra.settings);
      if (md === null || md === undefined) { this.start(extra.recents || []); first = false; return; }
      untitled = !!extra.untitled;
      fileName = extra.name || (untitled ? 'Untitled' : document.title);
      $('tb-name').textContent = fileName; $('tb-name').title = extra.path || fileName;
      canEdit = extra.canEdit !== false && !document.body.classList.contains('nochrome');
      document.body.classList.toggle('readonly', !canEdit);
      if (extra.editLayout === 'edit' || extra.editLayout === 'split') editLayout = extra.editLayout;
      $('tb-toc').classList.toggle('on', document.body.classList.contains('toc-open'));
      $('tb-back').hidden = $('tb-fwd').hidden = !(extra.canBack || extra.canForward);
      $('tb-back').disabled = !extra.canBack; $('tb-fwd').disabled = !extra.canForward;
      if (document.body.classList.contains('toc-open') && !untitled) post('backlinks', {});
      document.querySelector('.seg button[data-mode="read"]').classList.add('on');
      loadDisk(md);
      first = false;
      const startMode = extra.startMode || (settings.defaultMode === 'split' || settings.defaultMode === 'edit' ? settings.defaultMode : '');
      if (startMode && canEdit) setMode(startMode === 'edit' || startMode === 'split' ? startMode : editLayout);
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
    applySettings,
    openSettings,
    insertImage,
    imageSaved(id, path, error) {            // the host stored a pasted image; put the link where the caret is
      if (error || !path) { showBanner('Could not add the image' + (error ? ': ' + error : '.'), [['Dismiss', hideBanner]], true); return; }
      if (mode === 'read') setMode(editLayout);
      const link = `![](${encodeURI(path).replace(/\(/g, '%28').replace(/\)/g, '%29')})`;
      edit(editor.selectionStart, editor.selectionEnd, link);
    },
    setNotes(list) {                          // [{name, dir, path}] (plain names are accepted too)
      notes = (Array.isArray(list) ? list : []).map(n => typeof n === 'string' ? { name: n, dir: '', path: '' } : n);
      updateComplete(); if (!palette.hidden) renderPalette();
    },
    setBacklinks(list) {                      // notes that link to this one: [{name, path, text}]
      const box = $('backlinks'); box.replaceChildren();
      if (!Array.isArray(list) || !list.length) return;
      const h6 = document.createElement('h6'); h6.textContent = 'Linked from'; const ul = document.createElement('ul');
      for (const b of list) {
        const li = document.createElement('li'), a = document.createElement('a'), sm = document.createElement('small');
        a.href = '#'; a.dataset.path = b.path; a.textContent = b.name; a.title = b.text || b.name; sm.textContent = b.text || ''; a.appendChild(sm); li.appendChild(a); ul.appendChild(li);
      }
      box.append(h6, ul);
    },
    setHistory: showHistory,
    historyText(id, text) {                   // an earlier version, loaded as an unsaved edit so it can be looked at, kept or undone
      if (typeof text !== 'string') { showBanner('That version could not be read.', [['Dismiss', hideBanner]], true); return; }
      if (mode === 'read') setMode(editLayout);
      edit(0, editor.value.length, norm(text), 0);
      showBanner('This is an earlier version. Save to keep it, or undo to go back.', [['OK', hideBanner]]);
    },
    command,
    updateReady(version) {                    // downloaded and checked; switching needs a restart
      showBanner(`mdview ${version} is ready to install.`, [
        ['Restart to update', () => { post('action', { name: 'installUpdate' }); hideBanner(); }],
        ['See what’s new', () => post('action', { name: 'openRelease' })],
        ['Later', hideBanner]
      ]);
    },
    updateAvailable(version) {
      showBanner(`mdview ${version} is available.`, [
        ['Update now', () => { post('action', { name: 'downloadUpdate' }); hideBanner(); }],
        ['See what’s new', () => post('action', { name: 'openRelease' })],
        ['Skip this version', () => { post('action', { name: 'skipUpdate' }); hideBanner(); }],
        ['Later', hideBanner]
      ]);
    },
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
    toggleTOC() { const open = document.body.classList.toggle('toc-open'); $('tb-toc').classList.toggle('on', open); post('toc', { open }); if (open) { spy(); if (!untitled) post('backlinks', {}); } return open; },
    find: openFind,
    findNext() { if (findbar.hidden) openFind(); else go(1); },
    findPrev() { if (findbar.hidden) openFind(); else go(-1); },
    exportData() {
      flushRender();
      const clone = content.cloneNode(true);
      clone.querySelectorAll('mark.hit').forEach(m => m.replaceWith(document.createTextNode(m.textContent)));
      clone.querySelectorAll('button.copy').forEach(b => b.remove());
      clone.querySelectorAll('[data-line]').forEach(el => el.removeAttribute('data-line'));
      clone.querySelectorAll('input[type=checkbox]').forEach(b => b.setAttribute('disabled', ''));
      return { html: clone.innerHTML, title: document.title, math: !!clone.querySelector('.katex'), dark: isDark() };
    }
  };
})();
