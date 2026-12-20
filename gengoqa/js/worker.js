/* Heavy lifting: file parsers (XLIFF 1.2/2.0, mxliff, mqxliff, sdlxliff, TMX, CSV/TSV, XLSX) and automatic QA checks.
   The whole body is one self-contained function so it can run inside a Blob-URL Web Worker
   (pages opened from file:// cannot load worker scripts by path) and also on the main thread as a fallback. */
(function (GQ) {
  'use strict';

  GQ.workerBody = function (S) {
    'use strict';
    S.plug = S.plug || [];        // plugin QA checks: { type, setup, run } (added by js/plugins.js)
    S.ptask = S.ptask || {};      // plugin background tasks: name -> function (data, S, progress)

    // ---------- tags / placeholders ----------
    var TAG_SRC = [
      /<\/?[A-Za-z][\w:.-]*(?:=[^<>\s]*)?(?:\s+[^<>]*)?\/?>/,   // <b> </b> <br/> <a href="…"> <color=#ff0000>
      /<\/?\d+\/?>/,                               // <1> </1> <1/>  (inline codes converted on import)
      /\{[A-Za-z0-9_]*>|<[A-Za-z0-9_]*\}/,         // Memsource/Phrase {1> <1} {b> <b}
      /\{\{[^{}\n]{0,40}\}\}/,                     // {{name}}
      /\{[A-Za-z0-9_.$-]{0,40}\}/,                 // {0} {name}
      /%(?:\d+\$)?[sdif@](?![A-Za-z])/,            // %s %d %1$s %@
      /\\[ntr]/                                    // literal \n \t \r
    ].map(function (r) { return r.source; }).join('|');
    S.TAG_SRC = TAG_SRC;
    // The project's own tags: [{ o: opening tag or a tag on its own, c: closing tag or '', e: effect }], all regular expression sources.
    // A plain string (how they were first stored) is a tag on its own.
    function tagRules(list) {
      return (list || []).map(function (r) { return typeof r === 'string' ? { o: r, c: '', e: '' } : { o: r.o || '', c: r.c || '', e: r.e || '' }; })
        .filter(function (r) { return r.o; });
    }
    S.tagRules = tagRules;
    // They come first, so that they win over the built-in ones.
    function tagSource(own) {
      var src = [];
      tagRules(own).forEach(function (r) { src.push('(?:' + r.o + ')'); if (r.c) src.push('(?:' + r.c + ')'); });
      return src.length ? src.join('|') + '|' + TAG_SRC : TAG_SRC;
    }
    S.tagSource = tagSource;

    // ---------- small XML helpers (string scanning; no DOM so 100MB+ files stay cheap) ----------
    function decodeEnt(s) {
      if (s.indexOf('&') < 0) return s;
      return s.replace(/&(#x[0-9a-fA-F]+|#\d+|lt|gt|amp|quot|apos);/g, function (m, e) {
        switch (e) {
          case 'lt': return '<'; case 'gt': return '>'; case 'amp': return '&';
          case 'quot': return '"'; case 'apos': return "'";
        }
        var cp = e.charAt(1) === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
        try { return String.fromCodePoint(cp); } catch (x) { return m; }
      });
    }
    var attrRe = {};
    function attr(tag, name) {
      var re = attrRe[name] || (attrRe[name] =
        new RegExp('\\s' + name.replace(/[.:-]/g, '\\$&') + '\\s*=\\s*(?:"([^"]*)"|\'([^\']*)\')'));
      var m = re.exec(tag);
      return m ? decodeEnt(m[1] != null ? m[1] : m[2]) : null;
    }
    // Inner XML of the first <name …>…</name>; '' for <name/>; null when absent.
    function inner(body, name) {
      var open = '<' + name, a = body.indexOf(open);
      while (a >= 0) {
        var ch = body.charCodeAt(a + open.length);
        if (ch === 62 || ch === 47 || ch === 32 || ch === 9 || ch === 10 || ch === 13) break;
        a = body.indexOf(open, a + 1);
      }
      if (a < 0) return null;
      var ge = body.indexOf('>', a);
      if (ge < 0) return null;
      if (body.charCodeAt(ge - 1) === 47) return '';
      var b = body.indexOf('</' + name + '>', ge);
      return b < 0 ? null : body.slice(ge + 1, b);
    }

    // Inline XML -> plain text with compact numbered codes: <1> … </1>, <2/>.
    // `ids` is shared by source and target of one unit so the same code gets the same number.
    function inlineToText(xml, ids) {
      if (xml == null) return '';
      if (xml.indexOf('<') < 0) return decodeEnt(xml);
      if (xml.indexOf('<![CDATA[') >= 0) {
        xml = xml.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, function (m, c) {
          return c.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
        });
      }
      if (xml.indexOf('<!--') >= 0) xml = xml.replace(/<!--[\s\S]*?-->/g, '');
      var stack = [];
      function num(key) {
        if (ids.map[key] == null) ids.map[key] = String(++ids.n);
        return ids.map[key];
      }
      function ref(a) { return attr(a, 'startRef') || attr(a, 'rid') || attr(a, 'i') || attr(a, 'id') || attr(a, 'x'); }
      xml = xml.replace(
        /<(bpt|ept|ph|it|sc|ec|x|bx|ex)\b([^>]*?)(?:\/>|>([\s\S]*?)<\/\1\s*>)|<(g|pc)\b([^>]*?)(\/?)>|<\/(g|pc)\s*>|<\/?(?:mrk|sub|cp|sm|em|mq:[\w-]+|m:[\w-]+|sdl:[\w-]+)\b[^>]*>/g,
        function (m, t1, a1, c1, t2, a2, sc2, t3) {
          var n;
          if (t1) {
            a1 = ' ' + a1;
            if (t1 === 'bpt' || t1 === 'sc' || t1 === 'bx') return '\uE000' + num('p:' + ref(a1)) + '\uE002';
            if (t1 === 'ept' || t1 === 'ec' || t1 === 'ex') return '\uE001' + num('p:' + ref(a1)) + '\uE002';
            return '\uE000' + num('s:' + (attr(a1, 'id') || attr(a1, 'x') || ('#' + ids.n))) + '\uE003';
          }
          if (t2) {
            n = num('p:' + ref(' ' + a2));
            if (sc2) return '\uE000' + n + '\uE003';
            stack.push(n);
            return '\uE000' + n + '\uE002';
          }
          if (t3) { n = stack.pop(); return n ? '\uE001' + n + '\uE002' : ''; }
          return '';
        });
      return decodeEnt(xml).replace(/[\uE000-\uE003]/g, function (c) {
        return c === '\uE000' ? '<' : c === '\uE001' ? '</' : c === '\uE002' ? '>' : '/>';
      });
    }

    // <mrk mtype="seg" mid="…"> pieces (sdlxliff and other segmented XLIFF 1.2), nesting-aware.
    function segMrks(xml) {
      var out = [], pos = 0;
      while (true) {
        var a = xml.indexOf('<mrk', pos);
        if (a < 0) break;
        var ge = xml.indexOf('>', a);
        if (ge < 0) break;
        var head = xml.slice(a, ge + 1);
        if (!/\smtype\s*=\s*["']seg["']/.test(head)) { pos = ge + 1; continue; }
        if (head.charAt(head.length - 2) === '/') { out.push({ mid: attr(head, 'mid'), inner: '' }); pos = ge + 1; continue; }
        var depth = 1, p = ge + 1, end = -1;
        while (depth > 0) {
          var o = xml.indexOf('<mrk', p), c = xml.indexOf('</mrk>', p);
          if (c < 0) break;
          if (o >= 0 && o < c) {
            var oge = xml.indexOf('>', o);
            if (xml.charAt(oge - 1) !== '/') depth++;
            p = oge + 1;
          } else {
            depth--;
            if (depth === 0) end = c;
            p = c + 6;
          }
        }
        if (end < 0) break;
        out.push({ mid: attr(head, 'mid'), inner: xml.slice(ge + 1, end) });
        pos = end + 6;
      }
      return out;
    }

    // ---------- word count ----------
    // CJK characters count as one each; Latin/Cyrillic/etc. runs count as one word. Tags are ignored.
    var stripTagRe = new RegExp(TAG_SRC, 'g');
    function countWords(s, re) {      // re: the tag expression to use when the project has patterns of its own
      if (!s) return 0;
      if (re) s = s.replace(re, ' ');
      else if (s.indexOf('<') >= 0 || s.indexOf('{') >= 0 || s.indexOf('%') >= 0 || s.indexOf('\\') >= 0) s = s.replace(stripTagRe, ' ');
      var n = 0, inWord = false;
      for (var i = 0; i < s.length; i++) {
        var c = s.charCodeAt(i);
        if ((c >= 0x3040 && c <= 0x30ff) || (c >= 0x3400 && c <= 0x4dbf) || (c >= 0x4e00 && c <= 0x9fff) ||
            (c >= 0xf900 && c <= 0xfaff) || (c >= 0xff66 && c <= 0xff9f) || (c >= 0xac00 && c <= 0xd7af)) {
          if (c !== 0x30fb) n++;
          inWord = false;
        } else if ((c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) ||
                   (c >= 0xc0 && c <= 0x1fff && c !== 0xd7 && c !== 0xf7) || (c >= 0xff10 && c <= 0xff5a) ||
                   (inWord && (c === 39 || c === 0x2019))) {
          if (!inWord) { n++; inWord = true; }
        } else inWord = false;
      }
      return n;
    }
    S.countWords = countWords;

    function newOut() { return { src: [], tgt: [], key: [], note: [], ext: {}, extN: 0 }; }
    // Extra columns read from the file (XLIFF attributes and <context>s, unmapped table columns), shown as optional
    // editor columns: name -> one value per segment. Set after the segment has been pushed.
    var EXT_MAX = 30, EXT_SKIP = /^(id|name|resname|translate|xml:space|xml:lang|xmlns(:.*)?|m:para-id|mq:segmentguid|sdl:\w*id)$/i;
    function addExt(out, name, val) {
      if (val == null || val === '') return;
      var a = out.ext[name];
      if (!a) { if (out.extN >= EXT_MAX) return; a = out.ext[name] = []; out.extN++; }
      a[out.src.length - 1] = String(val).slice(0, 1000);
    }
    function attrList(head, l) {        // [[name, value], …] of a start tag, minus the ones that are IDs or plumbing
      var re = /([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g, m;
      head = head.replace(/^<[\w:.-]+/, '');
      while ((m = re.exec(head))) if (!EXT_SKIP.test(m[1])) l.push([m[1], decodeEnt(m[2] != null ? m[2] : m[3])]);
      return l;
    }
    function pushExt(out, l) { for (var k = 0; k < l.length; k++) addExt(out, l[k][0], l[k][1]); }
    function finishExt(out, n) {
      var ext = out.ext, keep = {}, any = false;
      for (var name in ext) {
        var a = ext[name], full = new Array(n), first = a[0] == null ? '' : a[0], same = true;
        for (var i = 0; i < n; i++) { var v = a[i] == null ? '' : a[i]; full[i] = v; if (v !== first) same = false; }
        if (same) continue;                 // the same value on every segment says nothing
        keep[name] = full; any = true;
      }
      if (any) out.ext = keep; else delete out.ext;
      delete out.extN;
    }
    function finish(out) {
      var n = out.src.length, w = new Uint32Array(n);
      for (var i = 0; i < n; i++) w[i] = countWords(out.src[i]);
      out.words = w;
      out.count = n;
      finishExt(out, n);
      return { result: out, transfer: [w.buffer] };
    }

    // ---------- text decoding ----------
    function decodeText(buf) {
      var b = new Uint8Array(buf);
      if (b.length >= 3 && b[0] === 0xEF && b[1] === 0xBB && b[2] === 0xBF) return new TextDecoder('utf-8').decode(b.subarray(3));
      if (b.length >= 2 && b[0] === 0xFF && b[1] === 0xFE) return new TextDecoder('utf-16le').decode(b.subarray(2));
      if (b.length >= 2 && b[0] === 0xFE && b[1] === 0xFF) return new TextDecoder('utf-16be').decode(b.subarray(2));
      try { return new TextDecoder('utf-8', { fatal: true }).decode(b); }
      catch (e) { return new TextDecoder('shift_jis').decode(b); }   // legacy Japanese CSV
    }

    // ---------- XLIFF ----------
    function parseXliff12(text, out, progress) {
      var pos = 0, cnt = 0, len = text.length;
      while (true) {
        var a = text.indexOf('<trans-unit', pos);
        if (a < 0) break;
        var ge = text.indexOf('>', a);
        if (ge < 0) break;
        var head = text.slice(a, ge + 1);
        if (head.charAt(head.length - 2) === '/') { pos = ge + 1; continue; }
        var b = text.indexOf('</trans-unit>', ge);
        if (b < 0) break;
        var body = text.slice(ge + 1, b);
        pos = b + 13;
        if (attr(head, 'translate') === 'no') continue;
        if (body.indexOf('<alt-trans') >= 0) body = body.replace(/<alt-trans\b[\s\S]*?<\/alt-trans>/g, '');
        var key = attr(head, 'resname') || attr(head, 'id') || '';
        var note = inner(body, 'note');
        note = note ? inlineToText(note, { map: {}, n: 0 }).trim() : '';
        var xa = attrList(head, []), tm0 = /<target\b[^>]*>/.exec(body), cg = /<context(\s[^>]*)>([\s\S]*?)<\/context>/g, cm0;
        if (tm0) attrList(tm0[0], xa);
        while ((cm0 = cg.exec(body))) xa.push(['context:' + (attr('<c ' + cm0[1] + '>', 'context-type') || '?'), decodeEnt(cm0[2]).trim()]);
        var segSrc = body.indexOf('<seg-source') >= 0 ? inner(body, 'seg-source') : null;
        var tgt = inner(body, 'target');
        if (segSrc != null && /\smtype\s*=\s*["']seg["']/.test(segSrc)) {
          var sm = segMrks(segSrc), tm = tgt ? segMrks(tgt) : [], byMid = {}, k;
          for (k = 0; k < tm.length; k++) byMid[tm[k].mid] = tm[k].inner;
          for (k = 0; k < sm.length; k++) {
            var ids = { map: {}, n: 0 };
            out.src.push(inlineToText(sm[k].inner, ids));
            out.tgt.push(inlineToText(byMid[sm[k].mid] != null ? byMid[sm[k].mid] : '', ids));
            out.key.push(sm.length > 1 ? key + '#' + sm[k].mid : key);
            out.note.push(note);
            pushExt(out, xa);
          }
        } else {
          var src = inner(body, 'source');
          if (src == null) continue;
          var id2 = { map: {}, n: 0 };
          out.src.push(inlineToText(src, id2));
          out.tgt.push(inlineToText(tgt || '', id2));
          out.key.push(key);
          out.note.push(note);
          pushExt(out, xa);
        }
        if ((++cnt & 8191) === 0) progress(pos / len);
      }
    }
    function parseXliff2(text, out, progress) {
      var pos = 0, cnt = 0, len = text.length;
      while (true) {
        var a = text.indexOf('<unit', pos);
        if (a < 0) break;
        var ge = text.indexOf('>', a);
        if (ge < 0) break;
        var head = text.slice(a, ge + 1);
        var b = text.indexOf('</unit>', ge);
        if (b < 0) break;
        var body = text.slice(ge + 1, b);
        pos = b + 7;
        var key = attr(head, 'name') || attr(head, 'id') || '';
        var note = inner(body, 'note');
        note = note ? decodeEnt(note).trim() : '';
        var p = 0, k = 0, ids = { map: {}, n: 0 }, ua = attrList(head, []);
        while (true) {
          var sa = body.indexOf('<segment', p);
          if (sa < 0) break;
          var sge = body.indexOf('>', sa), sb = body.indexOf('</segment>', sge);
          if (sge < 0 || sb < 0) break;
          var sbody = body.slice(sge + 1, sb);
          p = sb + 10;
          var src = inner(sbody, 'source');
          if (src == null) continue;
          out.src.push(inlineToText(src, ids));
          out.tgt.push(inlineToText(inner(sbody, 'target') || '', ids));
          out.key.push(k ? key + '#' + (k + 1) : key);
          out.note.push(note);
          pushExt(out, attrList(body.slice(sa, sge + 1), ua.slice()));
          k++;
        }
        if ((++cnt & 8191) === 0) progress(pos / len);
      }
    }

    // ---------- TMX ----------
    function parseTmx(text, out, opt, progress) {
      var pos = 0, cnt = 0, len = text.length;
      var hdr = text.slice(0, 5000), hm = /<header\b[^>]*>/.exec(hdr);
      var hsrc = hm ? (attr(hm[0], 'srclang') || '') : '';
      var wantS = (opt.srcLang || hsrc || '').toLowerCase(), wantT = (opt.tgtLang || '').toLowerCase();
      function match(lang, want) {
        if (!want || !lang) return false;
        lang = lang.toLowerCase();
        return lang === want || lang.split(/[-_]/)[0] === want.split(/[-_]/)[0];
      }
      while (true) {
        var a = text.indexOf('<tu', pos);
        if (a < 0) break;
        var ch = text.charCodeAt(a + 3);
        if (!(ch === 62 || ch === 32 || ch === 9 || ch === 10 || ch === 13)) { pos = a + 3; continue; }
        var ge = text.indexOf('>', a), b = text.indexOf('</tu>', ge);
        if (ge < 0 || b < 0) break;
        var head = text.slice(a, ge + 1), body = text.slice(ge + 1, b);
        pos = b + 5;
        var tuvs = [], p = 0;
        while (true) {
          var ta = body.indexOf('<tuv', p);
          if (ta < 0) break;
          var tge = body.indexOf('>', ta), tb = body.indexOf('</tuv>', tge);
          if (tge < 0 || tb < 0) break;
          var th = body.slice(ta, tge + 1);
          tuvs.push({ lang: attr(th, 'xml:lang') || attr(th, 'lang') || '', seg: inner(body.slice(tge + 1, tb), 'seg') || '' });
          p = tb + 6;
        }
        if (!tuvs.length) continue;
        var si = -1, ti = -1, k;
        for (k = 0; k < tuvs.length; k++) if (match(tuvs[k].lang, wantS)) { si = k; break; }
        if (si < 0) si = 0;
        for (k = 0; k < tuvs.length; k++) if (k !== si && match(tuvs[k].lang, wantT)) { ti = k; break; }
        if (ti < 0) for (k = 0; k < tuvs.length; k++) if (k !== si) { ti = k; break; }
        var ids = { map: {}, n: 0 };
        out.src.push(inlineToText(tuvs[si].seg, ids));
        out.tgt.push(ti >= 0 ? inlineToText(tuvs[ti].seg, ids) : '');
        out.key.push(attr(head, 'tuid') || '');
        out.note.push('');
        if ((++cnt & 8191) === 0) progress(pos / len);
      }
    }

    // ---------- TBX (term bases): every source term x target term of an entry becomes one pair ----------
    function parseTbx(text, out, opt) {
      var wantS = (opt.srcLang || '').toLowerCase(), wantT = (opt.tgtLang || '').toLowerCase();
      function match(lang, want) {
        if (!want || !lang) return false;
        lang = lang.toLowerCase();
        return lang === want || lang.split(/[-_]/)[0] === want.split(/[-_]/)[0];
      }
      var entryRe = /<(termEntry|conceptEntry)\b[^>]*>([\s\S]*?)<\/\1>/g, m;
      while ((m = entryRe.exec(text))) {
        var body = m[2], sets = [], sm, setRe = /<(langSet|langSec)\b([^>]*)>([\s\S]*?)<\/\1>/g;
        while ((sm = setRe.exec(body))) {
          var terms = [], tm, termRe = /<term\b[^>]*>([\s\S]*?)<\/term>/g;
          while ((tm = termRe.exec(sm[3]))) { var term = inlineToText(tm[1], { map: {}, n: 0 }).trim(); if (term) terms.push(term); }
          if (terms.length) sets.push({ lang: attr(' ' + sm[2], 'xml:lang') || attr(' ' + sm[2], 'lang') || '', terms: terms });
        }
        if (sets.length < 2) continue;
        var si = -1, ti = -1, k;
        for (k = 0; k < sets.length; k++) if (match(sets[k].lang, wantS)) { si = k; break; }
        if (si < 0) si = 0;
        for (k = 0; k < sets.length; k++) if (k !== si && match(sets[k].lang, wantT)) { ti = k; break; }
        if (ti < 0) for (k = 0; k < sets.length; k++) if (k !== si) { ti = k; break; }
        var nm = /<(?:descrip|note)\b[^>]*>([\s\S]*?)<\/(?:descrip|note)>/.exec(body), note = nm ? inlineToText(nm[1], { map: {}, n: 0 }).trim() : '';
        sets[si].terms.forEach(function (a) {
          sets[ti].terms.forEach(function (b) { out.src.push(a); out.tgt.push(b); out.key.push(''); out.note.push(note); });
        });
      }
    }

    function parseFile(msg, progress) {
      var text = decodeText(msg.buf), out = newOut(), headTxt = text.slice(0, 6000);
      if (/<(martif|tbx)\b/i.test(headTxt)) parseTbx(text, out, msg.opt || {});
      else if (/<tmx\b/.test(headTxt)) parseTmx(text, out, msg.opt || {}, progress);
      else if (/<xliff\b[^>]*\sversion\s*=\s*["']2/.test(headTxt)) parseXliff2(text, out, progress);
      else parseXliff12(text, out, progress);
      return finish(out);
    }

    // ---------- CSV / TSV ----------
    function detectDelimiter(text) {
      var sample = text.slice(0, 20000), best = ',', bestN = 0;
      ['\t', ',', ';'].forEach(function (d) {
        var n = 0, q = false;
        for (var i = 0; i < sample.length; i++) {
          var c = sample.charAt(i);
          if (c === '"') q = !q; else if (!q && c === d) n++;
        }
        if (n > bestN) { bestN = n; best = d; }
      });
      return best;
    }
    function parseDelimited(text, d) {
      var rows = [], row = [], i = 0, n = text.length, dc = d.charCodeAt(0), val, j;
      while (i < n) {
        if (text.charCodeAt(i) === 34) {
          var s = '';
          j = i + 1;
          while (true) {
            var q = text.indexOf('"', j);
            if (q < 0) { s += text.slice(j); j = n; break; }
            s += text.slice(j, q);
            if (text.charCodeAt(q + 1) === 34) { s += '"'; j = q + 2; } else { j = q + 1; break; }
          }
          val = s; i = j;
        } else {
          j = i;
          while (j < n) { var cc = text.charCodeAt(j); if (cc === dc || cc === 10 || cc === 13) break; j++; }
          val = text.slice(i, j); i = j;
        }
        row.push(val);
        if (i >= n) break;
        var e = text.charCodeAt(i);
        if (e === dc) { i++; if (i >= n) row.push(''); continue; }
        if (e === 13) { i++; if (text.charCodeAt(i) === 10) i++; }
        else if (e === 10) i++;
        else continue;   // stray characters after a closing quote: keep reading the same row
        rows.push(row); row = [];
      }
      if (row.length) rows.push(row);
      return rows;
    }

    // ---------- XLSX (ZIP + SpreadsheetML, using the browser's native DecompressionStream) ----------
    function unzip(buf, wanted) {
      var dv = new DataView(buf), n = buf.byteLength, eocd = -1, i;
      for (i = n - 22; i >= Math.max(0, n - 22 - 65535); i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
      if (eocd < 0) throw new Error('not a zip file');
      var cnt = dv.getUint16(eocd + 10, true), off = dv.getUint32(eocd + 16, true), td = new TextDecoder(), jobs = [], files = {};
      for (var k = 0; k < cnt; k++) {
        if (dv.getUint32(off, true) !== 0x02014b50) break;
        var method = dv.getUint16(off + 10, true), csize = dv.getUint32(off + 20, true);
        var nl = dv.getUint16(off + 28, true), el = dv.getUint16(off + 30, true), cl = dv.getUint16(off + 32, true);
        var lho = dv.getUint32(off + 42, true), name = td.decode(new Uint8Array(buf, off + 46, nl));
        off += 46 + nl + el + cl;
        if (!wanted(name)) continue;
        var start = lho + 30 + dv.getUint16(lho + 26, true) + dv.getUint16(lho + 28, true);
        var data = new Uint8Array(buf, start, csize);
        (function (name, data, method) {
          if (method === 0) { files[name] = data; return; }
          jobs.push(new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw')))
            .arrayBuffer().then(function (ab) { files[name] = new Uint8Array(ab); }));
        })(name, data, method);
      }
      return Promise.all(jobs).then(function () { return files; });
    }
    function xlsxText(xml) {   // concatenated <t> runs, without phonetic (furigana) runs
      if (xml.indexOf('<rPh') >= 0) xml = xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, '');
      var s = '', m, re = /<t(?:\s[^>\/]*)?(?:\/>|>([\s\S]*?)<\/t>)/g;
      while ((m = re.exec(xml))) if (m[1]) s += m[1];
      s = decodeEnt(s);
      if (s.indexOf('_x') >= 0) s = s.replace(/_x([0-9A-Fa-f]{4})_/g, function (m0, h) { return String.fromCharCode(parseInt(h, 16)); });
      return s.replace(/\r\n?/g, '\n');
    }
    function xlsxRows(files) {
      var td = new TextDecoder(), ss = [], x, p, a, ge, b;
      if (files['xl/sharedStrings.xml']) {
        x = td.decode(files['xl/sharedStrings.xml']); p = 0;
        while (true) {
          a = x.indexOf('<si', p);
          if (a < 0) break;
          ge = x.indexOf('>', a);
          if (x.charCodeAt(ge - 1) === 47) { ss.push(''); p = ge + 1; continue; }
          b = x.indexOf('</si>', ge);
          if (b < 0) break;
          ss.push(xlsxText(x.slice(ge + 1, b)));
          p = b + 5;
        }
      }
      var names = Object.keys(files).filter(function (f) { return /^xl\/worksheets\/[^\/]+\.xml$/.test(f); });
      names.sort(function (m, n) { return (parseInt(m.replace(/\D/g, ''), 10) || 0) - (parseInt(n.replace(/\D/g, ''), 10) || 0); });
      if (!names.length) throw new Error('no worksheet');
      x = td.decode(files[names[0]]);
      var rows = [], cellRe = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
      p = x.indexOf('<sheetData');
      if (p < 0) return rows;
      while (true) {
        a = x.indexOf('<row', p);
        if (a < 0) break;
        ge = x.indexOf('>', a);
        if (x.charCodeAt(ge - 1) === 47) { p = ge + 1; continue; }
        b = x.indexOf('</row>', ge);
        if (b < 0) break;
        var body = x.slice(ge + 1, b), row = [], m, any = false;
        p = b + 6;
        cellRe.lastIndex = 0;
        while ((m = cellRe.exec(body))) {
          var at = ' ' + m[1], r = attr(at, 'r'), t = attr(at, 't'), col = row.length, v = '';
          if (r) {
            col = 0;
            for (var i = 0; i < r.length; i++) {
              var c = r.charCodeAt(i);
              if (c < 65 || c > 90) break;
              col = col * 26 + (c - 64);
            }
            col--;
          }
          if (m[2]) {
            if (t === 'inlineStr') v = xlsxText(m[2]);
            else {
              var vv = inner(m[2], 'v');
              if (vv != null) v = t === 's' ? (ss[parseInt(vv, 10)] || '') : decodeEnt(vv);
            }
          }
          while (row.length < col) row.push('');
          row[col] = v;
          if (v) any = true;
        }
        if (any) rows.push(row);
      }
      return rows;
    }

    // ---------- table import (CSV/TSV/XLSX share a column-mapping step) ----------
    var tables = {};   // parsed tables waiting for their column mapping, by key
    function tableLoad(msg) {
      var ready;
      if (/\.xlsx$/i.test(msg.name)) {
        ready = unzip(msg.buf, function (n) { return n === 'xl/sharedStrings.xml' || /^xl\/worksheets\/[^\/]+\.xml$/.test(n); }).then(xlsxRows);
      } else {
        var text = decodeText(msg.buf);
        ready = Promise.resolve(parseDelimited(text, /\.tsv$|\.tab$/i.test(msg.name) ? '\t' : detectDelimiter(text)));
      }
      return ready.then(function (rows) {
        tables[msg.key || '_'] = rows;
        var cols = 0;
        for (var i = 0; i < rows.length && i < 200; i++) if (rows[i].length > cols) cols = rows[i].length;
        return { result: { total: rows.length, cols: cols, preview: rows.slice(0, 12) } };
      });
    }
    function tableImport(msg) {
      var mp = msg.map, out = newOut(), rows = tables[msg.key || '_'] || [], xc = null;
      if (mp.extra) {        // every column not mapped above becomes an extra column, named by its header (or its letter)
        var cols = 0, used = {}, hd = mp.header ? rows[0] || [] : [];
        for (var c0 = 0; c0 < rows.length && c0 < 200; c0++) if (rows[c0].length > cols) cols = rows[c0].length;
        [mp.src, mp.tgt, mp.key, mp.note].forEach(function (c) { used[c] = 1; });
        xc = [];
        for (var c1 = 0; c1 < cols; c1++) {
          if (used[c1]) continue;
          var nm = String(hd[c1] == null ? '' : hd[c1]).trim(), L = '', q = c1 + 1;
          while (q > 0) { L = String.fromCharCode(65 + (q - 1) % 26) + L; q = Math.floor((q - 1) / 26); }
          xc.push([c1, nm || L]);
        }
      }
      for (var i = mp.header ? 1 : 0; i < rows.length; i++) {
        var r = rows[i], s = r[mp.src] || '', t = mp.tgt >= 0 ? (r[mp.tgt] || '') : '';
        if (!s && !t) continue;
        out.src.push(s);
        out.tgt.push(t);
        out.key.push(mp.key >= 0 ? (r[mp.key] || '') : '');
        out.note.push(mp.note >= 0 ? (r[mp.note] || '') : '');
        if (xc) for (var x = 0; x < xc.length; x++) addExt(out, xc[x][1], r[xc[x][0]]);
      }
      delete tables[msg.key || '_'];
      return finish(out);
    }

    // ---------- automatic QA checks ----------
    function isLat(c) {
      return (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || (c >= 0xC0 && c <= 0x24F) || (c >= 0x400 && c <= 0x4FF);
    }
    function isKata(c) { return (c >= 0x30a1 && c <= 0x30fa) || c === 0x30fc; }      // katakana letters and the long-vowel mark
    function multisetDiff(a, b) {   // items of a missing from b, items of b not in a
      var cnt = {}, miss = [], extra = [], i;
      for (i = 0; i < a.length; i++) cnt[a[i]] = (cnt[a[i]] || 0) + 1;
      for (i = 0; i < b.length; i++) { if (cnt[b[i]]) cnt[b[i]]--; else extra.push(b[i]); }
      for (var k in cnt) for (i = 0; i < cnt[k]; i++) miss.push(k);
      return { miss: miss, extra: extra };
    }
    var BR = [['(', ')'], ['[', ']'], ['（', '）'], ['「', '」'], ['『', '』'], ['【', '】'], ['［', '］'], ['《', '》']];
    function countCh(s, ch) { var n = 0, p = -1; while ((p = s.indexOf(ch, p + 1)) >= 0) n++; return n; }

    // ---------- term base matching (used by the QA checks and, on the main thread, by the editor) ----------
    // glossary: [{ s: source term, t: target term, n: note, f: 1 when t is a forbidden translation }]
    // Terms are found case-insensitively. A term that starts or ends with a Latin letter must start at a word
    // boundary; with opt.suffix (the default) a term of 4+ letters may be followed by up to 3 more letters
    // (file -> files, select -> selected), otherwise it must end at a word boundary as well.
    function termIndex(glossary, opt) {
      var groups = new Map(), ix = { two: new Map(), one: new Map(), suffix: !opt || opt.suffix !== false, count: 0 };
      (glossary || []).forEach(function (g, k) {
        var s = (g.s || '').trim(), t = (g.t || '').trim();
        if (!s || !t) return;
        var key = s.toLowerCase(), gr = groups.get(key);
        if (!gr) { gr = { s: key, show: s, ok: [], bad: [] }; groups.set(key, gr); }
        (g.f ? gr.bad : gr.ok).push({ t: t, tl: t.toLowerCase(), n: g.n || '', k: k });
      });
      // Terms are bucketed by their first two characters, and inside a bucket by length, so that a position in
      // the text costs one hash lookup per distinct term length — however many terms share a beginning.
      groups.forEach(function (gr) {
        ix.count++;
        if (gr.s.length < 2) { ix.one.set(gr.s.charCodeAt(0), gr); return; }
        var key = gr.s.charCodeAt(0) * 65536 + gr.s.charCodeAt(1), bucket = ix.two.get(key);
        if (!bucket) ix.two.set(key, bucket = { lens: [], byLen: new Map() });
        var m = bucket.byLen.get(gr.s.length);
        if (!m) { bucket.byLen.set(gr.s.length, m = new Map()); bucket.lens.push(gr.s.length); }
        m.set(gr.s, gr);
      });
      return ix;
    }
    // Terms found in one source text: [{ gr, at, len }]; the longest term wins where terms overlap.
    function termHits(ix, src) {
      var out = [];
      if (!ix || !ix.count || !src) return out;
      var sl = src.toLowerCase(), n = sl.length;
      function take(gr, p) {
        var e = p + gr.s.length;
        // a katakana term is a whole katakana word: プリン must not be found inside プリンス
        if (isKata(sl.charCodeAt(p)) && p > 0 && isKata(sl.charCodeAt(p - 1))) return;
        if (isKata(sl.charCodeAt(e - 1)) && e < n && isKata(sl.charCodeAt(e))) return;
        if (isLat(sl.charCodeAt(p)) && p > 0 && isLat(sl.charCodeAt(p - 1))) return;
        if (isLat(sl.charCodeAt(e - 1)) && e < n && isLat(sl.charCodeAt(e))) {
          var m = 0;
          while (e + m < n && isLat(sl.charCodeAt(e + m))) m++;
          if (!ix.suffix || gr.s.length < 4 || m > 3) return;
          e += m;
        }
        out.push({ gr: gr, at: p, len: e - p });
      }
      for (var p = 0; p < n; p++) {
        var c1 = sl.charCodeAt(p);
        if (p + 1 < n) {
          var bucket = ix.two.get(c1 * 65536 + sl.charCodeAt(p + 1));
          if (bucket) {
            for (var li = 0; li < bucket.lens.length; li++) {
              var len = bucket.lens[li];
              if (p + len > n) continue;
              var gr = bucket.byLen.get(len).get(sl.substr(p, len));
              if (gr) take(gr, p);
            }
          }
        }
        var single = ix.one.get(c1);
        if (single) take(single, p);
      }
      // the longest term wins: a term lying inside a longer one that was found is not reported on its own
      // Each term is reported once, at its first occurrence that does not lie inside a longer term.
      if (out.length > 1) {
        var all = out, seen = {};
        out = all.filter(function (h) {
          if (seen[h.gr.s]) return false;
          if (all.some(function (o) { return o !== h && o.len > h.len && o.at <= h.at && o.at + o.len >= h.at + h.len; })) return false;
          seen[h.gr.s] = 1;
          return true;
        });
      }
      return out;
    }
    S.termIndex = termIndex;
    S.termHits = termHits;

    function runQa(d, progress) {
      var t0 = Date.now(), src = d.src, tgt = d.tgt, n = src.length, o = d.opts || {}, on = o.checks || {};
      var rs = [], rt = [], rm = [], rx = {};
      function add(i, type, msg) { rs.push(i); rt.push(type); rm.push(msg || ''); }
      var tagRe = new RegExp(tagSource(o.tagPatterns), 'g');
      // ---- tags: pairs, and the spaces around them
      var VOID = /^<(?:br|hr|img|input|wbr|col|area|meta|link)\b/i, NOSPACE = /^(?:ja|zh|th|lo|km|my)/i;
      var spaced = !NOSPACE.test(o.srcLang || '') && !NOSPACE.test(o.tgtLang || '');
      var pairRules = tagRules(o.tagPatterns).filter(function (r) { return r.c; })
        .map(function (r) { return [new RegExp('^(?:' + r.o + ')$'), new RegExp('^(?:' + r.c + ')$')]; });
      function tagKind(g) {          // [1 opening | 2 closing | 0 on its own, name of the pair]
        var m, k;
        for (k = 0; k < pairRules.length; k++) {
          if (pairRules[k][0].test(g)) return [1, '#' + k];
          if (pairRules[k][1].test(g)) return [2, '#' + k];
        }
        if ((m = /^<\/([A-Za-z0-9][\w:.-]*)\s*>$/.exec(g))) return [2, m[1].toLowerCase()];
        if ((m = /^<([A-Za-z0-9_]*)\}$/.exec(g))) return [2, '{' + m[1]];
        if ((m = /^\{([A-Za-z0-9_]*)>$/.exec(g))) return [1, '{' + m[1]];
        if (/\/>$/.test(g) || VOID.test(g)) return [0, ''];
        if ((m = /^<([A-Za-z0-9][\w:.-]*)(?:=[^<>\s]*)?(?:\s[^<>]*)?>$/.exec(g))) return [1, m[1].toLowerCase()];
        return [0, ''];
      }
      function nestBad(list) {       // the first closing tag that crosses another pair, or ''
        var stack = [], left = null, k, j, u;
        for (k = 0; k < list.length; k++) {
          var kd = tagKind(list[k]);
          if (kd[0] === 1) stack.push(kd[1]);
          else if (kd[0] === 2) {
            j = stack.lastIndexOf(kd[1]);
            if (j >= 0) {
              // what was opened inside and is still open may be a tag that is never closed; it only counts if its closing tag comes later
              for (u = stack.length - 1; u > j; u--) (left || (left = Object.create(null)))[stack[u]] = 1;
              stack.length = j;
            } else if (left && left[kd[1]]) return list[k];
          }
        }
        return '';
      }
      function tagAt(x) {            // [[tag, whitespace before, whitespace after], …]
        var out = [], m;
        tagRe.lastIndex = 0;
        while ((m = tagRe.exec(x))) {
          if (!m[0].length) { tagRe.lastIndex++; continue; }
          var e = m.index + m[0].length;
          out.push([m[0], m.index > 0 && /\s/.test(x.charAt(m.index - 1)), e < x.length && /\s/.test(x.charAt(e))]);
        }
        return out;
      }
      function tagSpaces(i, s, t) {
        var a = tagAt(s), b = tagAt(t), used = Object.create(null), found = 0;
        for (var k = 0; k < b.length && found < 3; k++) {
          // the n-th occurrence of a tag in the target is compared with its n-th occurrence in the source
          var g = b[k][0], nth = used[g] = (used[g] || 0) + 1, c = 0, ref = null;
          for (var j = 0; j < a.length; j++) if (a[j][0] === g && ++c === nth) { ref = a[j]; break; }
          if (!ref) continue;
          var kind = tagKind(g)[0];
          for (var side = 1; side <= 2; side++) {
            if (b[k][side] === ref[side]) continue;
            var inner = (kind === 1 && side === 2) || (kind === 2 && side === 1);
            // languages written without spaces between words: only a space added inside a pair of tags says something
            if (!spaced && !(inner && b[k][side])) continue;
            add(i, 'tagSpace', (b[k][side] ? '+ ' : '\u2212 ') + (side === 1 ? '\u2423' + g : g + '\u2423'));
            found++;
          }
        }
      }
      var numRe = /\d+(?:[.,]\d+)*/g, fwDigit = /[\uff10-\uff19]/g;
      var letterRe = /[A-Za-z\u00c0-\u024f\u0400-\u04ff\u3040-\u30ff\u4e00-\u9fff\uac00-\ud7af]/;
      var dblWordRe = /(?:^|[^A-Za-z\u00c0-\u024f\u0400-\u04ff])([A-Za-z\u00c0-\u024f\u0400-\u04ff]{2,})\s+\1(?![A-Za-z\u00c0-\u024f\u0400-\u04ff])/i;
      var tgtJa = /^ja/i.test(o.tgtLang || '');
      function nums(x) {
        x = x.replace(tagRe, ' ');
        x = x.replace(fwDigit, function (c) { return String.fromCharCode(c.charCodeAt(0) - 0xfee0); });
        var m = x.match(numRe);
        if (!m) return [];
        for (var k = 0; k < m.length; k++) m[k] = m[k].replace(/[.,]/g, '');
        return m;
      }
      function endClass(x) {
        x = x.replace(tagRe, '').replace(/[\s"'”’」』)）\]］】]+$/, '');
        if (!x) return '';
        var c = x.charAt(x.length - 1);
        if (c === '…' || /\.\.\.$/.test(x)) return '…';
        if ('.。｡．'.indexOf(c) >= 0) return '.';
        if ('?？'.indexOf(c) >= 0) return '?';
        if ('!！'.indexOf(c) >= 0) return '!';
        if (':：'.indexOf(c) >= 0) return ':';
        if (',、，'.indexOf(c) >= 0) return ',';
        if (';；'.indexOf(c) >= 0) return ';';
        return '';
      }

      var gl = (on.term || on.termForbidden) && o.glossary && o.glossary.length ? termIndex(o.glossary, o.termOpts) : null;

      var bySrc = on.inconsTgt ? new Map() : null, byTgt = on.inconsSrc ? new Map() : null, l;
      // ---- plugin checks (js/plugins.js): setup(opts) once per run, run(src, tgt, ctx, seg) per segment.
      // A check that throws is stopped for this run and the error is reported; one check records at most PCAP warnings.
      var pl = [], want = o.plug || [], PCAP = 50000, pkey = d.key || null, pnote = d.note || null;
      var now = typeof performance !== 'undefined' && performance.now ? function () { return performance.now(); } : Date.now;
      if (want.length) {
        var popts = { srcLang: o.srcLang || '', tgtLang: o.tgtLang || '', glossary: o.glossary || [], tagPattern: tagSource(o.tagPatterns) };
        S.plug.forEach(function (c) {
          if (want.indexOf(c.type) < 0) return;
          var e = { type: c.type, run: c.run, ctx: null, n: 0, ms: 0, err: '', capped: false }, t1 = now();
          try { e.ctx = c.setup ? c.setup(popts) || {} : {}; } catch (x) { e.err = 'setup: ' + ((x && x.message) || x); }
          e.ms += now() - t1;
          pl.push(e);
        });
      }
      function runPlug(i, s, t) {
        for (var k = 0; k < pl.length; k++) {
          var e = pl[k], v = null, t1 = now();
          if (e.err || e.capped) continue;
          try { v = e.run(s, t, e.ctx, { index: i, key: pkey ? pkey[i] || '' : '', note: pnote ? pnote[i] || '' : '' }); }
          catch (x) { e.err = ((x && x.message) || String(x)) + ' (#' + (i + 1) + ')'; v = null; }
          e.ms += now() - t1;
          if (!v) continue;
          if (!Array.isArray(v)) v = [v];
          for (var j = 0; j < v.length; j++) {
            if (v[j] == null || v[j] === false || v[j] === '') continue;
            if (e.n >= PCAP) { e.capped = true; break; }
            add(i, e.type, v[j] === true ? '' : String(v[j]));
            e.n++;
          }
        }
      }

      for (var i = 0; i < n; i++) {
        var s = src[i] || '', t = tgt[i] || '';
        if ((i & 16383) === 0 && i) progress(i / n);
        if (!s && !t) continue;
        if (pl.length) runPlug(i, s, t);
        if (!t.trim()) { if (on.empty && s.trim()) add(i, 'empty'); continue; }

        if (on.same && s === t && letterRe.test(s.replace(tagRe, ''))) add(i, 'same');

        if (on.tags || on.tagOrder || on.tagNest || on.tagSpace) {
          var st = s.match(tagRe), tt = t.match(tagRe);
          if (st || tt) {
            st = st || []; tt = tt || [];
            var df = multisetDiff(st, tt);
            if (df.miss.length || df.extra.length) {
              if (on.tags) add(i, 'tags', (df.miss.length ? '− ' + df.miss.join(' ') : '') + (df.miss.length && df.extra.length ? '  ' : '') + (df.extra.length ? '+ ' + df.extra.join(' ') : ''));
            } else if (on.tagOrder && st.join('\u0001') !== tt.join('\u0001')) add(i, 'tagOrder');
            if (on.tagNest && tt.length > 1) { var crossed = nestBad(tt); if (crossed && !nestBad(st)) add(i, 'tagNest', crossed); }
            if (on.tagSpace && st.length && tt.length) tagSpaces(i, s, t);
          }
        }

        if (on.numbers) {
          var sn = nums(s), tn = nums(t);
          if (sn.length || tn.length) {
            var nd = multisetDiff(sn, tn);
            if (nd.miss.length || nd.extra.length) add(i, 'numbers', (nd.miss.length ? '− ' + nd.miss.join(' ') : '') + (nd.miss.length && nd.extra.length ? '  ' : '') + (nd.extra.length ? '+ ' + nd.extra.join(' ') : ''));
          }
        }

        if (on.leadSpace && /^\s/.test(s) !== /^\s/.test(t)) add(i, 'leadSpace');
        if (on.trailSpace && /\s$/.test(s) !== /\s$/.test(t)) add(i, 'trailSpace');
        if (on.doubleSpace && t.indexOf('  ') >= 0 && s.indexOf('  ') < 0) add(i, 'doubleSpace', String(/ {2,}/.exec(t)[0].length));

        if (on.endPunct) {
          var es = endClass(s), et = endClass(t);
          if (es !== et) add(i, 'endPunct', (es || '∅') + ' → ' + (et || '∅'));
        }

        if (on.brackets) {
          for (var bi = 0; bi < BR.length; bi++) {
            var op = BR[bi][0], cl = BR[bi][1];
            if (t.indexOf(op) < 0 && t.indexOf(cl) < 0) continue;
            if (countCh(t, op) !== countCh(t, cl) && countCh(s, op) === countCh(s, cl)) { add(i, 'brackets', op + cl); break; }
          }
        }

        if (on.doubleWord && dblWordRe.test(t) && !dblWordRe.test(s)) add(i, 'doubleWord', (dblWordRe.exec(t) || [])[1] || '');

        if (tgtJa) {
          if (on.hankana && /[\uff66-\uff9f]/.test(t)) add(i, 'hankana');
          if (on.zenalnum && /[\uff10-\uff19\uff21-\uff3a\uff41-\uff5a]/.test(t)) add(i, 'zenalnum');
        }

        if (gl) {
          var hits = termHits(gl, s);
          if (hits.length) {
            var tl = t.toLowerCase();
            for (var hi = 0; hi < hits.length; hi++) {
              var gr = hits[hi].gr, x;
              if (on.term && gr.ok.length) {
                var found = false;
                for (x = 0; x < gr.ok.length; x++) if (tl.indexOf(gr.ok[x].tl) >= 0) { found = true; break; }
                if (!found) add(i, 'term', gr.show + ' → ' + gr.ok.map(function (y) { return y.t; }).join(' / '));
              }
              if (on.termForbidden) for (x = 0; x < gr.bad.length; x++) if (tl.indexOf(gr.bad[x].tl) >= 0) add(i, 'termForbidden', gr.show + ' ✕ ' + gr.bad[x].t);
            }
          }
        }

        if (bySrc) { l = bySrc.get(s); if (l) l.push(i); else bySrc.set(s, [i]); }
        if (byTgt && letterRe.test(t)) { l = byTgt.get(t); if (l) l.push(i); else byTgt.set(t, [i]); }
      }

      // ---- inconsistency: which words differ
      var segms = {};
      function segmenter(lang) {       // the browser's own word breaker (needed for Japanese and Chinese); null where it is missing
        var key = lang || '';
        if (!(key in segms)) {
          try { segms[key] = new Intl.Segmenter(lang || undefined, { granularity: 'word' }); } catch (e) { segms[key] = null; }
        }
        return segms[key];
      }
      function wholeWords(text, from, to, lang) {      // [from, to) widened to whole words; only the neighbourhood is looked at
        var a = Math.max(0, from - 16), b = Math.min(text.length, to + 16), part = text.slice(a, b), cuts = [], sg = segmenter(lang), m;
        if (sg) { var it = sg.segment(part)[Symbol.iterator](), r; while (!(r = it.next()).done) cuts.push(r.value.index); }
        else { var re = /[A-Za-z0-9\u00c0-\u024f\u0400-\u04ff]+|[\ud800-\udbff][\udc00-\udfff]|[\s\S]/g; while ((m = re.exec(part))) cuts.push(m.index); }
        cuts.push(part.length);
        var s = from - a, e = to - a, ns = 0, ne = part.length;
        for (var k = 0; k < cuts.length; k++) { if (cuts[k] <= s) ns = cuts[k]; if (cuts[k] >= e) { ne = cuts[k]; break; } }
        return [a + ns, a + ne];
      }
      function wholeTags(text, from, to) {       // [from, to) widened so that it does not cut through a tag
        var m;
        tagRe.lastIndex = 0;
        while ((m = tagRe.exec(text)) && m.index < to) {
          if (!m[0].length) { tagRe.lastIndex++; continue; }
          var e = m.index + m[0].length;
          if (m.index < from && e > from) from = m.index;
          if (e > to) to = e;
        }
        return [from, to];
      }
      // own against the other wording: where own differs, and both differing parts as "own ↔ other" when they are short
      function differ(own, ref, lang) {
        var la = own.length, lb = ref.length, m = Math.min(la, lb), p = 0, tl = 0;
        while (p < m && own.charCodeAt(p) === ref.charCodeAt(p)) p++;
        while (tl < m - p && own.charCodeAt(la - 1 - tl) === ref.charCodeAt(lb - 1 - tl)) tl++;
        var wa = wholeWords(own, p, la - tl, lang), wb = wholeWords(ref, p, lb - tl, lang);
        wa = wholeTags(own, wa[0], wa[1]); wb = wholeTags(ref, wb[0], wb[1]);
        var s = Math.min(wa[0], wb[0]), keep = Math.min(la - wa[1], lb - wb[1]);
        var a = own.slice(s, la - keep), b = ref.slice(s, lb - keep);
        return { at: s, la: a.length, lb: b.length, msg: a.length <= 30 && b.length <= 30 ? (a || '∅') + ' ↔ ' + (b || '∅') : '' };
      }
      function incons(map, other, type, lang) {
        map.forEach(function (list) {
          if (list.length < 2) return;
          var first = other[list[0]], k, diff = false;
          for (k = 1; k < list.length; k++) if (other[list[k]] !== first) { diff = true; break; }
          if (!diff) return;
          var cnt = new Map(), at = new Map(), memo = new Map(), plain = on.inconsTags ? null : new Array(list.length);
          for (k = 0; k < list.length; k++) {
            var v = other[list[k]];
            if (plain) v = plain[k] = v.replace(tagRe, '');        // wordings that differ in tags only count as one
            cnt.set(v, (cnt.get(v) || 0) + 1);
            if (!at.has(v)) at.set(v, list[k]);
          }
          if (cnt.size < 2) return;
          var vs = Array.from(cnt.keys()).sort(function (x, y) { return cnt.get(y) - cnt.get(x); });
          for (k = 0; k < list.length; k++) {
            // each wording is compared with the most frequent other one
            var own = other[list[k]], key = plain ? plain[k] : own, ref = vs[0] === key ? vs[1] : vs[0], d = memo.get(own);
            if (!d) memo.set(own, d = differ(own, other[at.get(ref)], lang));
            add(list[k], type, d.msg || String(vs.length));
            rx[rs.length - 1] = [d.at, d.la, cnt.get(key), cnt.get(ref), vs.length, at.get(ref), d.lb];
          }
        });
      }
      if (bySrc) incons(bySrc, tgt, 'inconsTgt', o.tgtLang);
      if (byTgt) incons(byTgt, src, 'inconsSrc', o.srcLang);

      var seg = Int32Array.from(rs), pst = null;
      if (pl.length) { pst = {}; pl.forEach(function (e) { pst[e.type] = { ms: Math.round(e.ms), n: e.n, err: e.err, capped: e.capped }; }); }
      return { result: { seg: seg, type: rt, msg: rm, x: rx, ms: Date.now() - t0, plug: pst }, transfer: [seg.buffer] };
    }
    S.runQa = runQa;

    // ---------- message dispatch ----------
    S.handle = function (msg, post) {
      function progress(f) { post({ id: msg.id, progress: f }); }
      var p;
      try {
        switch (msg.op) {
          case 'parse': p = parseFile(msg, progress); break;
          case 'tableLoad': p = tableLoad(msg); break;
          case 'tableImport': p = tableImport(msg); break;
          case 'tableDrop': delete tables[msg.key || '_']; p = { result: true }; break;
          case 'qa': p = runQa(msg, progress); break;
          case 'ptask':
            if (typeof S.ptask[msg.name] !== 'function') throw new Error('unknown plugin task ' + msg.name);
            p = Promise.resolve(S.ptask[msg.name](msg.data, S, progress)).then(function (v) { return { result: v }; });
            break;
          default: throw new Error('unknown op ' + msg.op);
        }
      } catch (e) { p = Promise.reject(e); }
      Promise.resolve(p).then(function (r) {
        post({ id: msg.id, ok: true, result: r.result }, r.transfer);
      }, function (e) {
        post({ id: msg.id, ok: false, error: String((e && e.message) || e) });
      });
    };
  };

  // Main-thread instance: shared constants/helpers and the no-Worker fallback.
  GQ.wk = {};
  GQ.workerBody(GQ.wk);

  var worker = null, workerFailed = false, pending = {}, seq = 0;
  function getWorker() {
    if (worker || workerFailed) return worker;
    try {
      // plugin checks and tasks are appended as source text: Blob workers cannot load files and the CSP forbids eval
      var code = '(' + GQ.workerBody.toString() + ')(self.S={});var S=self.S;\n' + (GQ.plugin ? GQ.plugin.workerSource() : '') + '\nself.onmessage=function(e){self.S.handle(e.data,function(m,t){self.postMessage(m,t||[]);});};';
      worker = new Worker(URL.createObjectURL(new Blob([code], { type: 'text/javascript' })));
      worker.onmessage = function (e) { settle(e.data); };
      worker.onerror = function (e) {
        workerFailed = true; worker = null;
        Object.keys(pending).forEach(function (id) { settle({ id: +id, ok: false, error: e.message || 'worker error' }); });
      };
    } catch (e) { workerFailed = true; worker = null; }
    return worker;
  }
  function settle(m) {
    var p = pending[m.id];
    if (!p) return;
    if (m.progress != null) { if (p.onProgress) p.onProgress(m.progress); return; }
    delete pending[m.id];
    if (m.ok) p.resolve(m.result); else p.reject(new Error(m.error));
  }
  // GQ.work({op:'parse', buf}, [buf], onProgress) -> Promise
  GQ.work = function (msg, transfer, onProgress) {
    return new Promise(function (resolve, reject) {
      msg.id = ++seq;
      pending[msg.id] = { resolve: resolve, reject: reject, onProgress: onProgress };
      var w = getWorker();
      if (w) w.postMessage(msg, transfer || []);
      else setTimeout(function () { GQ.wk.handle(msg, settle); }, 0);
    });
  };
})(window.GQ);
