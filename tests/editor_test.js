/* Editor checks, run inside the real page:
     MDVIEW_SNAPSHOT_JS="$(cat tests/editor_test.js)" mdview --snapshot out.png copy-of-samples/Sample.md
   Results come back on stderr as "page error: EDITOR-TEST ..." lines; the last step saves the file,
   so run it on a copy and check the copy for the SAVED-BY-TEST marker. It also stores one small PNG beside that copy. */
(function () {
  const ed = document.getElementById('editor'), fails = [];
  const report = m => webkit.messageHandlers.mdv.postMessage({ type: 'error', message: 'EDITOR-TEST ' + m });
  const eq = (name, got, want) => { if (got !== want) fails.push(`${name}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`); };
  const set = (text, a, b) => { ed.value = text; ed.setSelectionRange(a, b === undefined ? a : b); };
  const key = (k, shift) => ed.dispatchEvent(new KeyboardEvent('keydown', { key: k, shiftKey: !!shift, bubbles: true, cancelable: true }));
  const sel = () => ed.value.slice(ed.selectionStart, ed.selectionEnd);
  try {
    const original = MDV.getText();
    eq('starts in read mode', MDV.mode(), 'read');
    eq('split', MDV.setMode('split'), 'split');
    eq('edit', MDV.setMode('edit'), 'edit');
    eq('editor holds the file', ed.value, original.replace(/\r\n/g, '\n'));
    eq('clean after load', MDV.isDirty(), false);

    set('hello world', 6, 11); MDV.format('bold'); eq('bold', ed.value, 'hello **world**'); eq('bold keeps selection', sel(), 'world');
    MDV.format('bold'); eq('bold toggles off', ed.value, 'hello world');
    set('hello world', 0, 5); MDV.format('italic'); eq('italic', ed.value, '*hello* world');
    set('a b', 2, 3); MDV.format('strike'); eq('strike', ed.value, 'a ~~b~~');
    set('x', 0, 1); MDV.format('code'); eq('inline code', ed.value, '`x`');
    set('see docs', 4, 8); MDV.format('link'); eq('link', ed.value, 'see [docs](url)'); eq('link selects url', sel(), 'url');
    set('https://example.com', 0, 19); MDV.format('link'); eq('link from url', ed.value, '[text](https://example.com)');
    set('Title', 2); MDV.format('heading'); eq('h1', ed.value, '# Title'); MDV.format('heading'); eq('h2', ed.value, '## Title');
    MDV.format('heading'); MDV.format('heading'); eq('heading cycles off', ed.value, 'Title');
    set('one\ntwo', 0, 7); MDV.format('ul'); eq('bullets', ed.value, '- one\n- two'); MDV.format('ol'); eq('numbers', ed.value, '1. one\n2. two');
    MDV.format('task'); eq('tasks', ed.value, '- [ ] one\n- [ ] two'); MDV.format('task'); eq('tasks toggle off', ed.value, 'one\ntwo');
    set('q', 1); MDV.format('quote'); eq('quote', ed.value, '> q');
    set('para', 4); MDV.format('hr'); eq('divider', ed.value, 'para\n\n---\n');
    set('a\nb', 0, 3); MDV.format('code'); eq('code block', ed.value, '```\na\nb\n```\n');

    set('- item', 6); key('Enter'); eq('list continues', ed.value, '- item\n- ');
    key('Enter'); eq('empty item ends list', ed.value, '- item\n');
    set('9. nine', 7); key('Enter'); eq('numbers count up', ed.value, '9. nine\n10. ');
    set('- [x] done', 10); key('Enter'); eq('task continues unchecked', ed.value, '- [x] done\n- [ ] ');
    set('> quoted', 8); key('Enter'); eq('quote continues', ed.value, '> quoted\n> ');
    set('    code', 8); key('Enter'); eq('indent kept', ed.value, '    code\n    ');
    set('- a', 3); key('Tab'); eq('tab indents list item', ed.value, '    - a'); key('Tab', true); eq('shift-tab outdents', ed.value, '- a');
    set('ab', 1); key('Tab'); eq('tab inserts spaces', ed.value, 'a    b');
    set('x\ny', 0, 3); key('Tab'); eq('tab indents selection', ed.value, '    x\n    y');

    // source view: one coloured element per line, exactly under the textarea
    const hl = document.getElementById('hl'), input = () => ed.dispatchEvent(new Event('input', { bubbles: true }));
    set('# Title\n\n**b** and `c`\n```js\nlet x\n```\nafter', 0); input();
    eq('one element per line', hl.children.length, 7);
    eq('text matches the textarea', Array.from(hl.children).map(l => l.textContent).join('\n'), ed.value);
    eq('heading coloured', !!hl.children[0].querySelector('.t-h'), true);
    eq('bold and code coloured', !!hl.children[2].querySelector('.t-b') && !!hl.children[2].querySelector('.t-code'), true);
    eq('fenced code coloured', !!hl.children[4].querySelector('.t-code'), true);
    eq('line after the fence is plain', !!hl.children[6].querySelector('.t-code'), false);
    set('# Title\n\n**b** and `c`\n```js\nlet x\nstill code\nafter', 0); input();
    eq('removing the closing fence recolours what follows', !!hl.children[6].querySelector('.t-code'), true);
    eq('layers are the same height', Math.abs(ed.offsetHeight - hl.offsetHeight) <= 1, true);
    MDV.applySettings({ editorFontSize: 18, highlight: false });
    eq('text size setting applies to both layers', getComputedStyle(ed).fontSize + getComputedStyle(hl).fontSize, '18px18px');
    eq('colouring can be turned off', hl.querySelectorAll('span').length, 0);
    MDV.applySettings({ editorFontSize: 14, highlight: true });
    eq('and back on', !!hl.children[0].querySelector('.t-h'), true);

    // [[wikilink]] completion
    MDV.setNotes(['Alpha Note', 'Beta']);
    set('see [[Al', 8); input();
    eq('completion list opens', document.getElementById('complete').hidden, false);
    key('Enter'); eq('completion inserts the note', ed.value, 'see [[Alpha Note]]');
    eq('completion list closes', document.getElementById('complete').hidden, true);

    // tables: Tab walks the cells and lines the columns up, Enter adds a row
    set('| a | b |\n| --- | --- |\n| 1 | 2 |', 3); key('Tab'); eq('tab moves to the next cell', sel(), 'b');
    key('Tab'); eq('and on to the next row', sel(), '1');
    key('Tab', true); eq('shift-tab goes back', sel(), 'b');
    set('| name | n |\n|---|--:|\n| x | 1 |', 2); key('Tab');
    eq('columns are lined up, alignment kept', ed.value, '| name |   n |\n| ---- | --: |\n| x    |   1 |');
    set('| a | b |\n| --- | --- |\n| 1 | 2 |', 27); key('Enter'); eq('enter adds a row', ed.value.split('\n').length, 4);
    key('Enter'); eq('enter on an empty row leaves the table', ed.value.split('\n').length === 4 && ed.value.endsWith('|\n'), true);

    // brackets and quotes
    set('', 0); key('('); eq('opening bracket adds the closer', ed.value, '()');
    key(')'); eq('typing the closer steps over it', ed.value + ed.selectionStart, '()2');
    set('ab', 0, 2); key('['); eq('a bracket wraps the selection', ed.value, '[ab]');
    set('()', 1); key('Backspace'); eq('backspace removes an empty pair', ed.value, '');
    set("don", 3); key("'"); eq('apostrophes are left alone', ed.value, 'don');
    MDV.applySettings({ autoPair: false }); set('', 0); key('('); eq('pairing can be turned off', ed.value, ''); MDV.applySettings({ autoPair: true });

    // pasting
    eq('rich text becomes markdown', MDVConvert.htmlToMarkdown('<h2>Title</h2><p>Some <b>bold</b>, <i>italic</i> and a <a href="https://x.y/z">link</a>.</p><ul><li>one</li><li>two<ul><li>deep</li></ul></li></ul><table><tr><th>a</th><th>b</th></tr><tr><td>1</td><td>2</td></tr></table>'),
      '## Title\n\nSome **bold**, *italic* and a [link](https://x.y/z).\n\n- one\n- two\n  - deep\n\n| a | b |\n| --- | --- |\n| 1 | 2 |');
    eq('google docs wrapper is not bold', MDVConvert.htmlToMarkdown('<b style="font-weight:normal"><p><span style="font-weight:700">Hi</span> there</p></b>'), '**Hi** there');
    eq('plain styled text is not treated as rich', MDVConvert.isRich('<span style="color:#333">let x = 1</span>'), false);
    const paste = (types) => { const dt = new DataTransfer(); for (const k in types) dt.setData(k, types[k]); ed.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })); };
    set('click here', 0, 10); paste({ 'text/plain': 'https://example.com' }); eq('a url pasted onto text makes a link', ed.value, '[click here](https://example.com)');
    set('', 0); paste({ 'text/plain': 'Bold move', 'text/html': '<p><strong>Bold</strong> move</p>' }); eq('rich paste arrives as markdown', ed.value, '**Bold** move');

    // quick open, version history, backlinks
    MDV.setNotes([{ name: 'Alpha Note', dir: '', path: '/x/Alpha Note.md' }, { name: 'Beta', dir: 'sub', path: '/x/sub/Beta.md' }]);
    MDV.command('quickOpen');
    const pal = document.getElementById('palette'), palIn = document.getElementById('pal-input');
    MDV.setNotes([{ name: 'Alpha Note', dir: '', path: '/x/Alpha Note.md' }, { name: 'Beta', dir: 'sub', path: '/x/sub/Beta.md' }]);
    palIn.value = 'bta'; palIn.dispatchEvent(new Event('input'));
    eq('quick open finds letters in order', pal.hidden === false && document.querySelector('#pal-list li b').textContent, 'Beta');
    palIn.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); eq('escape closes quick open', pal.hidden, true);
    MDV.setHistory([{ id: '1.md', time: 1700000000000, size: 9 }]);
    eq('history lists versions', document.querySelectorAll('#hist-list li[data-id]').length, 1);
    set('current', 0); input(); MDV.historyText('1.md', 'old text\n');
    eq('an earlier version loads as an unsaved edit', ed.value === 'old text\n' && MDV.isDirty(), true);
    MDV.setBacklinks([{ name: 'Other', path: '/x/Other.md', text: 'see [[Sample]]' }]);
    eq('backlinks are listed', document.querySelectorAll('#backlinks li a[data-path]').length, 1);
    MDV.setBacklinks([]);

    // task boxes in the preview write back to the source
    set('- [ ] one\n- [x] two\n', 0); input(); MDV.setMode('split');
    const boxes = document.querySelectorAll('#content input[type=checkbox]');
    eq('task boxes are live', boxes.length === 2 && !boxes[0].disabled, true);
    boxes[0].click(); eq('ticking a box edits the source', ed.value, '- [x] one\n- [x] two\n');
    document.querySelectorAll('#content input[type=checkbox]')[1].click();      // straight away, before the preview has caught up
    eq('unticking too', ed.value, '- [x] one\n- [ ] two\n');
    MDV.setMode('edit');

    // the file changes on disk under unsaved edits
    const banner = document.getElementById('banner'), press = label => Array.from(banner.querySelectorAll('button')).find(b => b.textContent === label).click();
    MDV.fileChanged('from disk\n');
    eq('conflict is announced', banner.hidden, false);
    press('Keep my version'); eq('keep: edits stay', ed.value === '- [x] one\n- [ ] two\n' && MDV.isDirty() && banner.hidden, true);
    MDV.fileChanged('from disk 2\n'); press('Reload from disk');
    eq('reload: disk wins', ed.value === 'from disk 2\n' && !MDV.isDirty() && banner.hidden, true);

    set(original.replace(/\r\n/g, '\n') + '\nSAVED-BY-TEST\n', 0); input();
    eq('dirty after typing', MDV.isDirty(), true);
    MDV.save();
    setTimeout(() => {
      eq('clean after save', MDV.isDirty(), false);
      MDV.fileChanged(MDV.getText() + 'external\n');
      eq('external change adopted when clean', ed.value.endsWith('external\n'), true);
      eq('preview has line anchors', document.querySelectorAll('#content > [data-line]').length > 5, true);
      // a pasted image is stored next to the file and linked (1x1 PNG)
      const png = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='), c => c.charCodeAt(0));
      ed.setSelectionRange(ed.value.length, ed.value.length);
      MDV.insertImage(new File([png], 'image.png', { type: 'image/png' }));
      setTimeout(() => {
        eq('pasted image is linked', /!\[\]\([^)]+\.png\)$/.test(ed.value), true);
        MDV.setMode('split');
        report(fails.length ? 'FAIL ' + fails.join(' | ') : 'PASS');
      }, 700);
    }, 400);
  } catch (e) { report('FAIL threw ' + (e && e.stack || e)); }
})();
