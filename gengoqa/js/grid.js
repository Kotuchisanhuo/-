/* Virtual-scrolling segment grid with variable row heights (full text is shown, like a CAT editor).
   Only the visible rows exist in the DOM. Row heights start as estimates and are replaced by measured
   values as rows are rendered; a prefix-sum array maps scroll position <-> row. When the total height
   exceeds what a browser can lay out, scroll position is mapped proportionally onto the full range. */
(function (GQ) {
  'use strict';
  var MAX_H = 15000000;

  function Grid(root, o) {
    var self = this;
    this.root = root;
    this.o = o;                 // { headHtml(), rowHtml(idx), rowClass(idx), estimate(idx), onSelect(idx, fromUser), onResize() }
    this.view = null;           // Int32Array of segment indices (any order), or null = identity
    this.inv = null;            // segment index -> view position, only for a view that is not in ascending order
    this.count = 0;
    this.cur = -1;              // selected position within the view
    this.pool = [];
    this.ver = 0;
    this.mh = new Uint16Array(0);        // measured height per segment index (0 = not measured yet)
    this.prefix = new Float64Array(1);   // prefix[pos] = top of row pos
    this.total = 0;
    this.ratio = 1;
    this.first = 0; this.last = 0;
    root.innerHTML = '<div class="g-head"></div><div class="g-body" tabindex="0"><div class="g-spacer"></div><div class="g-rows"></div></div>';
    this.head = root.firstChild;
    this.body = root.lastChild;
    this.spacer = this.body.firstChild;
    this.rows = this.body.lastChild;
    this.raf = 0;
    this.body.addEventListener('scroll', function () {
      if (!self.raf) self.raf = requestAnimationFrame(function () { self.raf = 0; self.render(); });
    }, { passive: true });
    this.rows.addEventListener('mousedown', function (e) {
      var r = e.target.closest('.g-row');
      if (r && r._pos != null && r._pos !== self.cur) self.select(r._pos, true, true);
    });
    this.body.addEventListener('keydown', function (e) { self.onKey(e); });
    if (window.ResizeObserver) new ResizeObserver(function () {
      if (!self.body.clientWidth) return;       // hidden
      if (self.o.onResize) self.o.onResize();
      self.layout(); self.render();
    }).observe(this.body);
    this.renderHead();
  }

  Grid.prototype.renderHead = function () {
    this.head.innerHTML = this.o.headHtml();
    this.syncScrollbar();
  };
  Grid.prototype.syncScrollbar = function () {
    var w = this.body.offsetWidth - this.body.clientWidth;
    this.head.style.paddingRight = w + 'px';
    this.root.parentNode.style.setProperty('--sbw', w + 'px');
  };
  Grid.prototype.idxAt = function (pos) { return pos < 0 || pos >= this.count ? -1 : (this.view ? this.view[pos] : pos); };
  Grid.prototype.posOf = function (idx) {
    if (idx == null || idx < 0) return -1;
    if (!this.view) return idx < this.count ? idx : -1;
    if (this.inv) return idx < this.inv.length ? this.inv[idx] : -1;
    var lo = 0, hi = this.count - 1, v = this.view;
    while (lo <= hi) {
      var mid = (lo + hi) >> 1;
      if (v[mid] === idx) return mid;
      if (v[mid] < idx) lo = mid + 1; else hi = mid - 1;
    }
    return -1;
  };

  // Forget measured heights (after a column-width change or when a different project is loaded).
  Grid.prototype.resetHeights = function (n) {
    if (this.mh.length !== n) this.mh = new Uint16Array(n); else this.mh.fill(0);
  };
  Grid.prototype.rebuild = function (from) {
    var n = this.count, pre = this.prefix, v = this.view, mh = this.mh, est = this.o.estimate, i;
    if (pre.length !== n + 1) { pre = this.prefix = new Float64Array(n + 1); from = 0; }
    for (i = from || 0; i < n; i++) {
      var idx = v ? v[i] : i;
      pre[i + 1] = pre[i] + (mh[idx] || est(idx));
    }
    this.total = pre[n];
    this.layout();
  };

  // view: Int32Array of segment indices (any order) or null for all rows; keepIdx: segment index to keep selected if still present
  Grid.prototype.setView = function (view, count, keepIdx) {
    this.view = view;
    this.count = count;
    this.inv = null;
    if (view) {
      var asc = true, max = -1, p;
      for (p = 0; p < count; p++) { if (view[p] <= max) asc = false; else max = view[p]; }
      if (!asc) {
        for (p = 0; p < count; p++) if (view[p] > max) max = view[p];
        var inv = this.inv = new Int32Array(max + 1).fill(-1);
        for (p = 0; p < count; p++) inv[view[p]] = p;
      }
    }
    this.cur = this.posOf(keepIdx);
    this.rebuild(0);
    this.ver++;
    if (this.cur >= 0) this.ensureVisible(this.cur, true); else { this.body.scrollTop = 0; this.render(); }
  };

  Grid.prototype.layout = function () {
    var total = this.total;
    this.viewH = this.body.clientHeight;
    this.spacerH = Math.min(total, MAX_H);
    this.spacer.style.height = this.spacerH + 'px';
    this.ratio = (total > MAX_H && this.spacerH > this.viewH) ? (total - this.viewH) / (this.spacerH - this.viewH) : 1;
    this.syncScrollbar();
  };

  Grid.prototype.invalidate = function () { this.ver++; this.render(); };
  // Re-render a single segment's row (if it is on screen).
  Grid.prototype.dirty = function (idx) {
    var pos = this.posOf(idx);
    if (pos < 0) return;
    for (var k = 0; k < this.pool.length; k++) if (this.pool[k]._pos === pos) { this.pool[k]._ver = -1; break; }
    this.render();
  };

  Grid.prototype.render = function (depth) {
    var body = this.body, st = body.scrollTop, vt = st * this.ratio, pre = this.prefix, count = this.count;
    var lo = 0, hi = count - 1, first = 0, mid;
    while (lo <= hi) { mid = (lo + hi) >> 1; if (pre[mid] <= vt) { first = mid; lo = mid + 1; } else hi = mid - 1; }
    var limit = vt + this.viewH + 160, end = first;
    while (end < count && pre[end] < limit) end++;
    var need = end - first, pool = this.pool, k, row;
    while (pool.length < need) {
      row = document.createElement('div');
      row.className = 'g-row';
      row.style.display = 'none';
      this.rows.appendChild(row);
      pool.push(row);
    }
    this.rows.style.transform = 'translateY(' + (st - (vt - pre[first])) + 'px)';
    for (k = 0; k < pool.length; k++) {
      row = pool[k];
      var pos = first + k;
      if (k >= need) {
        if (row._pos != null) {
          row.style.display = 'none'; row._pos = null;
        }
        continue;
      }
      var sel = pos === this.cur;
      if (row._pos !== pos || row._ver !== this.ver) {
        var idx = this.view ? this.view[pos] : pos;
        row.innerHTML = this.o.rowHtml(idx);
        row.className = 'g-row ' + this.o.rowClass(idx) + (sel ? ' is-sel' : '');
        row.style.display = '';
        row._pos = pos; row._ver = this.ver; row._sel = sel;
      } else if (row._sel !== sel) {
        row.classList.toggle('is-sel', sel);
        row._sel = sel;
      }
    }
    this.first = first; this.last = end - 1;

    // Replace estimates with real heights for what is on screen.
    var mh = this.mh, v = this.view, minChanged = -1, firstDelta = 0;
    for (k = 0; k < need; k++) {
      var p2 = first + k, idx2 = v ? v[p2] : p2, h = pool[k].offsetHeight;
      if (h && h !== mh[idx2]) {
        var old = pre[p2 + 1] - pre[p2];
        mh[idx2] = h;
        if (Math.abs(h - old) >= 1) {
          if (minChanged < 0) minChanged = p2;
          if (k === 0) firstDelta = h - old;
        }
      }
    }
    if (minChanged >= 0) {
      this.rebuild(minChanged);
      // A partly scrolled-off first row changed height: keep the rows below it where they were.
      if (firstDelta && vt > pre[first] + 0.5) body.scrollTop = st + firstDelta / this.ratio;
      if ((depth || 0) < 12) this.render((depth || 0) + 1);     // until the viewport is filled with measured rows
    }
  };

  Grid.prototype.ensureVisible = function (pos, center) {
    // Heights above the target may still be estimates, so measuring can move it: settle in a few passes.
    var tol = this.ratio + 1;
    for (var pass = 0; pass < 8; pass++) {
      var pre = this.prefix, top = pre[pos], h = pre[pos + 1] - top, vt = this.body.scrollTop * this.ratio, target = null;
      if (center && pass === 0) target = top - Math.max(0, (this.viewH - h) / 2);
      else if (top < vt - tol) target = top;
      else if (top + h > vt + this.viewH + tol) target = h >= this.viewH ? top : top + h - this.viewH;
      if (target == null) { if (pass === 0) this.render(); return; }
      this.body.scrollTop = Math.max(0, target) / this.ratio;
      this.render();
      tol = this.ratio + 1;
    }
  };

  Grid.prototype.select = function (pos, fromUser, noScroll) {
    if (pos < 0 || pos >= this.count) return false;
    this.cur = pos;
    if (noScroll) this.render(); else this.ensureVisible(pos);
    this.o.onSelect(this.idxAt(pos), fromUser);
    return true;
  };
  Grid.prototype.selectIdx = function (idx) {
    var p = this.posOf(idx);
    if (p < 0) return false;
    this.cur = p;
    this.ensureVisible(p, true);
    this.o.onSelect(idx);
    return true;
  };
  Grid.prototype.move = function (d) {
    var p = this.cur < 0 ? 0 : Math.max(0, Math.min(this.count - 1, this.cur + d));
    return this.select(p, true);
  };
  // The DOM row currently showing a view position, or null when it is off screen.
  Grid.prototype.rowEl = function (pos) {
    for (var k = 0; k < this.pool.length; k++) if (this.pool[k]._pos === pos) return this.pool[k];
    return null;
  };
  Grid.prototype.onKey = function (e) {
    var page = Math.max(1, this.last - this.first - 1);
    if (e.ctrlKey || e.altKey || e.metaKey) {
      if (e.ctrlKey && e.key === 'Home') { this.select(0, true); e.preventDefault(); }
      else if (e.ctrlKey && e.key === 'End') { this.select(this.count - 1, true); e.preventDefault(); }
      return;
    }
    switch (e.key) {
      case 'ArrowDown': this.move(1); break;
      case 'ArrowUp': this.move(-1); break;
      case 'PageDown': this.move(page); break;
      case 'PageUp': this.move(-page); break;
      case 'Home': this.select(0, true); break;
      case 'End': this.select(this.count - 1, true); break;
      default: return;
    }
    e.preventDefault();
  };
  Grid.prototype.focus = function () { this.body.focus({ preventScroll: true }); };

  GQ.Grid = Grid;
})(window.GQ);
