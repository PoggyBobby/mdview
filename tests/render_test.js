/* Rendering, safety and vault checks, run inside the real page on a copy of samples/:
     MDVIEW_SNAPSHOT_JS="$(cat tests/render_test.js)" mdview --snapshot out.png copy-of-samples/Sample.md
   The result comes back on stderr as "page error: RENDER-TEST PASS" or "... FAIL <what>". */
(function () {
  const fails = [], c = document.getElementById('content');
  const report = m => webkit.messageHandlers.mdv.postMessage({ type: 'error', message: 'RENDER-TEST ' + m });
  const ok = (name, cond) => { if (!cond) fails.push(name); };
  const has = sel => !!c.querySelector(sel);
  const loads = src => new Promise(res => { const i = new Image(); i.onload = () => res(i.naturalWidth > 0); i.onerror = () => res(false); i.src = src; });
  const wait = ms => new Promise(res => setTimeout(res, ms));
  (async () => {
    try {
      // what the sample exercises
      ok('front matter title becomes the heading', c.querySelector('h1.fm-title') && c.querySelector('h1.fm-title').textContent === 'MDView feature tour');
      ok('tags become chips', c.querySelectorAll('.chip').length === 3);
      ok('front matter is tucked under Properties', has('details.frontmatter'));
      ok('headings get ids and anchors', has('h2[id] > a.anchor'));
      ok('tables', has('table th') && has('table td'));
      ok('task lists', c.querySelectorAll('li > input[type=checkbox]').length >= 2);
      ok('highlighted code', has('.codeblock code.hljs span[class^="hljs-"]'));
      ok('copy buttons on code', has('.codeblock > button.copy'));
      ok('footnotes', has('section.footnotes li') && has('sup.fn-ref a'));
      ok('math is rendered', has('.katex') && has('.math-block .katex-display'));
      ok('callouts', has('.callout .callout-title'));
      ok('wikilinks', has('a.wikilink'));
      ok('highlights and strikethrough', has('mark') && has('del'));
      ok('every block knows its source line', c.querySelectorAll(':scope > [data-line]').length > 10);
      await wait(1500);
      ok('mermaid diagram is drawn', has('.mermaid svg'));

      // files: inside the vault yes, outside no
      const inside = c.querySelector('img[src*="red.png"]');
      ok('an image inside the vault loads', !!inside && inside.naturalWidth > 0);
      ok('a file outside the vault is refused', !(await loads('mdview:///etc/hosts')) && !(await loads('mdview:///System/Library/CoreServices/DefaultDesktop.heic')));
      ok('file: urls are refused', !(await loads('file:///etc/hosts')));
      let reached = false;
      try { await fetch('https://example.com/', { mode: 'no-cors' }); reached = true; } catch (e) { }
      ok('the page cannot make network requests', !reached);

      // hostile markdown
      const original = MDV.getText();
      MDV.fileChanged('<script>window.__pwned = 1<\/script>\n\n<img src="x" onerror="window.__pwned = 2">\n\n<a href="javascript:window.__pwned = 3">x</a>\n\n<iframe src="https://example.com"></iframe>\n\n[y](javascript:alert(1))\n');
      await wait(300);
      ok('scripts are stripped', !has('script') && window.__pwned === undefined);
      ok('event handlers are stripped', !c.querySelector('[onerror]'));
      ok('javascript: links are stripped', !Array.from(c.querySelectorAll('a')).some(a => /^\s*javascript:/i.test(a.getAttribute('href') || '')));
      ok('frames are stripped', !has('iframe'));
      MDV.fileChanged(original);

      // the vault: other notes, and who links here
      if (!document.body.classList.contains('toc-open')) MDV.toggleTOC();
      MDV.command('quickOpen');
      await wait(1500);
      const names = Array.from(document.querySelectorAll('#pal-list li b')).map(b => b.textContent);
      ok('quick open lists the notes in the vault', names.includes('Other Note') && names.includes('Showcase'));
      document.getElementById('pal-input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
      ok('backlinks find the note that links here', Array.from(document.querySelectorAll('#backlinks a')).some(a => a.textContent.startsWith('Showcase')));
      report(fails.length ? 'FAIL ' + fails.join(' | ') : 'PASS');
    } catch (e) { report('FAIL threw ' + (e && e.stack || e)); }
  })();
})();
