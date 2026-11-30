/* Editor checks, run inside the real page:
     MDVIEW_SNAPSHOT_JS="$(cat tests/editor_test.js)" mdview --snapshot out.png copy-of-samples/Sample.md
   Results come back on stderr as "page error: EDITOR-TEST ..." lines; the last step saves the file,
   so run it on a copy and check the copy for the SAVED-BY-TEST marker. */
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

    set(original.replace(/\r\n/g, '\n') + '\nSAVED-BY-TEST\n', 0); ed.dispatchEvent(new Event('input', { bubbles: true }));
    eq('dirty after typing', MDV.isDirty(), true);
    MDV.save();
    setTimeout(() => {
      eq('clean after save', MDV.isDirty(), false);
      MDV.fileChanged(MDV.getText() + 'external\n');
      eq('external change adopted when clean', ed.value.endsWith('external\n'), true);
      eq('preview has line anchors', document.querySelectorAll('#content > [data-line]').length > 5, true);
      MDV.setMode('split');
      report(fails.length ? 'FAIL ' + fails.join(' | ') : 'PASS');
    }, 400);
  } catch (e) { report('FAIL threw ' + (e && e.stack || e)); }
})();
