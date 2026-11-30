/* MDView converters. Pure functions with no page state, used by app.js:
     MDVConvert.htmlToMarkdown(html)      rich text from the clipboard -> Markdown
     MDVConvert.docx(root, title)         the rendered document -> a .docx file (Promise<Uint8Array>) */
(function () {
  'use strict';

  // ---------------------------------------------------------------- HTML -> Markdown
  const BLOCK = new Set(['p', 'div', 'section', 'article', 'header', 'footer', 'main', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'li',
    'blockquote', 'pre', 'table', 'hr', 'figure', 'figcaption', 'dl', 'dt', 'dd']);
  const SKIP = new Set(['script', 'style', 'head', 'meta', 'link', 'title', 'noscript', 'template', 'svg', 'button', 'select', 'textarea']);
  const squeeze = s => s.replace(/[ \t\r\n ]+/g, ' ');
  const escMd = s => s.replace(/([\\`*_\[\]])/g, '\\$1');

  function styleOf(el) {
    const st = (el.getAttribute('style') || '').toLowerCase(), w = /font-weight:\s*([a-z0-9]+)/.exec(st);
    return {
      bold: w ? (w[1] === 'bold' || w[1] === 'bolder' || +w[1] >= 600) : null,
      italic: /font-style:\s*italic/.test(st), strike: /text-decoration[^;]*line-through/.test(st), mono: /font-family:[^;]*(mono|courier|menlo|consolas)/.test(st)
    };
  }
  function wrapMark(text, mark) {              // keep surrounding spaces outside the markers
    const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(text);
    return m[2] ? m[1] + mark + m[2] + mark + m[3] : text;
  }
  function inlineMd(node) {
    let out = '';
    for (const n of node.childNodes) {
      if (n.nodeType === 3) { out += escMd(squeeze(n.nodeValue)); continue; }
      if (n.nodeType !== 1) continue;
      const tag = n.tagName.toLowerCase();
      if (SKIP.has(tag)) continue;
      if (tag === 'br') { out += '\n'; continue; }
      if (tag === 'img') { const src = n.getAttribute('src') || ''; if (/^https?:/i.test(src)) out += `![${escMd(n.getAttribute('alt') || '')}](${src})`; continue; }
      if (tag === 'input') { if (n.type === 'checkbox') out += n.checked ? '[x] ' : '[ ] '; continue; }
      if (tag === 'code' || tag === 'kbd' || tag === 'samp' || tag === 'tt') { const t = n.textContent; if (t) out += t.includes('`') ? '`` ' + t + ' ``' : '`' + t + '`'; continue; }
      let inner = inlineMd(n);
      const st = styleOf(n);
      if (tag === 'a') {
        const href = n.getAttribute('href') || '';
        out += /^(https?:|mailto:)/i.test(href) && inner.trim() ? `[${inner.trim()}](${href.replace(/\)/g, '%29')})` : inner;
        continue;
      }
      const bold = (tag === 'strong' || tag === 'b') ? st.bold !== false : st.bold === true;      // Google Docs wraps everything in <b style="font-weight:normal">
      if (st.mono && inner.trim() && !/[`\n]/.test(inner)) inner = wrapMark(n.textContent, '`');
      if (bold) inner = wrapMark(inner, '**');
      if (tag === 'em' || tag === 'i' || st.italic) inner = wrapMark(inner, '*');
      if (tag === 'del' || tag === 's' || tag === 'strike' || st.strike) inner = wrapMark(inner, '~~');
      if (tag === 'mark') inner = wrapMark(inner, '==');
      out += BLOCK.has(tag) ? '\n' + inner + '\n' : inner;
    }
    return out;
  }
  const tidyInline = s => s.replace(/[ \t]*\n[ \t]*/g, '\n').replace(/\n{2,}/g, '\n').replace(/ {2,}/g, ' ').trim();
  const indent = (text, pad) => text.split('\n').map((l, i) => (i && l ? pad : '') + l).join('\n');

  function listMd(list, depth) {
    const ordered = list.tagName.toLowerCase() === 'ol'; let n = +list.getAttribute('start') || 1; const items = [];
    for (const li of list.children) {
      if (li.tagName.toLowerCase() !== 'li') continue;
      const marker = ordered ? (n++) + '. ' : '- ';
      const body = blocksMd(li, depth + 1).trim() || '';
      items.push(marker + indent(body, ' '.repeat(marker.length)));
    }
    return items.join('\n');
  }
  function tableMd(table) {
    const rows = Array.from(table.querySelectorAll('tr')).map(tr => Array.from(tr.children).filter(c => /^t[dh]$/i.test(c.tagName))
      .map(c => tidyInline(inlineMd(c)).replace(/\n/g, ' ').replace(/\|/g, '\\|')));
    const width = Math.max(0, ...rows.map(r => r.length));
    if (!rows.length || !width) return '';
    const line = r => '| ' + Array.from({ length: width }, (_, i) => r[i] || '').join(' | ') + ' |';
    return [line(rows[0]), '| ' + Array(width).fill('---').join(' | ') + ' |', ...rows.slice(1).map(line)].join('\n');
  }
  function blocksMd(root, depth) {
    const parts = []; let run = null;
    const flush = () => { if (run) { const t = tidyInline(inlineMd(run)); if (t) parts.push(t); run = null; } };
    for (const n of Array.from(root.childNodes)) {
      const tag = n.nodeType === 1 ? n.tagName.toLowerCase() : '';
      if (n.nodeType === 1 && SKIP.has(tag)) continue;
      if (n.nodeType !== 1 || !BLOCK.has(tag)) {               // gather a run of inline content into one paragraph
        if (n.nodeType === 8) continue;
        if (!run) run = document.createElement('span');
        run.appendChild(n.cloneNode(true)); continue;
      }
      flush();
      if (/^h[1-6]$/.test(tag)) { const t = tidyInline(inlineMd(n)).replace(/\n/g, ' '); if (t) parts.push('#'.repeat(+tag[1]) + ' ' + t); }
      else if (tag === 'ul' || tag === 'ol') { const t = listMd(n, depth); if (t) parts.push(t); }
      else if (tag === 'blockquote') { const t = blocksMd(n, depth).trim(); if (t) parts.push(t.split('\n').map(l => l ? '> ' + l : '>').join('\n')); }
      else if (tag === 'pre') {
        const code = n.querySelector('code'), lang = (/language-([\w+#-]+)/.exec((code || n).className || '') || [])[1] || '';
        const t = (code || n).textContent.replace(/\n$/, ''); parts.push('```' + lang + '\n' + t + '\n```');
      }
      else if (tag === 'table') { const t = tableMd(n); if (t) parts.push(t); }
      else if (tag === 'hr') parts.push('---');
      else { const t = blocksMd(n, depth).trim(); if (t) parts.push(t); }
    }
    flush();
    return parts.join(depth > 0 && !parts.some(p => /\n\n/.test(p)) ? '\n' : '\n\n');
  }
  /* True when the HTML carries structure worth keeping (links, emphasis, headings, lists, tables), as opposed to
     plain text that an app merely wrapped in styled spans. */
  function isRich(html) {
    return /<(a\s[^>]*href|strong|em|h[1-6]|ul|ol|table|blockquote|img|del)\b/i.test(html) || /<(b|i)(\s[^>]*)?>/i.test(html) ||
      /font-weight:\s*(bold|[6-9]00)|font-style:\s*italic/i.test(html);
  }
  function htmlToMarkdown(html) {
    const doc = new DOMParser().parseFromString(String(html).replace(/<!--(Start|End)Fragment-->/g, ''), 'text/html');
    return blocksMd(doc.body, 0).replace(/\n{3,}/g, '\n\n').trim();
  }

  // ---------------------------------------------------------------- .docx
  const X = s => String(s).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f￾￿]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" ' +
    'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"';
  const MONO = '<w:rFonts w:ascii="Menlo" w:hAnsi="Menlo" w:cs="Menlo"/>';

  function crcTable() { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; }
  const CRC = crcTable();
  const crc32 = b => { let c = 0xffffffff; for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  function zip(files) {                        // stored (uncompressed) ZIP: [{name, data: Uint8Array}]
    const enc = new TextEncoder(), chunks = [], central = []; let offset = 0;
    const header = (sig, f, extra) => {
      const b = new Uint8Array(extra), v = new DataView(b.buffer);
      v.setUint32(0, sig, true); let p = 4;
      if (sig === 0x02014b50) { v.setUint16(p, 20, true); p += 2; }
      v.setUint16(p, 20, true); v.setUint16(p + 2, 0x0800, true); v.setUint16(p + 4, 0, true); v.setUint16(p + 6, 0, true); v.setUint16(p + 8, 0x21, true);
      v.setUint32(p + 10, f.crc, true); v.setUint32(p + 14, f.data.length, true); v.setUint32(p + 18, f.data.length, true); v.setUint16(p + 22, f.nameBytes.length, true);
      return { b, v, p: p + 24 };
    };
    for (const f of files) {
      f.nameBytes = enc.encode(f.name); f.crc = crc32(f.data); f.offset = offset;
      const h = header(0x04034b50, f, 30); h.v.setUint16(h.p, 0, true);
      chunks.push(h.b, f.nameBytes, f.data); offset += 30 + f.nameBytes.length + f.data.length;
    }
    const start = offset;
    for (const f of files) {
      const h = header(0x02014b50, f, 46); h.v.setUint32(h.p + 12, f.offset, true);
      central.push(h.b, f.nameBytes); offset += 46 + f.nameBytes.length;
    }
    const end = new Uint8Array(22), ev = new DataView(end.buffer);
    ev.setUint32(0, 0x06054b50, true); ev.setUint16(8, files.length, true); ev.setUint16(10, files.length, true);
    ev.setUint32(12, offset - start, true); ev.setUint32(16, start, true);
    const all = chunks.concat(central, [end]), out = new Uint8Array(all.reduce((n, c) => n + c.length, 0)); let at = 0;
    for (const c of all) { out.set(c, at); at += c.length; }
    return out;
  }

  /* Draws an <img> onto a canvas to get PNG bytes. Fails (returns null) for images the page is not allowed to read back. */
  function imageBytes(img) {
    try {
      if (!img.complete || !img.naturalWidth) return null;
      const scale = Math.min(1, 2000 / img.naturalWidth), c = document.createElement('canvas');
      c.width = Math.round(img.naturalWidth * scale); c.height = Math.round(img.naturalHeight * scale);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      const b64 = c.toDataURL('image/png').split(',')[1], bin = atob(b64), bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      return { bytes, w: img.width || c.width, h: img.height || c.height };
    } catch (e) { return null; }
  }

  async function docx(root, title) {
    const rels = [], media = [], numbered = []; let relId = 0, drawingId = 0;
    const rel = (type, target, external) => { const id = 'rId' + (++relId); rels.push(`<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Target="${X(target)}"${external ? ' TargetMode="External"' : ''}/>`); return id; };
    function run(text, f) {
      if (!text) return '';
      const p = (f.code ? MONO : '') + (f.b ? '<w:b/>' : '') + (f.i ? '<w:i/>' : '') + (f.s ? '<w:strike/>' : '') + (f.link ? '<w:color w:val="0B6BCB"/>' : '') +
        (f.code ? '<w:sz w:val="19"/>' : '') + (f.mark ? '<w:highlight w:val="yellow"/>' : '') + (f.link ? '<w:u w:val="single"/>' : '') + (f.sup ? '<w:vertAlign w:val="superscript"/>' : '');
      const body = text.split('\n').map((t, i) => (i ? '<w:br/>' : '') + (t ? `<w:t xml:space="preserve">${X(t)}</w:t>` : '')).join('');
      return `<w:r>${p ? `<w:rPr>${p}</w:rPr>` : ''}${body}</w:r>`;
    }
    function picture(img) {
      const data = imageBytes(img);
      if (!data) return run(`[image: ${img.getAttribute('alt') || img.getAttribute('src') || ''}]`, { i: true });
      const name = `image${media.length + 1}.png`; media.push({ name: 'word/media/' + name, data: data.bytes });
      const id = rel('image', 'media/' + name), k = Math.min(1, 576 / data.w), cx = Math.round(data.w * k * 9525), cy = Math.round(data.h * k * 9525), n = ++drawingId;
      return `<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/><wp:docPr id="${n}" name="Picture ${n}" descr="${X(img.getAttribute('alt') || '')}"/>` +
        `<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">` +
        `<pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="${n}" name="${name}"/><pic:cNvPicPr/></pic:nvPicPr>` +
        `<pic:blipFill><a:blip r:embed="${id}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm>` +
        `<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`;
    }
    function inline(node, f) {
      let out = '';
      for (const n of node.childNodes) {
        if (n.nodeType === 3) { out += run(f.pre ? n.nodeValue : squeeze(n.nodeValue), f); continue; }
        if (n.nodeType !== 1) continue;
        const tag = n.tagName.toLowerCase(), cl = n.classList;
        if (cl.contains('katex') || cl.contains('katex-display')) { const a = n.querySelector('annotation'); out += run(a ? a.textContent : n.textContent, Object.assign({}, f, { code: true })); continue; }
        if (tag === 'button' || cl.contains('anchor') || cl.contains('fn-back') || cl.contains('lang')) continue;
        if (tag === 'br') out += '<w:r><w:br/></w:r>';
        else if (tag === 'img') out += picture(n);
        else if (tag === 'input') out += n.type === 'checkbox' ? run(n.checked ? '☑ ' : '☐ ', f) : '';
        else if (tag === 'a' && /^(https?:|mailto:)/i.test(n.getAttribute('href') || '')) out += `<w:hyperlink r:id="${rel('hyperlink', n.getAttribute('href'), true)}">${inline(n, Object.assign({}, f, { link: true }))}</w:hyperlink>`;
        else out += inline(n, Object.assign({}, f, {
          b: f.b || tag === 'strong' || tag === 'b', i: f.i || tag === 'em' || tag === 'i', s: f.s || tag === 'del' || tag === 's',
          code: f.code || tag === 'code' || tag === 'kbd', sup: f.sup || tag === 'sup', mark: f.mark || tag === 'mark'
        }));
      }
      return out;
    }
    const para = (runs, props) => `<w:p>${props ? `<w:pPr>${props}</w:pPr>` : ''}${runs}</w:p>`;
    const codeLines = (text, props) => text.replace(/\n$/, '').split('\n').map(l => para(run(l || ' ', { code: true, pre: true }), '<w:pStyle w:val="Code"/>' + (props || ''))).join('');
    function table(el) {
      const border = ['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map(s => `<w:${s} w:val="single" w:sz="4" w:space="0" w:color="C8C8CE"/>`).join('');
      let out = `<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/><w:tblBorders>${border}</w:tblBorders><w:tblCellMar><w:left w:w="100" w:type="dxa"/><w:right w:w="100" w:type="dxa"/></w:tblCellMar></w:tblPr>`;
      for (const tr of el.querySelectorAll('tr')) {
        out += '<w:tr>';
        for (const c of tr.children) {
          const th = c.tagName.toLowerCase() === 'th';
          out += `<w:tc><w:tcPr><w:tcW w:w="0" w:type="auto"/>${th ? '<w:shd w:val="clear" w:color="auto" w:fill="F2F2F5"/>' : ''}</w:tcPr>${para(inline(c, { b: th }), '')}</w:tc>`;
        }
        out += '</w:tr>';
      }
      return out + '</w:tbl>' + para('', '');
    }
    function list(el, level, numId) {
      const ordered = el.tagName.toLowerCase() === 'ol';
      if (ordered && level === 0) { numId = 2 + numbered.length; numbered.push(numId); }
      const id = ordered ? numId || 2 : 1; let out = '';
      for (const li of el.children) {
        if (li.tagName.toLowerCase() !== 'li') continue;
        const head = li.cloneNode(true); head.querySelectorAll('ul, ol, .codeblock, pre, blockquote, table').forEach(x => x.remove());
        const num = `<w:numPr><w:ilvl w:val="${Math.min(level, 8)}"/><w:numId w:val="${id}"/></w:numPr>`;
        const paras = Array.from(head.children).filter(c => c.tagName.toLowerCase() === 'p');
        if (paras.length) paras.forEach((p, i) => { out += para(inline(p, {}), i ? `<w:ind w:left="${720 * (level + 1)}"/>` : num); });
        else out += para(inline(head, {}), num);
        for (const c of li.children) {
          const t = c.tagName.toLowerCase();
          if (t === 'ul' || t === 'ol') out += list(c, level + 1, t === 'ol' ? (ordered ? id : 2) : 1);
          else if (c.classList.contains('codeblock') || t === 'pre') out += codeLines((c.querySelector('code') || c).textContent, `<w:ind w:left="${720 * (level + 1)}"/>`);
          else if (t === 'blockquote') out += blocks(c, '<w:pStyle w:val="Quote"/>');
          else if (t === 'table') out += table(c);
        }
      }
      return out;
    }
    function blocks(node, props) {
      let out = '';
      for (const n of node.children) {
        const tag = n.tagName.toLowerCase(), cl = n.classList;
        if (/^h[1-6]$/.test(tag)) out += para(inline(n, {}), `<w:pStyle w:val="${cl.contains('fm-title') ? 'Title' : 'Heading' + tag[1]}"/>`);
        else if (tag === 'ul' || tag === 'ol') out += list(n, 0);
        else if (tag === 'table') out += table(n);
        else if (tag === 'blockquote') out += blocks(n, '<w:pStyle w:val="Quote"/>');
        else if (tag === 'hr') out += para('', '<w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="C8C8CE"/></w:pBdr>');
        else if (cl.contains('codeblock') || tag === 'pre') out += codeLines((n.querySelector('code') || n).textContent);
        else if (cl.contains('mermaid')) out += codeLines(n.dataset.code || n.textContent);
        else if (cl.contains('math-block')) out += para(run(n.dataset.code || n.textContent, { code: true }), '<w:jc w:val="center"/>');
        else if (cl.contains('callout')) {
          const t = n.querySelector('.callout-title'), b = n.querySelector('.callout-body');
          if (t) out += para(run(t.textContent, { b: true }), '<w:pStyle w:val="Quote"/>');
          if (b) out += blocks(b, '<w:pStyle w:val="Quote"/>');
        }
        else if (cl.contains('frontmatter')) continue;
        else if (cl.contains('chips')) out += para(run(Array.from(n.children).map(c => c.textContent).join('  '), { i: true }), '');
        else if (tag === 'div' || tag === 'section' || tag === 'details' || tag === 'figure') out += blocks(n, props);
        else out += para(inline(n, {}), props || '');
      }
      return out;
    }

    const body = blocks(root, '');
    const levels = (kind) => Array.from({ length: 9 }, (_, i) => `<w:lvl w:ilvl="${i}"><w:start w:val="1"/><w:numFmt w:val="${kind === 'bullet' ? 'bullet' : ['decimal', 'lowerLetter', 'lowerRoman'][i % 3]}"/>` +
      `<w:lvlText w:val="${kind === 'bullet' ? ['•', '◦', '▪'][i % 3] : '%' + (i + 1) + '.'}"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="${720 * (i + 1)}" w:hanging="360"/></w:pPr></w:lvl>`).join('');
    const restart = Array.from({ length: 9 }, (_, i) => `<w:lvlOverride w:ilvl="${i}"><w:startOverride w:val="1"/></w:lvlOverride>`).join('');
    const numbering = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:numbering ${NS}><w:abstractNum w:abstractNumId="0"><w:multiLevelType w:val="hybridMultilevel"/>${levels('bullet')}</w:abstractNum>` +
      `<w:abstractNum w:abstractNumId="1"><w:multiLevelType w:val="hybridMultilevel"/>${levels('number')}</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>` +
      [2].concat(numbered.filter(n => n !== 2)).map(n => `<w:num w:numId="${n}"><w:abstractNumId w:val="1"/>${restart}</w:num>`).join('') + '</w:numbering>';
    const heading = (n, size) => `<w:style w:type="paragraph" w:styleId="Heading${n}"><w:name w:val="heading ${n}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:pPr><w:keepNext/><w:spacing w:before="${n < 3 ? 320 : 240}" w:after="100"/><w:outlineLvl w:val="${n - 1}"/></w:pPr><w:rPr><w:b/><w:sz w:val="${size}"/></w:rPr></w:style>`;
    const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:styles ${NS}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Helvetica Neue" w:hAnsi="Helvetica Neue" w:cs="Helvetica Neue"/><w:sz w:val="22"/><w:lang w:val="en-US"/></w:rPr></w:rPrDefault>` +
      `<w:pPrDefault><w:pPr><w:spacing w:after="140" w:line="288" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>` +
      `<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>` +
      `<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:pPr><w:spacing w:after="200"/></w:pPr><w:rPr><w:b/><w:sz w:val="48"/></w:rPr></w:style>` +
      heading(1, 40) + heading(2, 32) + heading(3, 27) + heading(4, 24) + heading(5, 22) + heading(6, 22) +
      `<w:style w:type="paragraph" w:styleId="Quote"><w:name w:val="Quote"/><w:basedOn w:val="Normal"/><w:pPr><w:pBdr><w:left w:val="single" w:sz="18" w:space="10" w:color="C8C8CE"/></w:pBdr><w:ind w:left="360"/></w:pPr><w:rPr><w:color w:val="55555A"/></w:rPr></w:style>` +
      `<w:style w:type="paragraph" w:styleId="Code"><w:name w:val="Code"/><w:basedOn w:val="Normal"/><w:pPr><w:shd w:val="clear" w:color="auto" w:fill="F5F5F7"/><w:spacing w:after="0" w:line="260" w:lineRule="auto"/></w:pPr><w:rPr>${MONO}<w:sz w:val="19"/></w:rPr></w:style></w:styles>`;
    const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document ${NS}><w:body>${body}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr></w:body></w:document>`;
    const stylesId = rel('styles', 'styles.xml'), numId = rel('numbering', 'numbering.xml'); void stylesId; void numId;
    const enc = new TextEncoder(), file = (name, text) => ({ name, data: enc.encode(text) });
    const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
    return zip([
      file('[Content_Types].xml', `${head}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/>` +
        `<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>` +
        `<Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>`),
      file('_rels/.rels', `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>` +
        `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>`),
      file('docProps/core.xml', `${head}<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${X(title || '')}</dc:title></cp:coreProperties>`),
      file('word/document.xml', documentXml),
      file('word/styles.xml', styles),
      file('word/numbering.xml', numbering),
      file('word/_rels/document.xml.rels', `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels.join('')}</Relationships>`)
    ].concat(media));
  }

  window.MDVConvert = { htmlToMarkdown, isRich, docx };
})();
