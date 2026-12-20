/* GengoQA core: namespace, event bus, i18n engine, small utilities. No dependencies. */
(function (global) {
  'use strict';
  var GQ = global.GQ = { version: '0.1.0' };

  // ---------- event bus ----------
  var listeners = {};
  GQ.on = function (ev, fn) { (listeners[ev] || (listeners[ev] = [])).push(fn); };
  GQ.emit = function (ev, a, b) {
    var l = listeners[ev];
    if (l) for (var i = 0; i < l.length; i++) l[i](a, b);
  };

  // ---------- i18n ----------
  // Locale files call GQ.i18n.register(code, displayName, dictionary).
  // Static markup uses data-i18n / data-i18n-title / data-i18n-ph attributes,
  // dynamic markup uses GQ.t(key, params).
  var dicts = {}, names = {}, cur = 'ja';
  GQ.i18n = {
    register: function (code, name, dict) { dicts[code] = dict; names[code] = name; },
    langs: function () { return Object.keys(dicts).map(function (c) { return { code: c, name: names[c] }; }); },
    lang: function () { return cur; },
    setLang: function (code) {
      if (!dicts[code]) return;
      cur = code;
      document.documentElement.lang = code;
      try { localStorage.setItem('gq.lang', code); } catch (e) { /* storage may be disabled */ }
      GQ.i18n.apply(document);
      GQ.emit('lang', code);
    },
    apply: function (root) {
      var i, els = root.querySelectorAll('[data-i18n]');
      for (i = 0; i < els.length; i++) els[i].textContent = GQ.t(els[i].getAttribute('data-i18n'));
      els = root.querySelectorAll('[data-i18n-title]');
      for (i = 0; i < els.length; i++) els[i].title = GQ.t(els[i].getAttribute('data-i18n-title'));
      els = root.querySelectorAll('[data-i18n-ph]');
      for (i = 0; i < els.length; i++) els[i].placeholder = GQ.t(els[i].getAttribute('data-i18n-ph'));
    },
    init: function () {
      var saved = null;
      try { saved = localStorage.getItem('gq.lang'); } catch (e) { /* ignore */ }
      if (saved && dicts[saved]) cur = saved;
      document.documentElement.lang = cur;
    }
  };
  GQ.t = function (key, p) {
    var s = dicts[cur] && dicts[cur][key];
    if (s == null) s = dicts.en && dicts.en[key];
    if (s == null) return key;
    if (p) s = s.replace(/\{(\w+)\}/g, function (m, k) { return p[k] != null ? p[k] : m; });
    return s;
  };
  // Localized data value: either a plain string or {ja:'…', en:'…'}.
  GQ.L = function (v) {
    if (v == null) return '';
    if (typeof v === 'string') return v;
    return v[cur] || v.en || v.ja || '';
  };

  // ---------- utilities ----------
  GQ.$ = function (sel, root) { return (root || document).querySelector(sel); };
  GQ.$$ = function (sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); };

  var ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  GQ.esc = function (s) {
    if (s == null) return '';
    s = String(s);
    return /[&<>"']/.test(s) ? s.replace(/[&<>"']/g, function (c) { return ESC[c]; }) : s;
  };
  GQ.escRe = function (s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); };

  GQ.debounce = function (fn, ms) {
    var h = 0;
    return function () {
      var self = this, args = arguments;
      clearTimeout(h);
      h = setTimeout(function () { fn.apply(self, args); }, ms);
    };
  };

  GQ.fmt = function (n) {
    if (n == null || isNaN(n)) return '–';
    return Number(n).toLocaleString(cur === 'ja' ? 'ja-JP' : 'en-US');
  };
  GQ.fmtDec = function (n, d) {
    if (n == null || isNaN(n)) return '–';
    return Number(n).toFixed(d == null ? 2 : d);
  };
  GQ.uid = function () {
    return Date.now().toString(36) + Math.floor(Math.random() * 0x7fffffff).toString(36);
  };
  GQ.fmtDate = function (iso) {
    if (!iso) return '';
    var d = new Date(iso);
    function z(n) { return n < 10 ? '0' + n : '' + n; }
    return d.getFullYear() + '-' + z(d.getMonth() + 1) + '-' + z(d.getDate()) + ' ' + z(d.getHours()) + ':' + z(d.getMinutes());
  };

  GQ.download = function (name, parts, mime) {
    var blob = parts instanceof Blob ? parts : new Blob([].concat(parts), { type: mime || 'application/octet-stream' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  };

  GQ.csvCell = function (v) {
    v = v == null ? '' : String(v);
    return /[",\r\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v;
  };

  // ---------- text rendering (tags, search hits, issue ranges) ----------
  // ---------- tags ----------
  // What a tag is (opening / closing / on its own), which number its icon carries and what it does to the text between a pair.
  var tagOwn = null, tagEng = null;
  // the open project's own tags (see tagRules in worker.js); null = the built-in tags only
  GQ.setTagPatterns = function (list) { tagOwn = list && list.length ? list : null; tagEng = null; };
  function engine() { return tagEng || (tagEng = GQ.tagEngine(tagOwn)); }
  GQ.tagRe = function () { var re = engine().re; re.lastIndex = 0; return re; };

  var FX_NAME = { b: 'b', strong: 'b', i: 'i', em: 'i', u: 'u', s: 's', strike: 's', del: 's' };
  var VOID_NAME = { br: 1, hr: 1, img: 1, input: 1, wbr: 1, col: 1, area: 1, meta: 1, link: 1 };
  function colorOf(v) {             // a colour that is safe to put into a style attribute, or ''
    v = (v || '').replace(/^["']|["']$/g, '');
    if (/^#?(?:[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(v) || /^#[0-9a-fA-F]{3,4}$/.test(v)) return v.charAt(0) === '#' ? v : '#' + v;
    return /^[a-zA-Z]{3,20}$/.test(v) ? v : '';
  }
  // list: the project's own tags. -> { re, kind(tag text) -> { k: 0 on its own | 1 opening | 2 closing, name, icon, fx, color } }
  GQ.tagEngine = function (list) {
    var rules = GQ.wk.tagRules(list).map(function (r) {
      return { o: new RegExp('^(?:' + r.o + ')$'), c: r.c ? new RegExp('^(?:' + r.c + ')$') : null, e: r.e };
    });
    function kind(g) {
      var m, k, r;
      for (k = 0; k < rules.length; k++) {
        r = rules[k];
        if ((m = r.o.exec(g))) return { k: r.c ? 1 : 0, name: '#' + k, icon: !!r.c, fx: r.e, color: r.e === 'color' ? colorOf(m[1]) : '' };
        if (r.c && r.c.test(g)) return { k: 2, name: '#' + k, icon: true, fx: '', color: '' };
      }
      if ((m = /^<\/([A-Za-z0-9][\w:.-]*)\s*>$/.exec(g))) return { k: 2, name: m[1].toLowerCase(), icon: true, fx: '', color: '' };
      if ((m = /^<([A-Za-z0-9_]*)\}$/.exec(g))) return { k: 2, name: '{' + m[1], icon: true, fx: '', color: '' };
      if ((m = /^\{([A-Za-z0-9_]*)>$/.exec(g))) return { k: 1, name: '{' + m[1], icon: true, fx: '', color: '' };
      if ((m = /^<([A-Za-z0-9][\w:.-]*)(?:=([^<>\s]*))?(\s[^<>]*?)?(\/?)>$/.exec(g))) {
        var name = m[1].toLowerCase(), fx = FX_NAME[name] || '', color = '', c;
        if (name === 'br') return { k: 0, name: '', icon: true, fx: 'br', color: '' };
        if (m[4] || VOID_NAME[name]) return { k: 0, name: '', icon: true, fx: '', color: '' };
        if (name === 'color') color = colorOf(m[2]);
        else if ((name === 'font' || name === 'span') && (c = /color\s*[=:]\s*["']?\s*([#\w]+)/i.exec(m[3] || ''))) color = colorOf(c[1]);
        if (color) fx = 'color';
        return { k: 1, name: name, icon: true, fx: fx, color: color };
      }
      // placeholders ({0}, %s, {{name}}) stay readable text; a literal \n is a line break
      return { k: 0, name: '', icon: false, fx: g === '\\n' ? 'br' : '', color: '' };
    }
    return { re: new RegExp(GQ.wk.tagSource(list), 'g'), kind: kind };
  };
  // The tags of a text in order, each with its place (at, end), its text (raw) and the index of its partner (pair, -1 = none).
  GQ.tagScan = function (text, eng) {
    eng = eng || engine();
    var re = eng.re, out = [], stack = [], m, i, j;
    re.lastIndex = 0;
    while ((m = re.exec(text))) {
      if (!m[0].length) { re.lastIndex++; continue; }
      var g = eng.kind(m[0]);
      g.at = m.index; g.end = m.index + m[0].length; g.raw = m[0]; g.pair = -1;
      out.push(g);
    }
    for (i = 0; i < out.length; i++) {
      if (out[i].k === 1) stack.push(i);
      else if (out[i].k === 2) {
        for (j = stack.length - 1; j >= 0; j--) if (out[stack[j]].name === out[i].name) break;
        if (j >= 0) { out[i].pair = stack[j]; out[stack[j]].pair = i; stack.length = j; }
      }
    }
    return out;
  };
  function ownNo(raw) { var m = /^<\/?(\d+)\/?>$|^\{(\d+)>$|^<(\d+)\}$/.exec(raw); return m ? +(m[1] || m[2] || m[3]) : 0; }
  // Icon numbers. Tags that are numbers already (<1>) keep theirs, the others are counted in the order they appear.
  // other = true: the text is numbered after another one (the target after its source); what that one does not have is marked.
  function numberTags(tags, no, other) {
    var next = no.next, i, g, n;
    for (i = 0; i < tags.length; i++) {
      g = tags[i];
      if (!g.icon) continue;
      if (g.k === 2 && g.pair >= 0) { g.n = tags[g.pair].n; g.extra = tags[g.pair].extra; }
      else if (no.map[g.raw] != null) g.n = no.map[g.raw];
      else { g.n = ownNo(g.raw) || next++; g.extra = other; }
      if (!other && no.map[g.raw] == null) no.map[g.raw] = g.n;
    }
    if (!other) no.next = next;
  }
  function newNumbering(tags) {
    var no = { map: Object.create(null), next: 1 }, n;
    for (var i = 0; i < tags.length; i++) if (tags[i].icon && (n = ownNo(tags[i].raw)) >= no.next) no.next = n + 1;
    return no;
  }
  // The numbering of a source text, to render its target with (o.tagNo); null when it has no tags.
  GQ.tagNo = function (text) {
    var tags = GQ.tagScan(text);
    if (!tags.length) return null;
    var no = newNumbering(tags);
    numberTags(tags, no, false);
    return no;
  };

  // Returns HTML whose textContent is exactly `text`, so DOM selections map 1:1 to string offsets. That is why a tag
  // is never taken out: as an icon its text is still there, only not shown (CSS, see .tags-icon).
  // o.hl: global RegExp to highlight, o.marks: [[start, end, className], …], o.tagNo: numbering from GQ.tagNo,
  // o.engine: tags other than the open project's (the preview in the settings)
  GQ.renderText = function (text, o) {
    if (!text) return '';
    var tags = GQ.tagScan(text, o && o.engine), iv = [], m, i, g;
    if (tags.length) {
      if (o && o.tagNo) numberTags(tags, o.tagNo, true); else numberTags(tags, newNumbering(tags), false);
      for (i = 0; i < tags.length; i++) {
        g = tags[i];
        iv.push([g.at, g.end, 'tg', g]);
        // what a pair does to the text between its two tags
        if (g.k === 1 && g.pair >= 0 && g.fx && g.fx !== 'br' && (g.fx !== 'color' || g.color)) {
          iv.push([g.end, tags[g.pair].at, 'fx-' + (g.fx === 'color' ? 'c' : g.fx), null, g.color]);
        }
      }
    }
    if (o && o.hl) {
      var c = 0;
      o.hl.lastIndex = 0;
      while ((m = o.hl.exec(text)) && c++ < 200) {
        if (!m[0].length) { o.hl.lastIndex++; continue; }
        iv.push([m.index, m.index + m[0].length, 'hit']);
      }
    }
    if (o && o.marks) for (i = 0; i < o.marks.length; i++) iv.push(o.marks[i]);
    if (!iv.length) return GQ.esc(text);
    var len = text.length, set = {}, pts = [0, len];
    set[0] = set[len] = 1;
    for (i = 0; i < iv.length; i++) {
      var a = Math.max(0, Math.min(len, iv[i][0])), b = Math.max(0, Math.min(len, iv[i][1]));
      iv[i][0] = a; iv[i][1] = b;
      if (!set[a]) { set[a] = 1; pts.push(a); }
      if (!set[b]) { set[b] = 1; pts.push(b); }
    }
    pts.sort(function (x, y) { return x - y; });
    var out = '';
    for (i = 0; i < pts.length - 1; i++) {
      var s = pts[i], e = pts[i + 1], cls = '', tag = null, col = '';
      for (var k = 0; k < iv.length; k++) {
        if (iv[k][0] <= s && iv[k][1] >= e && iv[k][1] > iv[k][0]) {
          cls += ' ' + iv[k][2];
          if (iv[k][3]) tag = iv[k];
          if (iv[k][4]) col = iv[k][4];
        }
      }
      var seg = GQ.esc(text.slice(s, e)), attr = '';
      if (!cls) { out += seg; continue; }
      if (tag) {
        g = tag[3];
        // other marks may cut a tag into pieces: the icon goes on the first one, the line break after the last one
        if (g.icon) {
          cls += ' tg-' + 'aoc'.charAt(g.k) + (g.extra ? ' tg-new' : '');
          if (s === tag[0]) attr = ' data-n="' + g.n + '" title="' + GQ.esc(g.raw) + '"'; else cls += ' tg-x';
        }
        if (g.fx === 'br' && e === tag[1]) cls += ' tg-br';
      }
      if (col) attr += ' style="--fx:' + col + '"';
      out += '<span class="' + cls.slice(1) + '"' + attr + '>' + seg + '</span>';
    }
    return out;
  };

  // Character diff (LCS) for showing corrected targets. Falls back to whole-string replace for huge inputs.
  GQ.diffHtml = function (a, b) {
    var esc = GQ.esc, n = a.length, m = b.length;
    if (a === b) return esc(a);
    if (n * m > 4000000) return '<del>' + esc(a) + '</del><ins>' + esc(b) + '</ins>';
    var pre = 0;
    while (pre < n && pre < m && a.charCodeAt(pre) === b.charCodeAt(pre)) pre++;
    var suf = 0;
    while (suf < n - pre && suf < m - pre && a.charCodeAt(n - 1 - suf) === b.charCodeAt(m - 1 - suf)) suf++;
    var x = a.slice(pre, n - suf), y = b.slice(pre, m - suf), w = y.length + 1, i, j;
    var dp = new Uint16Array((x.length + 1) * w);
    for (i = x.length - 1; i >= 0; i--) {
      for (j = y.length - 1; j >= 0; j--) {
        dp[i * w + j] = x.charCodeAt(i) === y.charCodeAt(j) ? dp[(i + 1) * w + j + 1] + 1
          : Math.max(dp[(i + 1) * w + j], dp[i * w + j + 1]);
      }
    }
    var out = esc(a.slice(0, pre)), mode = '', buf = '';
    function flush(next) {
      if (mode === next) return;
      if (buf) out += mode ? '<' + mode + '>' + esc(buf) + '</' + mode + '>' : esc(buf);
      buf = ''; mode = next;
    }
    i = 0; j = 0;
    while (i < x.length || j < y.length) {
      if (i < x.length && j < y.length && x.charCodeAt(i) === y.charCodeAt(j)) { flush(''); buf += x.charAt(i); i++; j++; }
      else if (j < y.length && (i >= x.length || dp[i * w + j + 1] >= dp[(i + 1) * w + j])) { flush('ins'); buf += y.charAt(j); j++; }
      else { flush('del'); buf += x.charAt(i); i++; }
    }
    flush('end');
    return out + esc(a.slice(n - suf));
  };
})(window);
