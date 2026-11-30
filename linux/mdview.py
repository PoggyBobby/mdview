#!/usr/bin/env python3
"""mdview — a lightweight Markdown viewer and editor. Linux edition: GTK 3 + WebKitGTK.

Shares Resources/ (page template, runtime and vendor libraries) with the macOS app.
Usage: mdview [file.md ...]
       mdview --snapshot OUT file.md   render to OUT (.png, .pdf or .html) and exit
       mdview --self-test DIR          check the save, close and quit dialogs using files in DIR, then exit
       mdview --set-default            make mdview the default app for text/markdown
       mdview --which                  print the current default app for text/markdown
"""
import json
import mimetypes
import os
import re
import shutil
import subprocess
import sys
import threading
import time
import uuid
from pathlib import Path
from urllib.parse import quote, unquote, urlsplit

import hashlib
import tarfile
import tempfile

import gi
gi.require_version('Gtk', '3.0')
gi.require_version('Gdk', '3.0')
WEBKIT_API = '4.1'
try:
    gi.require_version('WebKit2', '4.1')
except ValueError:
    gi.require_version('WebKit2', '4.0')
    WEBKIT_API = '4.0'
gi.require_version('JavaScriptCore', WEBKIT_API)
from gi.repository import Gdk, Gio, GLib, Gtk, WebKit2  # noqa: E402

APP_ID = 'one.sellab.mdview'
APP_NAME = 'MDView'
DESKTOP_ID = 'mdview.desktop'
SCHEME = 'mdview'
MD_EXT = {'.md', '.markdown', '.mdown', '.mkd', '.mkdn', '.mdwn', '.mdtxt', '.mdtext'}
MARKERS = ('.obsidian', '.git', '.mdview-root')
DEBUG = bool(os.environ.get('MDVIEW_DEBUG'))
TESTING = '--snapshot' in sys.argv or '--self-test' in sys.argv
if TESTING:        # test runs get their own settings and support folder, so they never touch the user's
    CONFIG_DIR = Path(tempfile.mkdtemp(prefix='mdview-tests-'))
    DATA_DIR = CONFIG_DIR / 'data'
else:
    CONFIG_DIR = Path(os.environ.get('XDG_CONFIG_HOME', Path.home() / '.config')) / 'mdview'
    DATA_DIR = Path(os.environ.get('XDG_DATA_HOME', Path.home() / '.local/share')) / 'mdview-data'
CUSTOM_CSS = CONFIG_DIR / 'custom.css'


def user_css():
    """The user's own stylesheet for the preview and exports."""
    try:
        return CUSTOM_CSS.read_text(encoding='utf-8').replace('</', '<\\/')
    except OSError:
        return ''


# ---------------------------------------------------------------- resources

def find_resources():
    env = os.environ.get('MDVIEW_RESOURCES')
    candidates = [Path(env)] if env else []
    here = Path(__file__).resolve().parent
    candidates += [here.parent / 'Resources', here / 'Resources',
                   Path.home() / '.local/share/mdview/Resources',
                   Path('/usr/local/share/mdview/Resources'), Path('/usr/share/mdview/Resources')]
    for c in candidates:
        if (c / 'viewer.html').is_file():
            return c.resolve()
    sys.exit('mdview: cannot find Resources/viewer.html (set MDVIEW_RESOURCES)')


RES = find_resources()
try:
    VERSION = (RES.parent / 'VERSION').read_text().strip()
except OSError:
    VERSION = ''
RELEASES_API = 'https://api.github.com/repos/PoggyBobby/mdview/releases/latest'
RELEASES_PAGE = 'https://github.com/PoggyBobby/mdview/releases/latest'
SELF_TEST = False
SHELL = (RES / 'viewer.html').read_text(encoding='utf-8')
_m = re.search(r'<style>(.*?)</style>', SHELL, re.S)
PAGE_CSS = _m.group(1) if _m else ''


def escape_html(s):
    return str(s).replace('&', '&amp;').replace('<', '&lt;').replace('>', '&gt;').replace('"', '&quot;')


def js_string(s):
    return json.dumps(s).replace('</', '<\\/').replace('\u2028', '\\u2028').replace('\u2029', '\\u2029')


def base_url(path):
    d = str(Path(path).resolve().parent)
    return f'{SCHEME}://' + quote(d if d.endswith('/') else d + '/')


START_BASE = f'{SCHEME}:///'


def page_html(markdown, path, scroll=0, toc_open=False, recents=None, options=None):
    settings = dict(options or {})
    settings['recents'] = recents or []
    if path:
        settings['name'] = Path(path).name
        settings['path'] = str(path).replace(str(Path.home()), '~', 1)
    extra = json.dumps(settings).replace('</', '<\\/')
    classes = []
    if markdown is None:
        classes.append('start')
    elif toc_open:
        classes.append('toc-open')
    html = SHELL.replace('@@NONCE@@', uuid.uuid4().hex)
    html = html.replace('@@BASE@@', escape_html(base_url(path) if path else START_BASE))
    html = html.replace('@@TITLE@@', escape_html(Path(path).name if path else APP_NAME))
    html = html.replace('@@BODYCLASS@@', ' '.join(classes))
    html = html.replace('@@SCROLL@@', str(int(scroll)))
    html = html.replace('@@USERCSS@@', user_css())
    html = html.replace('@@EXTRA@@', extra)
    return html.replace('@@MD@@', js_string(markdown) if markdown is not None else 'null')


# ---------------------------------------------------------------- roots

class Roots:
    allowed = {}
    _index = {}

    @staticmethod
    def root_for(path):
        d = Path(path).resolve().parent
        home = Path.home().resolve()
        probe = d
        for _ in range(16):
            if any((probe / m).exists() for m in MARKERS):
                return probe
            parent = probe.parent
            if parent == probe or parent == Path('/') or parent == home:
                break
            probe = parent
        return d

    @classmethod
    def allow(cls, root):
        cls.allowed[str(root)] = cls.allowed.get(str(root), 0) + 1

    @classmethod
    def release(cls, root):
        k = str(root)
        if k in cls.allowed:
            cls.allowed[k] -= 1
            if cls.allowed[k] <= 0:
                del cls.allowed[k]

    @classmethod
    def allowed_root(cls, path):
        p = str(path)
        for r in cls.allowed:
            if p == r or p.startswith(r.rstrip('/') + '/'):
                return Path(r)
        return None

    @classmethod
    def resolve(cls, name, root):
        key = str(root)
        built, by_name = cls._index.get(key, (0, None))
        if by_name is None or time.time() - built > 20:
            by_name = {}
            n = 0
            for dirpath, dirnames, filenames in os.walk(root):
                dirnames[:] = [x for x in dirnames if not x.startswith('.')]
                for f in filenames:
                    n += 1
                    if n > 80000:
                        break
                    by_name.setdefault(f.lower(), os.path.join(dirpath, f))
                if n > 80000:
                    break
            cls._index[key] = (time.time(), by_name)
        hit = by_name.get(name.lower())
        return Path(hit) if hit else None

    @classmethod
    def note_files(cls, root):
        """Paths of the Markdown notes under root, for [[wikilink]] completion."""
        cls.resolve('', root)                               # builds or reuses the index
        return [p for p in cls._index.get(str(root), (0, {}))[1].values() if Path(p).suffix.lower() in MD_EXT]

    @classmethod
    def resolve_wikilink(cls, target, from_file):
        t = target.strip()
        if not t:
            return None
        candidates = [t] if Path(t).suffix else [t + '.md', t]
        d = Path(from_file).resolve().parent
        for c in candidates:
            p = (d / c)
            if p.is_file():
                return p.resolve()
        root = cls.root_for(from_file)
        for c in candidates:
            found = cls.resolve(Path(c).name, root)
            if found and ('/' not in c or str(found).lower().endswith('/' + c.lower())):
                return found
        return None


def mime_for(path, trusted):
    ext = Path(path).suffix.lower()
    if not trusted and ext in ('.js', '.mjs', '.html', '.htm', '.xhtml'):
        return 'text/plain; charset=utf-8'
    table = {'.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
             '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8', '.svg': 'image/svg+xml',
             '.woff2': 'font/woff2', '.woff': 'font/woff', '.md': 'text/plain; charset=utf-8', '.txt': 'text/plain; charset=utf-8',
             '.webp': 'image/webp', '.avif': 'image/avif'}
    if ext in table:
        return table[ext]
    return mimetypes.guess_type(str(path))[0] or 'application/octet-stream'


def on_scheme_request(request, *_):
    uri = request.get_uri()
    parts = urlsplit(uri)
    host, path = parts.netloc, unquote(parts.path)
    file = None
    if host == 'app':
        f = (RES / path.lstrip('/')).resolve()
        if str(f).startswith(str(RES) + '/') and f.is_file():
            file = f
    elif host == '':
        f = Path(path).resolve()
        root = Roots.allowed_root(f)
        if root is not None:
            if f.is_file():
                file = f
            else:
                file = Roots.resolve(f.name, root)
    if file is None:
        if DEBUG:
            print('mdview 404', uri, file=sys.stderr)
        stream = Gio.MemoryInputStream.new_from_bytes(GLib.Bytes.new(b''))
        request.finish(stream, 0, 'text/plain')
        return
    data = file.read_bytes()
    if DEBUG:
        print('mdview 200', uri, len(data), 'bytes', file=sys.stderr)
    stream = Gio.MemoryInputStream.new_from_bytes(GLib.Bytes.new(data))
    request.finish(stream, len(data), mime_for(file, host == 'app'))


# ---------------------------------------------------------------- prefs

class Prefs:
    path = CONFIG_DIR / 'prefs.json'
    data = {}

    @classmethod
    def load(cls):
        try:
            cls.data = json.loads(cls.path.read_text())
        except Exception:
            cls.data = {}

    @classmethod
    def save(cls):
        try:
            cls.path.parent.mkdir(parents=True, exist_ok=True)
            cls.path.write_text(json.dumps(cls.data, indent=1))
        except Exception:
            pass

    @classmethod
    def get(cls, key, default=None):
        return cls.data.get(key, default)

    @classmethod
    def set(cls, key, value):
        cls.data[key] = value
        cls.save()

    @classmethod
    def settings(cls):
        """Everything the Settings sheet in the page shows."""
        g = cls.data.get
        return {'appearance': g('appearance', 'system'), 'defaultMode': g('defaultMode', 'read'),
                'editorFontSize': g('editorFontSize', 14), 'highlight': g('highlight', True), 'spellcheck': g('spellcheck', True),
                'imageFolder': g('imageFolder', ''), 'externalEditor': g('editor', '') or '',
                'checkUpdates': g('checkUpdates', True), 'autoUpdate': g('autoUpdate', True), 'autoPair': g('autoPair', True),
                'pasteMarkdown': g('pasteMarkdown', True), 'history': g('history', True), 'version': VERSION, 'canMakeDefault': True}

    @classmethod
    def set_setting(cls, key, value):
        """Store one setting changed in the page. Unknown keys and wrong types are ignored."""
        ok = ((key == 'appearance' and value in ('system', 'light', 'dark')) or
              (key == 'defaultMode' and value in ('read', 'split', 'edit')) or
              (key == 'editorFontSize' and isinstance(value, (int, float)) and 10 <= value <= 28) or
              (key in ('highlight', 'spellcheck', 'checkUpdates', 'autoUpdate', 'autoPair', 'pasteMarkdown', 'history') and isinstance(value, bool)) or
              (key in ('imageFolder', 'externalEditor') and isinstance(value, str)))
        if ok:
            cls.set('editor' if key == 'externalEditor' else key, int(value) if key == 'editorFontSize' else value)

    @classmethod
    def scroll_for(cls, path):
        return int((cls.data.get('scroll') or {}).get(str(path), [0])[0])

    @classmethod
    def set_scroll(cls, path, y):
        s = cls.data.setdefault('scroll', {})
        s[str(path)] = [int(y), int(time.time())]
        if len(s) > 400:
            for k in sorted(s, key=lambda k: s[k][1])[:len(s) - 300]:
                del s[k]
        cls.save()


# ---------------------------------------------------------------- version history

class History:
    """Earlier saved versions of each file, kept locally under the data folder (never synced or sent anywhere)."""
    KEEP = 30

    @staticmethod
    def folder(path):
        return DATA_DIR / 'history' / hashlib.sha256(str(path).encode()).hexdigest()[:20]

    @classmethod
    def files(cls, path):
        try:
            return sorted((f for f in cls.folder(path).iterdir() if f.suffix == '.md'), key=lambda f: f.name, reverse=True)
        except OSError:
            return []

    @classmethod
    def keep(cls, text, path):
        if not text:
            return
        try:
            existing = cls.files(path)
            if existing and existing[0].read_text(encoding='utf-8') == text:
                return
            d = cls.folder(path)
            d.mkdir(parents=True, exist_ok=True)
            (d / 'source.txt').write_text(str(path), encoding='utf-8')
            (d / f'{int(time.time() * 1000)}.md').write_text(text, encoding='utf-8')
            for old in cls.files(path)[cls.KEEP:]:
                old.unlink()
        except OSError:
            pass

    @classmethod
    def list(cls, path):
        out = []
        for f in cls.files(path):
            try:
                out.append({'id': f.name, 'time': int(f.stem), 'size': len(f.read_text(encoding='utf-8'))})
            except (OSError, ValueError):
                pass
        return out

    @classmethod
    def text(cls, ident, path):
        if '/' in ident or not ident.endswith('.md'):
            return None
        try:
            return (cls.folder(path) / ident).read_text(encoding='utf-8')
        except OSError:
            return None


# ---------------------------------------------------------------- html export

def katex_css_inlined():
    kdir = RES / 'vendor/katex'
    try:
        css = (kdir / 'katex.min.css').read_text(encoding='utf-8')
    except OSError:
        return ''
    css = re.sub(r',url\(fonts/[^)]+\.(woff|ttf)\) format\("[^"]+"\)', '', css)

    def font(m):
        try:
            import base64
            data = (kdir / 'fonts' / m.group(1)).read_bytes()
            return 'url(data:font/woff2;base64,' + base64.b64encode(data).decode() + ')'
        except OSError:
            return m.group(0)
    return re.sub(r'url\(fonts/([^)]+\.woff2)\)', font, css)


def inline_images(html, path):
    import base64
    d = Path(path).resolve().parent
    root = Roots.root_for(path)

    def repl(m):
        src = m.group(2).replace('&amp;', '&')
        if src.startswith(('data:', 'http:', 'https:')):
            return m.group(0)
        if src.startswith(SCHEME + '://'):
            p = Path(unquote(urlsplit(src).path))
        else:
            p = (d / unquote(src)).resolve()
        if not p.is_file():
            found = Roots.resolve(p.name, root)
            if found:
                p = found
        try:
            data = p.read_bytes()
            if len(data) <= 4 * 1024 * 1024:
                return m.group(1) + 'data:' + mime_for(p, True) + ';base64,' + base64.b64encode(data).decode() + m.group(3)
        except OSError:
            pass
        return m.group(1) + escape_html(p.as_uri()) + m.group(3)
    return re.sub(r'(<img\b[^>]*?\bsrc=")([^"]*)(")', repl, html, flags=re.I)


def standalone_html(title, body, math, path):
    head = ('<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">'
            '<meta name="color-scheme" content="light dark">' + f'<title>{escape_html(title)}</title>')
    if math:
        head += f'<style>{katex_css_inlined()}</style>'
    head += f'<style>{PAGE_CSS}</style>'
    if user_css():
        head += f'<style>{user_css()}</style>'
    return (f'<!doctype html>\n<html lang="en">\n<head>{head}</head>\n<body>\n<main id="content">\n'
            f'{inline_images(body, path)}\n</main>\n</body>\n</html>\n')


# ---------------------------------------------------------------- appearance

def system_prefers_dark():
    try:
        out = subprocess.run(['gsettings', 'get', 'org.gnome.desktop.interface', 'color-scheme'],
                             capture_output=True, text=True, timeout=2).stdout
        if 'prefer-dark' in out:
            return True
    except Exception:
        pass
    s = Gtk.Settings.get_default()
    return bool(s and (s.props.gtk_application_prefer_dark_theme or 'dark' in (s.props.gtk_theme_name or '').lower()))


def apply_appearance():
    mode = Prefs.get('appearance', 'system')
    dark = system_prefers_dark() if mode == 'system' else mode == 'dark'
    s = Gtk.Settings.get_default()
    if s:
        s.props.gtk_application_prefer_dark_theme = dark


# ---------------------------------------------------------------- window

ERROR_HOOK = """
window.addEventListener('error', e => { try { webkit.messageHandlers.mdv.postMessage({type:'error', message: String(e.message) + ' @ ' + (e.filename||'') + ':' + e.lineno}); } catch (_) {} });
window.addEventListener('unhandledrejection', e => { try { webkit.messageHandlers.mdv.postMessage({type:'error', message: 'unhandled: ' + String(e.reason && e.reason.message || e.reason)}); } catch (_) {} });
"""


class DocumentWindow(Gtk.ApplicationWindow):
    def __init__(self, app, path=None, anchor=None, start_mode=None, untitled=False):
        super().__init__(application=app, title=Path(path).name if path else ('Untitled' if untitled else APP_NAME))
        self.app = app
        self.path = Path(path).resolve() if path else None
        self.root = Roots.root_for(self.path) if self.path else None
        self.anchor = anchor
        self.loaded = False
        self.last_content = ''
        self.last_render_ms = -1
        self.exporting = False
        self.dirty = False
        self.untitled = bool(untitled) and not path      # a new document that has not been saved anywhere yet
        self.encoding = 'utf-8'
        self.back_stack, self.forward_stack = [], []     # other notes visited in this window
        self.monitor = None
        self.mode = 'read'
        self.readable = True
        self.start_mode = start_mode
        self.close_confirmed = False
        self.doc_title = Path(path).name if path else ('Untitled' if self.untitled else APP_NAME)
        self.snapshot_path = None
        self._refresh_id = None
        self._initial = True
        if self.root:
            Roots.allow(self.root)

        w, h = Prefs.get('window', [900, 760])
        self.set_default_size(int(w), int(h))
        self.header = Gtk.HeaderBar(show_close_button=True, title=self.get_title())
        if self.path:
            self.header.set_subtitle(str(self.path.parent).replace(str(Path.home()), '~'))
        menu_button = Gtk.MenuButton()
        menu_button.set_image(Gtk.Image.new_from_icon_name('open-menu-symbolic', Gtk.IconSize.BUTTON))
        menu_button.set_menu_model(app.menu_model())
        self.header.pack_end(menu_button)
        self.set_titlebar(self.header)

        ucm = WebKit2.UserContentManager()
        ucm.register_script_message_handler('mdv')
        ucm.connect('script-message-received::mdv', self.on_message)
        ucm.add_script(WebKit2.UserScript.new(ERROR_HOOK, WebKit2.UserContentInjectedFrames.TOP_FRAME,
                                              WebKit2.UserScriptInjectionTime.START, None, None))
        self.webview = WebKit2.WebView.new_with_user_content_manager(ucm)
        st = self.webview.get_settings()
        st.set_enable_developer_extras(True)
        st.set_allow_file_access_from_file_urls(False)
        st.set_allow_universal_access_from_file_urls(False)
        st.set_enable_write_console_messages_to_stdout(DEBUG)
        self.webview.set_zoom_level(float(Prefs.get('zoom', 1.0)))
        self.webview.connect('decide-policy', self.on_decide_policy)
        self.webview.connect('load-changed', self.on_load_changed)
        self.webview.connect('create', self.on_create)
        self.add(self.webview)

        for name, cb in [('find', lambda *a: self.js('MDV.find()')), ('find-next', lambda *a: self.js('MDV.findNext()')),
                         ('find-prev', lambda *a: self.js('MDV.findPrev()')), ('outline', lambda *a: self.js('MDV.toggleTOC()')),
                         ('reload', lambda *a: self.refresh(force=True)), ('external-editor', lambda *a: self.edit()),
                         ('save', lambda *a: self.js('MDV.save()')), ('toggle-edit', lambda *a: self.js('MDV.toggleEdit()')),
                         ('mode-read', lambda *a: self.js("MDV.setMode('read')")), ('mode-split', lambda *a: self.js("MDV.setMode('split')")),
                         ('mode-edit', lambda *a: self.js("MDV.setMode('edit')")), ('settings', lambda *a: self.js('MDV.openSettings()')),
                         ('quick-open', lambda *a: self.js("MDV.command('quickOpen')")), ('back', lambda *a: self.go_back()),
                         ('forward', lambda *a: self.go_forward()), ('export-docx', lambda *a: self.js("MDV.command('exportDOCX')")),
                         ('history', lambda *a: self.js("MDV.command('history')")), ('copy-rich', lambda *a: self.js("MDV.command('copyRich')")),
                         ('export-html', lambda *a: self.export_html()), ('export-pdf', lambda *a: self.export_pdf()),
                         ('print', lambda *a: self.print_doc()), ('reveal', lambda *a: self.reveal())]:
            action = Gio.SimpleAction.new(name, None)
            action.connect('activate', cb)
            self.add_action(action)

        self.connect('delete-event', self.on_delete)
        self.connect('size-allocate', self.on_size)
        self.load()
        if self.path:
            self.watch()
        self.show_all()

    # ----- loading
    def read_markdown(self):
        # Remember how the file was encoded, so saving writes it back the same way.
        try:
            data = self.path.read_bytes()
        except OSError:
            return None
        try:
            self.encoding = 'utf-8'
            return data.decode('utf-8')
        except UnicodeDecodeError:
            self.encoding = 'latin-1'
            return data.decode('latin-1')

    def load(self):
        self.loaded = False
        self._initial = True
        if self.path:
            md = self.read_markdown()
            self.readable = md is not None
            if md is None:
                md = f'> **MDView:** could not read `{self.path}`.'
            self.last_content = md
            options = {'canEdit': self.readable, 'editLayout': Prefs.get('editLayout', 'split'), 'settings': Prefs.settings(),
                       'canBack': bool(self.back_stack), 'canForward': bool(self.forward_stack)}
            if self.start_mode and self.readable:
                options['startMode'] = self.start_mode
                self.start_mode = None
            self.webview.load_html(page_html(md, self.path, Prefs.scroll_for(self.path), Prefs.get('tocOpen', False), options=options),
                                   base_url(self.path))
        elif self.untitled:
            layout = Prefs.get('editLayout', 'split')
            options = {'untitled': True, 'editLayout': layout, 'startMode': layout, 'settings': Prefs.settings()}
            self.webview.load_html(page_html('', None, options=options), START_BASE)
        else:
            self.webview.load_html(page_html(None, None, 0, False, self.app.recent_entries(), {'settings': Prefs.settings()}), START_BASE)

    def refresh(self, force=False):
        if not self.path:
            return
        md = self.read_markdown()
        if md is None:
            if not self.dirty:
                self.header.set_title(self.path.name + ' (missing)')
            return
        if not self.readable:           # the file became readable: start over with editing enabled
            self.load()
            return
        if not force and md == self.last_content:
            return
        self.last_content = md
        if self.loaded:
            self.js('MDV.fileChanged(' + js_string(md) + ')')

    # ----- moving between notes in one window
    def watch(self):
        if self.monitor:
            self.monitor.cancel()
        self.monitor = Gio.File.new_for_path(str(self.path)).monitor_file(Gio.FileMonitorFlags.NONE, None)
        self.monitor.connect('changed', self.on_file_changed)

    @property
    def can_leave(self):
        return self.path is not None and not self.dirty

    def navigate(self, path, anchor=None, record=True):
        """Show another file in this window. `record` adds the current file to the back list."""
        if record:
            self.back_stack.append(self.path)
            self.forward_stack.clear()
        if self.root:
            Roots.release(self.root)
        self.path = Path(path).resolve()
        self.root = Roots.root_for(self.path)
        Roots.allow(self.root)
        self.anchor = anchor
        self.mode = 'read'
        self.dirty = False
        self.doc_title = self.path.name
        self.update_title()
        self.header.set_subtitle(str(self.path.parent).replace(str(Path.home()), '~'))
        self.load()
        self.watch()

    def go_back(self):
        if self.can_leave and self.back_stack:
            self.forward_stack.append(self.path)
            self.navigate(self.back_stack.pop(), record=False)

    def go_forward(self):
        if self.can_leave and self.forward_stack:
            self.back_stack.append(self.path)
            self.navigate(self.forward_stack.pop(), record=False)

    def find_backlinks(self):
        """Notes in this vault that link to the current one, found off the main thread."""
        path, root = self.path, self.root
        if not path or not root:
            return
        name, file = re.escape(path.stem), re.escape(path.name)
        pattern = re.compile(r'\[\[\s*(?:[^\]|#\n]*/)?' + name + r'\s*(?:[#|][^\]\n]*)?\]\]|\]\(\s*<?[^)\n]*(?:' + re.escape(quote(path.name)) + '|' + file + ')', re.I)
        files = [p for p in Roots.note_files(root) if Path(p) != path][:4000]

        def work():
            found = []
            for p in files:
                try:
                    if os.path.getsize(p) > 2_000_000:
                        continue
                    text = Path(p).read_text(encoding='utf-8')
                except (OSError, UnicodeDecodeError):
                    continue
                m = pattern.search(text)
                if m:
                    start = text.rfind('\n', 0, m.start()) + 1
                    end = text.find('\n', m.end())
                    found.append({'name': Path(p).stem, 'path': p, 'text': text[start:end if end >= 0 else len(text)].strip()[:160]})
            found.sort(key=lambda f: f['name'].lower())
            GLib.idle_add(lambda: (self.path == path and self.js('MDV.setBacklinks(' + json.dumps(found).replace('</', '<\\/') + ')')) and False)
        threading.Thread(target=work, daemon=True).start()

    def save_file(self, name, b64):
        """Write a file the page built (the Word export): ask where, or use the --snapshot path."""
        import base64
        try:
            data = base64.b64decode(b64)
        except Exception:
            return
        if self.snapshot_path:
            Path(self.snapshot_path).write_bytes(data)
            print('docx written:', self.snapshot_path, flush=True)
            os._exit(0)
        out = self._save_dialog('Export', name, 'All files', '*')
        if out:
            try:
                Path(out).write_bytes(data)
            except OSError as e:
                self.show_error('The file could not be saved.', e.strerror or str(e))

    # ----- saving
    def write(self, text):
        """Write the editor's text to the file. Returns None on success, or the reason it failed."""
        tmp = self.path.with_name('.' + self.path.name + '.mdview-tmp')
        if self.readable and Prefs.get('history', True) and self.last_content != text:
            History.keep(self.last_content, self.path)      # what is about to be replaced
        try:        # same encoding the file was read in; if the text no longer fits it, UTF-8
            data = text.encode(self.encoding)
        except UnicodeEncodeError:
            self.encoding = 'utf-8'
            data = text.encode('utf-8')
        try:
            with open(tmp, 'wb') as f:
                f.write(data)
                f.flush()
                os.fsync(f.fileno())
            try:
                shutil.copymode(self.path, tmp)
            except OSError:
                pass
            os.replace(tmp, self.path)
        except OSError as e:
            try:
                tmp.unlink()
            except OSError:
                pass
            return e.strerror or str(e)
        self.last_content = text
        return None

    @staticmethod
    def suggested_name(text):
        """A file name suggested from the first line of an untitled document."""
        first = next((line for line in text.splitlines() if line.strip()), '')
        cleaned = re.sub(r'[/:\\?%*|"<>]', ' ', re.sub(r'^[#>\-*+\s]+', '', first)).strip()
        return (cleaned[:60] or 'Untitled') + '.md'

    def save_untitled(self, text):
        """Untitled documents: ask where to put the file and write it. Returns its path, or None if cancelled."""
        out = os.environ.get('MDVIEW_TEST_SAVE_PATH')      # self-test: no dialog
        if not out:
            dialog = Gtk.FileChooserNative.new('Save', self, Gtk.FileChooserAction.SAVE, 'Save', 'Cancel')
            dialog.set_do_overwrite_confirmation(True)
            dialog.set_current_name(self.suggested_name(text))
            out = dialog.get_filename() if dialog.run() == Gtk.ResponseType.ACCEPT else None
            dialog.destroy()
        if not out:
            return None
        try:
            Path(out).write_bytes(text.encode('utf-8'))
        except OSError as e:
            self.show_error('The document could not be saved.', e.strerror or str(e))
            return None
        return Path(out)

    def save_image(self, body):
        """Store a pasted or dropped image next to the document and tell the page what to link to."""
        import base64
        ident = int(body.get('id') or 0)

        def reply(path, error=''):
            self.js(f'MDV.imageSaved({ident}, {js_string(path)}, {js_string(error)})')
        if not self.path:
            return reply('', 'save the document first')
        try:
            data = base64.b64decode(body.get('data') or '')
        except Exception:
            data = b''
        if not data:
            return reply('', 'the image was empty')
        folder = str(Prefs.get('imageFolder', '') or '').strip('/ ')
        if '..' in folder.split('/'):
            return reply('', 'the image folder must be inside the note’s folder')
        target = self.path.parent / folder if folder else self.path.parent
        given = Path(str(body.get('name') or ''))
        by_mime = {'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'image/svg+xml': 'svg',
                   'image/heic': 'heic', 'image/tiff': 'tiff', 'image/bmp': 'bmp', 'image/avif': 'avif'}
        ext = by_mime.get(body.get('mime') or '') or (given.suffix.lstrip('.').lower() or 'png')
        stem = re.sub(r'[/:\\?%*|"<>]', '-', given.stem)
        if not stem or stem.lower() in ('image', 'pasted image', 'unknown'):
            stem = self.path.stem + '-' + time.strftime('%Y%m%d-%H%M%S')
        try:
            target.mkdir(parents=True, exist_ok=True)
            name, n = f'{stem}.{ext}', 2
            while (target / name).exists():
                name, n = f'{stem}-{n}.{ext}', n + 1
            (target / name).write_bytes(data)
        except OSError as e:
            return reply('', e.strerror or str(e))
        reply(f'{folder}/{name}' if folder else name)

    def apply_settings(self):
        if self.loaded:
            self.js('MDV.applySettings(' + json.dumps(Prefs.settings()).replace('</', '<\\/') + ')')

    def update_title(self):
        if self.close_confirmed or not self.get_realized():      # a late message from a window that is going away
            return
        title = ('• ' if self.dirty else '') + self.doc_title
        self.header.set_title(title)
        self.set_title(title)

    def confirm_close(self, done):
        """Save / Cancel / Close without saving. Calls done(True) when the window may go away."""
        if not self.dirty or not (self.path or self.untitled):
            done(True)
            return
        self.present()
        dialog = Gtk.MessageDialog(transient_for=self, modal=True, message_type=Gtk.MessageType.QUESTION,
                                   text=f'Save changes to “{self.path.name if self.path else "Untitled"}” before closing?')
        dialog.format_secondary_text('Your changes will be lost if you don’t save them.')
        dialog.add_button('Close Without Saving', Gtk.ResponseType.NO)
        dialog.add_button('Cancel', Gtk.ResponseType.CANCEL)
        dialog.add_button('Save', Gtk.ResponseType.YES)
        dialog.set_default_response(Gtk.ResponseType.YES)
        response = dialog.run()
        dialog.destroy()
        if response == Gtk.ResponseType.NO:
            done(True)
        elif response == Gtk.ResponseType.YES:
            def got(value):
                text = value.to_string() if value is not None and value.is_string() else None
                if self.untitled and text is not None:
                    saved = self.save_untitled(text) is not None
                    self.dirty = self.dirty and not saved
                    done(saved)
                    return
                failure = 'could not read the editor' if text is None else self.write(text)
                if failure:
                    self.show_error('The document could not be saved.', failure)
                    done(False)
                else:
                    self.dirty = False
                    done(True)
            self.js('MDV.getText()', got)
        else:
            done(False)

    def show_error(self, text, detail):
        dialog = Gtk.MessageDialog(transient_for=self, modal=True, message_type=Gtk.MessageType.ERROR,
                                   buttons=Gtk.ButtonsType.CLOSE, text=text)
        dialog.format_secondary_text(detail)
        dialog.run()
        dialog.destroy()

    def on_file_changed(self, monitor, f, other, event):
        if self._refresh_id:
            GLib.source_remove(self._refresh_id)
        self._refresh_id = GLib.timeout_add(150, self._do_refresh)

    def _do_refresh(self):
        self._refresh_id = None
        self.refresh()
        return False

    def js(self, code, callback=None):
        if hasattr(self.webview, 'evaluate_javascript'):
            self.webview.evaluate_javascript(code, -1, None, None, None, self._js_done, callback)
        else:
            self.webview.run_javascript(code, None, self._js_done, callback)

    def _js_done(self, webview, result, callback):
        value = None
        try:
            if hasattr(webview, 'evaluate_javascript_finish'):
                value = webview.evaluate_javascript_finish(result)
            else:
                value = webview.run_javascript_finish(result).get_js_value()
        except GLib.Error as e:
            if DEBUG:
                print('js error:', e, file=sys.stderr)
        if callback:
            callback(value)

    # ----- signals
    def on_decide_policy(self, webview, decision, dtype):
        if dtype in (WebKit2.PolicyDecisionType.NAVIGATION_ACTION, WebKit2.PolicyDecisionType.NEW_WINDOW_ACTION):
            action = decision.get_navigation_action()
            uri = action.get_request().get_uri()
            if self._initial and action.get_navigation_type() == WebKit2.NavigationType.OTHER and dtype == WebKit2.PolicyDecisionType.NAVIGATION_ACTION:
                self._initial = False
                decision.use()
                return True
            decision.ignore()
            new_window = dtype == WebKit2.PolicyDecisionType.NEW_WINDOW_ACTION or bool(action.get_modifiers() & Gdk.ModifierType.CONTROL_MASK)
            self.app.handle_link(uri, self, new_window)
            return True
        return False

    def on_create(self, webview, action):
        self.app.handle_link(action.get_request().get_uri(), self, True)
        return None

    def on_load_changed(self, webview, event):
        if event != WebKit2.LoadEvent.FINISHED:
            return
        self.loaded = True
        self._initial = False
        if self.anchor:
            self.js('MDV.scrollToHeading(' + js_string(self.anchor) + ')')
            self.anchor = None
        if self.path:
            md = self.read_markdown()
            if md is not None and md != self.last_content:
                self.last_content = md
                self.refresh(force=True)
        if self.snapshot_path and os.environ.get('MDVIEW_SNAPSHOT_JS'):     # tests: drive the page before capturing
            self.js(os.environ['MDVIEW_SNAPSHOT_JS'])
        if self.snapshot_path:
            delay = float(os.environ.get('MDVIEW_SNAPSHOT_DELAY', '1.5'))
            GLib.timeout_add(int(delay * 1000), self.take_snapshot)

    def on_message(self, ucm, result):
        try:
            body = json.loads(result.get_js_value().to_json(0))
        except Exception:
            return
        t = body.get('type')
        if t == 'scroll' and self.path and not self.exporting:
            Prefs.set_scroll(self.path, body.get('y', 0))
        elif t == 'toc':
            Prefs.set('tocOpen', bool(body.get('open')))
        elif t == 'wikilink' and self.path:
            target = Roots.resolve_wikilink(body.get('target', ''), self.path)
            if target is None:
                Gdk.beep()
            elif target.suffix.lower() in MD_EXT:
                self.app.open_path(target, body.get('anchor') or None, source=self, new_window=bool(body.get('newWindow')))
            else:
                self.app.handle_link(target.as_uri(), self)
        elif t == 'copy':
            Gtk.Clipboard.get(Gdk.SELECTION_CLIPBOARD).set_text(body.get('text', ''), -1)
        elif t == 'save' and self.untitled and isinstance(body.get('text'), str):
            out = self.save_untitled(body['text'])           # first save: pick a place, then carry on in a window for that file
            if out:
                self.close_confirmed = True
                self.app.open_path(out, start_mode=None if self.mode == 'read' else self.mode, replacing=self)
        elif t == 'mode':
            self.mode = body.get('mode') or 'read'
        elif t == 'setting':
            Prefs.set_setting(body.get('key'), body.get('value'))
            self.app.settings_changed()
        elif t == 'image':
            self.save_image(body)
        elif t == 'notes' and self.root:
            notes = []
            for p in sorted(Roots.note_files(self.root), key=str.lower)[:8000]:
                d = os.path.dirname(p)
                rel = os.path.relpath(d, self.root) if d != str(self.root) else ''
                notes.append({'name': Path(p).stem, 'dir': rel, 'path': p})
            self.js('MDV.setNotes(' + json.dumps(notes).replace('</', '<\\/') + ')')
        elif t == 'save' and self.path and isinstance(body.get('text'), str):
            failure = self.write(body['text'])
            self.js('MDV.saved(' + ('true' if failure is None else 'false') + ', ' + js_string(failure or '') + ')')
        elif t == 'dirty':
            self.dirty = bool(body.get('dirty'))
            self.update_title()
        elif t == 'pref' and body.get('key') == 'editLayout' and body.get('value') in ('split', 'edit'):
            Prefs.set('editLayout', body['value'])
        elif t == 'action':
            self.perform(body.get('name'))
        elif t == 'title' and self.path:
            self.doc_title = (body.get('title') or '').strip() or self.path.name
            self.update_title()
        elif t == 'open':
            self.app.open_path(body.get('path', ''), source=self, new_window=bool(body.get('newWindow')))
        elif t == 'copyRich':       # the page could not reach the clipboard itself; plain text is the fallback here
            Gtk.Clipboard.get(Gdk.SELECTION_CLIPBOARD).set_text(body.get('text', ''), -1)
        elif t == 'saveFile':
            self.save_file(str(body.get('name') or 'export'), body.get('data') or '')
        elif t == 'backlinks':
            self.find_backlinks()
        elif t == 'history' and self.path:
            self.js('MDV.setHistory(' + json.dumps(History.list(self.path)) + ')')
        elif t == 'historyGet' and self.path:
            ident = str(body.get('id') or '')
            text = History.text(ident, self.path)
            self.js('MDV.historyText(' + js_string(ident) + ', ' + (js_string(text) if text is not None else 'null') + ')')
        elif t == 'openPanel':
            self.app.open_dialog(self)
        elif t == 'rendered':
            self.last_render_ms = int(body.get('ms', -1))
        elif t == 'error' and (DEBUG or self.snapshot_path):
            print('page error:', body.get('message'), file=sys.stderr)

    def perform(self, name):
        actions = {'new': lambda: self.app.new_document(self), 'open': lambda: self.app.open_dialog(self),
                   'makeDefault': self.app.make_default, 'checkUpdates': lambda: self.app.check_updates(manual=True),
                   'openRelease': lambda: Gio.AppInfo.launch_default_for_uri(RELEASES_PAGE, None),
                   'skipUpdate': lambda: Prefs.set('skippedVersion', self.app.available_update),
                   'back': self.go_back, 'forward': self.go_forward, 'customCSS': self.app.open_custom_css,
                   'downloadUpdate': lambda: self.app.download_update(manual=True), 'installUpdate': self.app.install_now,
                   'exportHTML': self.export_html, 'exportPDF': self.export_pdf, 'print': self.print_doc,
                   'externalEditor': self.edit, 'reveal': self.reveal,
                   'copyPath': lambda: self.path and Gtk.Clipboard.get(Gdk.SELECTION_CLIPBOARD).set_text(str(self.path), -1)}
        if name in actions:
            actions[name]()

    def on_delete(self, *_):
        if self.dirty and not self.close_confirmed:
            def done(ok):
                if ok:
                    self.close_confirmed = True
                    self.close()
            self.confirm_close(done)
            return True
        if self.root:
            Roots.release(self.root)
        Prefs.save()
        return False

    def on_size(self, widget, alloc):
        if not self.is_maximized():
            Prefs.data['window'] = [alloc.width, alloc.height]

    # ----- actions
    def edit(self):
        if self.path:
            self.app.edit(self.path)

    def reveal(self):
        if self.path:
            Gio.AppInfo.launch_default_for_uri(self.path.parent.as_uri(), None)

    def _save_dialog(self, title, suggested, pattern_name, pattern):
        dialog = Gtk.FileChooserNative.new(title, self, Gtk.FileChooserAction.SAVE, 'Save', 'Cancel')
        dialog.set_do_overwrite_confirmation(True)
        if self.path:
            dialog.set_current_folder(str(self.path.parent))
        dialog.set_current_name(suggested)
        flt = Gtk.FileFilter(); flt.set_name(pattern_name); flt.add_pattern(pattern); dialog.add_filter(flt)
        out = dialog.get_filename() if dialog.run() == Gtk.ResponseType.ACCEPT else None
        dialog.destroy()
        return out

    def export_html(self):
        if not self.path:
            return
        out = self._save_dialog('Export as HTML', self.path.stem + '.html', 'HTML', '*.html')
        if out:
            self.write_html(out)

    def write_html(self, out, done=None):
        def got(value):
            ok = False
            try:
                d = json.loads(value.to_json(0)) if value is not None else None
                if d and d.get('html') is not None:
                    Path(out).write_text(standalone_html(d.get('title') or self.path.name, d['html'], bool(d.get('math')), self.path), encoding='utf-8')
                    ok = True
            except Exception as e:
                print('export failed:', e, file=sys.stderr)
            if done:
                done(ok)
        self.js('MDV.exportData()', got)

    def export_pdf(self):
        if not self.path:
            return
        out = self._save_dialog('Export as PDF', self.path.stem + '.pdf', 'PDF', '*.pdf')
        if out:
            self.write_pdf(out)

    def write_pdf(self, out, done=None):
        self.js('MDV.setExporting(false)')      # flushes pending edits into the preview; print CSS hides the toolbar
        op = WebKit2.PrintOperation.new(self.webview)
        ps = Gtk.PrintSettings()
        ps.set_printer('Print to File')
        ps.set(Gtk.PRINT_SETTINGS_OUTPUT_URI, Path(out).resolve().as_uri())
        ps.set(Gtk.PRINT_SETTINGS_OUTPUT_FILE_FORMAT, 'pdf')
        op.set_print_settings(ps)
        setup = Gtk.PageSetup()
        setup.set_top_margin(12, Gtk.Unit.MM); setup.set_bottom_margin(12, Gtk.Unit.MM)
        setup.set_left_margin(12, Gtk.Unit.MM); setup.set_right_margin(12, Gtk.Unit.MM)
        op.set_page_setup(setup)
        self.exporting = True
        if done:
            op.connect('finished', lambda *_: done(Path(out).is_file()))
            op.connect('failed', lambda *_: done(False))
        op.connect('finished', lambda *_: setattr(self, 'exporting', False))
        op.print_()

    def print_doc(self):
        WebKit2.PrintOperation.new(self.webview).run_dialog(self)

    def take_snapshot(self):
        out = self.snapshot_path
        print(f'rendered in {self.last_render_ms} ms')

        def finish(ok, what):
            print(f'{what} written: {out}' if ok else f'{what} failed')
            self.app.quit()
            sys.exit(0 if ok else 1)
        low = out.lower()
        if low.endswith('.pdf'):
            self.write_pdf(out, lambda ok: finish(ok, 'pdf'))
        elif low.endswith('.html'):
            self.write_html(out, lambda ok: finish(ok, 'html'))
        elif low.endswith('.docx'):
            self.js("MDV.command('exportDOCX')")        # save_file finishes the run
        else:
            def cb(webview, res, _):
                try:
                    surface = webview.get_snapshot_finish(res)
                    surface.write_to_png(out)
                    finish(True, 'snapshot')
                except Exception as e:
                    print('snapshot error:', e, file=sys.stderr)
                    finish(False, 'snapshot')
            self.webview.get_snapshot(WebKit2.SnapshotRegion.FULL_DOCUMENT, WebKit2.SnapshotOptions.NONE, None, cb, None)
        return False


# ---------------------------------------------------------------- application

class App(Gtk.Application):
    def __init__(self, snapshot=None):
        flags = Gio.ApplicationFlags.HANDLES_OPEN
        if snapshot:
            flags |= Gio.ApplicationFlags.NON_UNIQUE
        super().__init__(application_id=APP_ID, flags=flags)
        self.snapshot = snapshot
        GLib.set_prgname('mdview')
        GLib.set_application_name(APP_NAME)

    def do_startup(self):
        Gtk.Application.do_startup(self)
        Prefs.load()
        apply_appearance()
        WebKit2.WebContext.get_default().register_uri_scheme(SCHEME, on_scheme_request, None)
        for name, cb in [('open', lambda *a: self.open_dialog(self.get_active_window())), ('new-window', lambda *a: self.new_window()),
                         ('new', lambda *a: self.new_document(self.get_active_window())),
                         ('zoom-in', lambda *a: self.zoom(0.1)), ('zoom-out', lambda *a: self.zoom(-0.1)),
                         ('zoom-reset', lambda *a: self.zoom(None)), ('quit', lambda *a: self.quit_app())]:
            action = Gio.SimpleAction.new(name, None)
            action.connect('activate', cb)
            self.add_action(action)
        appearance = Gio.SimpleAction.new_stateful('appearance', GLib.VariantType('s'), GLib.Variant('s', Prefs.get('appearance', 'system')))
        appearance.connect('activate', self.on_appearance)
        self.add_action(appearance)
        for action, keys in {'app.open': ['<Primary>o'], 'app.new': ['<Primary>n'], 'app.new-window': ['<Primary><Shift>n'], 'app.quit': ['<Primary>q'],
                             'app.zoom-in': ['<Primary>plus', '<Primary>equal', '<Primary>KP_Add'],
                             'app.zoom-out': ['<Primary>minus', '<Primary>KP_Subtract'], 'app.zoom-reset': ['<Primary>0'],
                             'win.find': ['<Primary>f'], 'win.find-next': ['<Primary>g'], 'win.find-prev': ['<Primary><Shift>g'],
                             'win.outline': ['<Primary><Shift>o'], 'win.reload': ['<Primary>r', 'F5'], 'win.external-editor': ['<Primary><Alt>e'],
                             'win.save': ['<Primary>s'], 'win.toggle-edit': ['<Primary>e'], 'win.mode-read': ['<Primary>1'],
                             'win.mode-split': ['<Primary>2'], 'win.mode-edit': ['<Primary>3'], 'win.settings': ['<Primary>comma'],
                             'win.quick-open': ['<Primary>t'], 'win.back': ['<Primary>bracketleft', '<Alt>Left'],
                             'win.forward': ['<Primary>bracketright', '<Alt>Right'], 'win.copy-rich': ['<Primary><Alt><Shift>c'],
                             'win.export-html': ['<Primary><Shift>e'], 'win.export-pdf': ['<Primary><Shift>p'],
                             'win.print': ['<Primary>p'], 'win.reveal': ['<Primary><Alt>r']}.items():
            self.set_accels_for_action(action, keys)

    def menu_model(self):
        menu = Gio.Menu()
        s1 = Gio.Menu()
        s1.append('New', 'app.new'); s1.append('Open…', 'app.open'); s1.append('Quick Open…', 'win.quick-open'); s1.append('New Window', 'app.new-window')
        s1.append('Save', 'win.save'); s1.append('Reload', 'win.reload')
        s1.append('Open in External Editor', 'win.external-editor'); s1.append('Show in Files', 'win.reveal')
        menu.append_section(None, s1)
        s0 = Gio.Menu()
        s0.append('Read', 'win.mode-read'); s0.append('Split', 'win.mode-split'); s0.append('Edit', 'win.mode-edit')
        menu.append_section(None, s0)
        s2 = Gio.Menu()
        s2.append('Find…', 'win.find'); s2.append('Toggle Outline', 'win.outline')
        s2.append('Zoom In', 'app.zoom-in'); s2.append('Zoom Out', 'app.zoom-out'); s2.append('Actual Size', 'app.zoom-reset')
        menu.append_section(None, s2)
        s3 = Gio.Menu()
        for label, key in (('System', 'system'), ('Light', 'light'), ('Dark', 'dark')):
            s3.append(label, f'app.appearance::{key}')
        menu.append_submenu('Appearance', s3)
        s4 = Gio.Menu()
        s4.append('Export as HTML…', 'win.export-html'); s4.append('Export as PDF…', 'win.export-pdf'); s4.append('Export as Word…', 'win.export-docx');
        s4.append('Copy as Rich Text', 'win.copy-rich'); s4.append('Version History…', 'win.history'); s4.append('Print…', 'win.print')
        menu.append_section(None, s4)
        s5 = Gio.Menu(); s5.append('Settings…', 'win.settings'); s5.append('Quit', 'app.quit')
        menu.append_section(None, s5)
        return menu

    def on_appearance(self, action, value):
        Prefs.set('appearance', value.get_string())
        self.settings_changed()

    def settings_changed(self):
        apply_appearance()
        action = self.lookup_action('appearance')
        if action:
            action.set_state(GLib.Variant('s', Prefs.get('appearance', 'system')))
        for w in self.documents():
            w.apply_settings()

    def make_default(self):
        for mime in ('text/markdown', 'text/x-markdown'):
            subprocess.run(['xdg-mime', 'default', DESKTOP_ID, mime], check=False)

    def open_custom_css(self):
        """Create the user's stylesheet if it is missing and open it for editing. It applies to new and reloaded windows."""
        if not CUSTOM_CSS.exists():
            try:
                CUSTOM_CSS.parent.mkdir(parents=True, exist_ok=True)
                CUSTOM_CSS.write_text('/* Your own styles for the mdview preview and exports. Reload a document (Ctrl+R) to apply changes.\n'
                                      '   Example:\n   main { max-width: 900px; font-family: Georgia, serif; }\n*/\n', encoding='utf-8')
            except OSError:
                return
        self.edit(CUSTOM_CSS)

    # ----- updates
    # Asks GitHub for the latest release at most once a day (Settings can turn this off). With automatic updates on, the
    # new version is downloaded, checked against the release's SHA256SUMS, and swapped in when the app quits.
    # Requests carry nothing but the app's name and version.
    ASSET = 'mdview-linux.tar.gz'
    available_update = None
    update_assets = {}
    staged_update = None
    relaunch = False
    update_busy = False
    update_testing = bool(os.environ.get('MDVIEW_UPDATE_TEST'))

    @staticmethod
    def lib_dir():
        return RES.parent

    def can_install(self):
        """True for an install this user owns (the installer's ~/.local layout), not a package or a git checkout."""
        lib = self.lib_dir()
        return ((lib / 'linux' / 'mdview.py').is_file() and (lib / 'VERSION').is_file() and not (lib / '.git').exists()
                and os.access(lib, os.W_OK) and os.access(lib / 'Resources', os.W_OK))

    def update_log(self, *what):
        if DEBUG or self.update_testing:
            print('update:', *what, file=sys.stderr, flush=True)

    @staticmethod
    def fetch(url, timeout=60):
        import urllib.request
        req = urllib.request.Request(url, headers={'User-Agent': f'mdview/{VERSION}', 'Accept': 'application/vnd.github+json'})
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return r.read()

    def front_document(self):
        docs = self.documents()
        active = self.get_active_window()
        return active if isinstance(active, DocumentWindow) else (docs[0] if docs else None)

    def check_updates(self, manual=False):
        if not VERSION:
            return
        feed = os.environ.get('MDVIEW_UPDATE_FEED')
        now = time.time()
        if not manual and not feed and (not Prefs.get('checkUpdates', True) or now - float(Prefs.get('lastUpdateCheck', 0)) < 86400):
            return
        Prefs.set('lastUpdateCheck', now)

        def work():
            latest, assets, error = None, {}, ''
            try:
                info = json.loads(self.fetch(feed or RELEASES_API, 15))
                latest = str(info.get('tag_name') or '').lstrip('v') or None
                assets = {a.get('name'): a.get('browser_download_url') for a in info.get('assets') or []}
            except Exception as e:
                error = str(e)
            GLib.idle_add(self.update_checked, latest, assets, manual, error)
        threading.Thread(target=work, daemon=True).start()

    @staticmethod
    def version_key(v):
        return [int(x) if x.isdigit() else 0 for x in re.split(r'[.-]', v)]

    def update_checked(self, latest, assets, manual, error):
        self.update_log('latest', latest, 'running', VERSION)
        front = self.front_document()
        if latest and self.version_key(latest) > self.version_key(VERSION):
            self.available_update, self.update_assets = latest, assets
            if (Prefs.get('autoUpdate', True) or self.update_testing) and self.can_install():
                self.download_update()
            elif front and (manual or latest != Prefs.get('skippedVersion')):
                front.js('MDV.updateAvailable(' + js_string(latest) + ')')
        else:
            if self.update_testing:
                os._exit(3)
            if manual and front:
                dialog = Gtk.MessageDialog(transient_for=front, modal=True, message_type=Gtk.MessageType.INFO, buttons=Gtk.ButtonsType.CLOSE,
                                           text=f'mdview {VERSION} is the latest version.' if latest else 'Could not check for updates.')
                if not latest:
                    dialog.format_secondary_text(error or 'GitHub did not answer.')
                dialog.run()
                dialog.destroy()
        return False

    def download_update(self, manual=False):
        """Download the new version, check it, and leave it ready to swap in."""
        version, assets = self.available_update, self.update_assets
        if not version or self.update_busy:
            return
        if not self.can_install() or not assets.get(self.ASSET) or not assets.get('SHA256SUMS'):
            Gio.AppInfo.launch_default_for_uri(RELEASES_PAGE, None)
            return
        if self.staged_update:
            self.update_ready(version)
            return
        self.update_busy = True

        def work():
            try:
                sums = self.fetch(assets['SHA256SUMS']).decode('utf-8', 'replace')
                data = self.fetch(assets[self.ASSET])
                digest = hashlib.sha256(data).hexdigest()
                if not any(line.split()[:1] == [digest] and line.split()[-1].lstrip('*') == self.ASSET for line in sums.splitlines() if line.strip()):
                    raise ValueError('the download does not match the release checksum')
                target = DATA_DIR / 'update' / version
                shutil.rmtree(target, ignore_errors=True)
                target.mkdir(parents=True)
                archive = target / self.ASSET
                archive.write_bytes(data)
                with tarfile.open(archive) as tar:
                    for m in tar.getmembers():          # nothing absolute, nothing that climbs out, no links
                        if m.name.startswith('/') or '..' in Path(m.name).parts or m.issym() or m.islnk() or not (m.isfile() or m.isdir()):
                            raise ValueError('the download contains an unexpected entry')
                    tar.extractall(target)
                root = next((d for d in target.iterdir() if d.is_dir()), None)
                if not root or not (root / 'linux' / 'mdview.py').is_file() or not (root / 'Resources' / 'viewer.html').is_file() \
                        or (root / 'VERSION').read_text().strip() != version:
                    raise ValueError('the download did not pass verification')
                GLib.idle_add(self.update_staged, version, root)
            except Exception as e:
                GLib.idle_add(self.update_failed, str(e), manual)
        threading.Thread(target=work, daemon=True).start()

    def update_failed(self, why, manual):
        self.update_busy = False
        self.update_log('failed:', why)
        if self.update_testing:
            os._exit(4)
        front = self.front_document()
        if manual and front:
            front.show_error('The update could not be installed.', why)
        return False

    def update_staged(self, version, root):
        self.update_busy = False
        self.staged_update = root
        self.update_log('staged', version)
        if self.update_testing:
            self.quit()
        else:
            self.update_ready(version)
        return False

    def update_ready(self, version):
        front = self.front_document()
        if front:
            front.js('MDV.updateReady(' + js_string(version) + ')')

    def install_now(self):
        """Restart to update: quit (unsaved documents still ask first), swap, and start the new version."""
        if not self.staged_update:
            self.download_update(manual=True)
            return
        self.relaunch = True
        self.quit_app()

    def install_staged(self):
        """Called as the app quits: swap the staged version into the install folder."""
        root, lib = self.staged_update, self.lib_dir()
        if not root or not self.can_install():
            return
        moved = []
        try:
            for name in ('Resources', 'linux'):
                old = lib / (name + '.previous')
                shutil.rmtree(old, ignore_errors=True)
                (lib / name).rename(old)
                moved.append(name)
                shutil.copytree(root / name, lib / name)
            shutil.copy2(root / 'VERSION', lib / 'VERSION')
        except OSError as e:
            self.update_log('install failed:', e)
            for name in moved:                              # put the old version back
                shutil.rmtree(lib / name, ignore_errors=True)
                (lib / (name + '.previous')).rename(lib / name)
            return
        for name in moved:
            shutil.rmtree(lib / (name + '.previous'), ignore_errors=True)
        shutil.rmtree(root.parent, ignore_errors=True)
        self.update_log('installed')
        if self.relaunch:
            subprocess.Popen([sys.executable, str(lib / 'linux' / 'mdview.py')], start_new_session=True)

    def do_shutdown(self):
        self.install_staged()
        Gtk.Application.do_shutdown(self)

    def zoom(self, delta):
        z = 1.0 if delta is None else max(0.5, min(3.0, round(float(Prefs.get('zoom', 1.0)) + delta, 1)))
        Prefs.set('zoom', z)
        for w in self.get_windows():
            if isinstance(w, DocumentWindow):
                w.webview.set_zoom_level(z)

    def do_activate(self):
        if not self.get_windows():
            self.new_window()
        if not self.snapshot and not SELF_TEST:
            self.check_updates()

    def do_open(self, files, n, hint):
        for f in files:
            self.open_path(f.get_path())
        if not self.snapshot and not SELF_TEST:
            self.check_updates()

    def new_window(self):
        w = DocumentWindow(self)
        if self.snapshot:
            w.snapshot_path = self.snapshot
        w.present()
        return w

    def documents(self):
        return [w for w in self.get_windows() if isinstance(w, DocumentWindow)]

    def quit_app(self):
        """Quit, asking about each window with unsaved changes first."""
        pending = [w for w in self.documents() if w.dirty]

        def step(ok=True):
            if not ok:
                return
            if not pending:
                self.quit()
                return
            w = pending.pop(0)

            def done(ok):
                if ok:
                    w.close_confirmed = True
                step(ok)
            w.confirm_close(done)
        step()

    def new_document(self, parent=None):
        """New document: an untitled window, ready to type. It gets a file the first time it is saved."""
        w = DocumentWindow(self, untitled=True)
        start = next((d for d in self.documents() if d.path is None and not d.untitled), None)
        w.present()
        if start is not None:
            start.destroy()
        return w

    def open_path(self, path, anchor=None, start_mode=None, replacing=None, source=None, new_window=False):
        """Open a file. Coming from a link in `source`, it takes over that window (with a back button) unless that
        window has unsaved edits or a new window was asked for."""
        p = Path(path).expanduser()
        if not p.is_file():
            Gdk.beep()
            return
        p = p.resolve()
        for w in self.documents():
            if w.path == p:
                w.present()
                if anchor:
                    w.js('MDV.scrollToHeading(' + js_string(anchor) + ')')
                return
        if not self.snapshot and not SELF_TEST:
            try:
                Gtk.RecentManager.get_default().add_item(p.as_uri())
            except Exception:
                pass
        if source is not None and not new_window and source.can_leave:
            source.navigate(p, anchor)
            source.present()
            return source
        w = DocumentWindow(self, p, anchor, start_mode)
        if self.snapshot:
            w.snapshot_path = self.snapshot
            w.resize(1000, 2300)
        start = replacing or next((d for d in self.documents() if d.path is None and not d.untitled), None)
        w.present()
        if start is not None:
            start.destroy()
        return w

    def recent_entries(self):
        try:
            items = [i for i in Gtk.RecentManager.get_default().get_items()
                     if i.get_uri().startswith('file://') and Path(unquote(urlsplit(i.get_uri()).path)).suffix.lower() in MD_EXT]
        except Exception:
            return []
        items.sort(key=lambda i: i.get_modified(), reverse=True)
        out = []
        for i in items[:12]:
            p = Path(unquote(urlsplit(i.get_uri()).path))
            if p.is_file():
                out.append({'name': p.name, 'dir': str(p.parent).replace(str(Path.home()), '~'), 'path': str(p)})
        return out

    def open_dialog(self, parent):
        dialog = Gtk.FileChooserNative.new('Open Markdown', parent, Gtk.FileChooserAction.OPEN, 'Open', 'Cancel')
        dialog.set_select_multiple(True)
        flt = Gtk.FileFilter(); flt.set_name('Markdown'); [flt.add_pattern('*' + e) for e in MD_EXT]; dialog.add_filter(flt)
        if dialog.run() == Gtk.ResponseType.ACCEPT:
            for f in dialog.get_filenames():
                self.open_path(f)
        dialog.destroy()

    def handle_link(self, uri, window, new_window=False):
        parts = urlsplit(uri)
        if parts.scheme in ('file', SCHEME) and not parts.netloc:
            p = Path(unquote(parts.path))
            if not p.exists():
                Gdk.beep()
                return
            if p.is_file() and p.suffix.lower() in MD_EXT:
                self.open_path(p, unquote(parts.fragment) or None, source=window, new_window=new_window)
                return
            if p.is_file() and os.access(p, os.X_OK):      # never launch programs from a document link
                Gio.AppInfo.launch_default_for_uri(p.parent.as_uri(), None)
                return
            Gio.AppInfo.launch_default_for_uri(p.as_uri(), None)
            return
        if parts.scheme in ('http', 'https', 'mailto', 'tel'):
            Gio.AppInfo.launch_default_for_uri(uri, None)

    def edit(self, path):
        cmd = Prefs.get('editor') or os.environ.get('MDVIEW_EDITOR')
        if cmd:
            subprocess.Popen(cmd.split() + [str(path)])
            return
        try:
            desktop = subprocess.run(['xdg-mime', 'query', 'default', 'text/plain'], capture_output=True, text=True, timeout=3).stdout.strip()
        except Exception:
            desktop = ''
        if desktop and desktop != DESKTOP_ID and shutil.which('gtk-launch'):
            subprocess.Popen(['gtk-launch', desktop, str(path)])
        elif os.environ.get('VISUAL') or os.environ.get('EDITOR'):
            subprocess.Popen((os.environ.get('VISUAL') or os.environ.get('EDITOR')).split() + [str(path)])
        else:
            Gdk.beep()


# ---------------------------------------------------------------- self-test

def self_test(app, folder):
    """Open real windows and answer the dialogs that guard unsaved work, checking what ends up on disk."""
    folder = Path(folder)
    folder.mkdir(parents=True, exist_ok=True)
    original = '# Self test\n'
    file = folder / 'selftest.md'
    failures = []

    def check(name, ok):
        print(('ok   ' if ok else 'FAIL ') + name, flush=True)
        if not ok:
            failures.append(name)

    def finish():
        print('SELF-TEST PASS' if not failures else f'SELF-TEST FAIL ({len(failures)})', flush=True)
        os._exit(0 if not failures else 1)

    def wait(what, cond, then):
        deadline = time.time() + 15

        def poll():
            if cond():
                then()
                return False
            if time.time() > deadline:
                check('timed out waiting for ' + what, False)
                finish()
            return True
        GLib.timeout_add(50, poll)

    def answer(response):                       # answers the next question dialog as soon as it is up
        def go():
            for w in Gtk.Window.list_toplevels():
                if isinstance(w, Gtk.MessageDialog) and w.get_visible():
                    w.response(response)
                    return False
            return True
        GLib.timeout_add(100, go)

    def is_open(w):
        return w in app.documents()

    def type_into(w, text, then):
        def go():
            w.js("MDV.setMode('edit'); var e = document.getElementById('editor'); e.value += " + js_string(text) +
                 "; e.dispatchEvent(new Event('input', { bubbles: true })); true")
            wait('the window to be marked edited', lambda: w.dirty, then)
        wait('the page to load', lambda: w.loaded, go)

    def open_edited(path, then):
        w = app.open_path(path)
        type_into(w, 'EDITED\n', lambda: then(w))

    def close_flow():
        file.write_text(original, encoding='utf-8')

        def edited(w):
            answer(Gtk.ResponseType.CANCEL)
            w.close()
            check('Close on an edited document asks; Cancel keeps the window and the edits', is_open(w) and w.dirty)
            answer(Gtk.ResponseType.NO)
            w.close()

            def discarded():
                check('Close Without Saving closes and leaves the file as it was', file.read_text(encoding='utf-8') == original)

                def edited_again(w2):
                    answer(Gtk.ResponseType.YES)
                    w2.close()

                    def saved():
                        check('Save writes the edits, then closes', file.read_text(encoding='utf-8') == original + 'EDITED\n')
                        encoding_flow()
                    wait('the window to close', lambda: not is_open(w2), saved)
                open_edited(file, edited_again)
            wait('the window to close', lambda: not is_open(w), discarded)
        open_edited(file, edited)

    def encoding_flow():
        latin = folder / 'latin1.md'
        latin.write_bytes('caf\u00e9\n'.encode('latin-1'))

        def edited(w):
            w.js('MDV.save()')

            def saved():
                check('A Latin-1 file is saved back as Latin-1', latin.read_bytes() == 'caf\u00e9\nEDITED\n'.encode('latin-1'))
                w.close()
                wait('the window to close', lambda: not is_open(w), untitled_flow)
            wait('the save to land', lambda: not w.dirty, saved)
        open_edited(latin, edited)

    def untitled_flow():
        target = folder / 'from-untitled.md'
        if target.exists():
            target.unlink()
        os.environ['MDVIEW_TEST_SAVE_PATH'] = str(target)
        w = app.new_document()

        def typed():
            check('An untitled document counts as edited once it has text', w.dirty)
            w.js('MDV.save()')

            def reopened():
                check('Saving an untitled document writes the file and reopens it as that file',
                      target.read_text(encoding='utf-8') == '# Fresh\n' and not is_open(w))
                del os.environ['MDVIEW_TEST_SAVE_PATH']
                for d in app.documents():
                    if d.path == target.resolve():
                        d.close()
                navigate_flow()
            wait('the saved file to open', lambda: any(d.path == target.resolve() for d in app.documents()), reopened)
        type_into(w, '# Fresh\n', typed)

    def navigate_flow():
        a, b = folder / 'nav-a.md', folder / 'nav-b.md'
        a.write_text('[to b](nav-b.md)\n', encoding='utf-8')
        b.write_text('# B\n', encoding='utf-8')
        w = app.open_path(a)

        def showing(name):
            return lambda: w.loaded and w.path is not None and w.path.name == name

        def loaded():
            before = len(app.documents())
            app.open_path(b, source=w)

            def at_b():
                check('A link to another note opens in the same window', len(app.documents()) == before)
                w.go_back()

                def at_a():
                    w.go_forward()

                    def at_b_again():
                        check('Back and Forward move between the two notes', True)
                        check('The version that was replaced is kept in the history',
                              original in [History.text(v['id'], file.resolve()) for v in History.list(file.resolve())])
                        w.close()
                        wait('the window to close', lambda: not is_open(w), quit_flow)
                    wait('Forward', showing('nav-b.md'), at_b_again)
                wait('Back', showing('nav-a.md'), at_a)
            wait('the link to open', showing('nav-b.md'), at_b)
        wait('the page to load', lambda: w.loaded, loaded)

    def quit_flow():
        file.write_text(original, encoding='utf-8')

        def edited(w):
            answer(Gtk.ResponseType.CANCEL)
            app.quit_app()
            check('Quit with unsaved edits asks; Cancel keeps the app and the edits', is_open(w) and w.dirty)
            finish()
        open_edited(file, edited)

    close_flow()


# ---------------------------------------------------------------- entry point

def main(argv):
    args = argv[1:]
    if '--help' in args or '-h' in args:
        print(__doc__.strip())
        return 0
    if '--which' in args:
        print(subprocess.run(['xdg-mime', 'query', 'default', 'text/markdown'], capture_output=True, text=True).stdout.strip() or 'none')
        return 0
    if '--set-default' in args:
        for mime in ('text/markdown', 'text/x-markdown'):
            subprocess.run(['xdg-mime', 'default', DESKTOP_ID, mime], check=False)
        print('Default app for text/markdown is now:', subprocess.run(['xdg-mime', 'query', 'default', 'text/markdown'], capture_output=True, text=True).stdout.strip())
        return 0
    if '--self-test' in args:
        i = args.index('--self-test')
        if i + 1 >= len(args):
            sys.exit('--self-test needs a folder')
        global SELF_TEST
        SELF_TEST = True
        app = App('self-test')            # its own instance, like a snapshot run
        app.snapshot = None

        def started(*_):
            app.hold()
            GLib.idle_add(lambda: self_test(app, args[i + 1]) and False)
        app.connect('activate', started)
        return app.run([argv[0]])
    snapshot = None
    if '--snapshot' in args:
        i = args.index('--snapshot')
        if i + 1 >= len(args):
            sys.exit('--snapshot needs an output path')
        snapshot = str(Path(args[i + 1]).resolve())
        del args[i:i + 2]
    files = [str(Path(a).resolve()) for a in args if not a.startswith('-')]
    app = App(snapshot)
    return app.run([argv[0]] + files)


if __name__ == '__main__':
    sys.exit(main(sys.argv))
