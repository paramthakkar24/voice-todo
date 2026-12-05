/* Date and time pickers.
 * Every <input type="date"> becomes a button that opens a month calendar, and every
 * <input type="time"> a button that opens a scroll-wheel clock (hour · minute · AM/PM).
 * The original input stays in the form (as a hidden field holding "YYYY-MM-DD" or "HH:MM"),
 * so the rest of the app reads and writes .value exactly as before and still gets
 * "input" / "change" events. No libraries; follows the page theme. */
(function (root) {
  'use strict';

  var MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  var DAYS = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'];
  var DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  var ITEM = 48;                    // wheel row height (px), must match the CSS

  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function iso(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  function parseIso(v) { var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v || ''); return m ? new Date(+m[1], +m[2] - 1, +m[3]) : null; }
  function sameDay(a, b) { return a && b && a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate(); }
  function addDays(d, n) { var x = new Date(d); x.setDate(x.getDate() + n); return x; }

  function dateText(v) {
    var d = parseIso(v); if (!d) return '';
    var today = new Date();
    if (sameDay(d, today)) return 'Today';
    if (sameDay(d, addDays(today, 1))) return 'Tomorrow';
    return DAY_NAMES[d.getDay()] + ', ' + MONTHS[d.getMonth()].slice(0, 3) + ' ' + d.getDate() + (d.getFullYear() !== today.getFullYear() ? ', ' + d.getFullYear() : '');
  }
  function timeText(v) {
    var m = /^(\d{1,2}):(\d{2})/.exec(v || ''); if (!m) return '';
    var h = +m[1], ap = h >= 12 ? 'PM' : 'AM', h12 = h % 12 || 12;
    return h12 + ':' + m[2] + ' ' + ap;
  }

  var ICON_CAL = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3.5" y="5" width="17" height="15.5" rx="3"/><path d="M3.5 10h17M8 3v4M16 3v4"/></svg>';
  var ICON_CLOCK = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/></svg>';
  var ICON_X = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 7l10 10M17 7 7 17"/></svg>';

  /* ---------- turning an input into a picker button ---------- */

  var nativeValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');

  function enhance(input) {
    if (input.dataset.picker) return;
    var kind = input.type === 'date' ? 'date' : 'time';
    input.dataset.picker = kind;
    var label = input.getAttribute('aria-label') || (input.closest('label') && input.closest('label').textContent.trim()) || (kind === 'date' ? 'Date' : 'Time');
    var empty = input.getAttribute('placeholder') || (kind === 'date' ? 'Pick a date' : 'Pick a time');

    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'pick-field pick-' + kind + (input.className ? ' ' + input.className : '');
    btn.setAttribute('aria-haspopup', 'dialog');
    btn.innerHTML = (kind === 'date' ? ICON_CAL : ICON_CLOCK) + '<span class="pick-text"></span>';
    if (input.id) btn.id = input.id + '-pick';
    input.parentNode.insertBefore(btn, input);

    // keep the field in the form, but as a hidden value holder
    input.type = 'hidden';
    function refresh() {
      var v = nativeValue.get.call(input);
      var text = kind === 'date' ? (input.dataset.mode ? multiText(input) : dateText(v)) : timeText(v);
      btn.querySelector('.pick-text').textContent = text || empty;
      btn.classList.toggle('is-empty', !text);
      btn.setAttribute('aria-label', label + ': ' + (text || 'not set'));
    }
    Object.defineProperty(input, 'value', {
      configurable: true,
      get: function () { return nativeValue.get.call(this); },
      set: function (v) { nativeValue.set.call(this, v); refresh(); }
    });
    // code that focuses the field opens its picker
    input.refreshPicker = refresh;
    input.focus = function () { btn.focus(); open(input, btn, kind); };
    btn.addEventListener('click', function () { open(input, btn, kind); });
    refresh();
  }

  function commit(input, v, force) {
    if (input.value === v && !force) { input.value = v; return; }
    input.value = v;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }

  /* ---------- the pop-over shell ---------- */

  var pop = null, current = null;

  function close(refocus) {
    if (!pop) return;
    pop.remove(); pop = null;
    document.removeEventListener('mousedown', outside, true);
    window.removeEventListener('resize', reposition);
    if (refocus && current) current.btn.focus();
    current = null;
  }
  function outside(e) { if (pop && !pop.contains(e.target) && (!current || !current.btn.contains(e.target))) close(false); }
  function reposition() {
    if (!pop || !current) return;
    var r = current.btn.getBoundingClientRect(), w = pop.offsetWidth, h = pop.offsetHeight;
    var left = Math.min(Math.max(8, r.left), window.innerWidth - w - 8);
    var top = r.bottom + 6;
    if (top + h > window.innerHeight - 8 && r.top - h - 6 > 8) top = r.top - h - 6;     // flip up when there is no room below
    pop.style.left = left + 'px'; pop.style.top = Math.max(8, top) + 'px';
  }

  function open(input, btn, kind) {
    if (current && current.input === input) { close(true); return; }
    close(false);
    current = { input: input, btn: btn };
    pop = document.createElement('div');
    pop.className = 'picker-pop picker-' + kind;
    pop.setAttribute('role', 'dialog');
    pop.setAttribute('aria-label', kind === 'date' ? 'Choose a date' : 'Choose a time');
    // inside a modal <dialog> everything outside it is inert, so the pop-over lives in the same dialog
    (btn.closest('dialog') || document.body).appendChild(pop);
    if (kind === 'date') buildCalendar(input); else buildWheel(input);
    reposition();
    window.addEventListener('resize', reposition);
    setTimeout(function () { document.addEventListener('mousedown', outside, true); }, 0);
    pop.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(true); }
    });
  }

  /* ---------- calendar ----------
   * One Day: tap a date. Several Days: tap any dates (Mon 7, Wed 9, Sat 12…), then Done.
   * Range: tap the first and the last day (1st to 10th), then Done. The modes show only on
   * fields marked data-multi; the choice is kept on the input (dataset.mode / dataset.dates). */

  function datesOf(input) { return (input.dataset.dates || '').split(',').filter(Boolean); }
  function multiText(input) {
    var mode = input.dataset.mode, ds = datesOf(input);
    if (mode === 'range' && ds.length === 2) {
      var a = parseIso(ds[0]), b = parseIso(ds[1]);
      return MONTHS[a.getMonth()].slice(0, 3) + ' ' + a.getDate() + ' – ' + (a.getMonth() === b.getMonth() ? '' : MONTHS[b.getMonth()].slice(0, 3) + ' ') + b.getDate();
    }
    if (mode === 'dates' && ds.length) {
      var first = parseIso(ds[0]), same = ds.every(function (k) { return parseIso(k).getMonth() === first.getMonth(); });
      if (ds.length > 4) return ds.length + ' days, from ' + MONTHS[first.getMonth()].slice(0, 3) + ' ' + first.getDate();
      return same ? MONTHS[first.getMonth()].slice(0, 3) + ' ' + ds.map(function (k) { return parseIso(k).getDate(); }).join(', ')
        : ds.map(function (k) { var d = parseIso(k); return MONTHS[d.getMonth()].slice(0, 3) + ' ' + d.getDate(); }).join(', ');
    }
    return '';
  }
  function setMulti(input, mode, list) {
    if (mode === 'one') { delete input.dataset.mode; delete input.dataset.dates; }
    else { input.dataset.mode = mode; input.dataset.dates = list.join(','); }
  }

  function buildCalendar(input) {
    var multi = input.hasAttribute('data-multi');
    var mode = multi && input.dataset.mode ? input.dataset.mode : 'one';
    var chosen = parseIso(input.value), today = new Date();
    var picked = mode === 'dates' ? datesOf(input) : [];
    var range = mode === 'range' ? datesOf(input) : [];
    var view = new Date((chosen || today).getFullYear(), (chosen || today).getMonth(), 1);
    var focusDay = chosen || today;

    pop.innerHTML =
      (multi ? '<div class="cal-modes" role="tablist">' +
        '<button type="button" class="cal-mode" data-mode="one">One Day</button>' +
        '<button type="button" class="cal-mode" data-mode="dates">Many Days</button>' +
        '<button type="button" class="cal-mode" data-mode="range">Range</button></div>' : '') +
      '<div class="cal-head">' +
        '<button type="button" class="cal-nav" data-step="-1" aria-label="Previous month"><svg viewBox="0 0 24 24"><path d="M15 6l-6 6 6 6"/></svg></button>' +
        '<div class="cal-title" aria-live="polite"></div>' +
        '<button type="button" class="cal-nav" data-step="1" aria-label="Next month"><svg viewBox="0 0 24 24"><path d="M9 6l6 6-6 6"/></svg></button>' +
      '</div>' +
      '<div class="cal-week">' + DAYS.map(function (d) { return '<span>' + d + '</span>'; }).join('') + '</div>' +
      '<div class="cal-grid" role="grid"></div>' +
      '<p class="cal-hint" aria-live="polite"></p>' +
      '<div class="pick-foot"></div>';
    var grid = pop.querySelector('.cal-grid'), title = pop.querySelector('.cal-title'), foot = pop.querySelector('.pick-foot'), hint = pop.querySelector('.cal-hint');

    function finishOne(d) { setMulti(input, 'one'); commit(input, d ? iso(d) : '', true); close(true); }
    function finishMulti() {
      if (mode === 'dates') {
        var list = picked.slice().sort();
        if (list.length <= 1) return finishOne(list.length ? parseIso(list[0]) : null);
        setMulti(input, 'dates', list); commit(input, list[0], true);
      } else {
        if (range.length < 2) return finishOne(range.length ? parseIso(range[0]) : null);
        setMulti(input, 'range', range); commit(input, range[0], true);
      }
      close(true);
    }

    function drawFoot() {
      Array.prototype.forEach.call(pop.querySelectorAll('.cal-mode'), function (b) { b.setAttribute('aria-pressed', String(b.dataset.mode === mode)); });
      if (mode === 'one') {
        // just the calendar; Today / Tomorrow are already next to the field
        foot.innerHTML = '<button type="button" class="pick-clear" aria-label="Clear the date">' + ICON_X + '<span>Clear</span></button>';
        hint.textContent = '';
      } else {
        var n = mode === 'dates' ? picked.length : range.length === 2 ? Math.round((parseIso(range[1]) - parseIso(range[0])) / 864e5) + 1 : range.length;
        hint.textContent = mode === 'dates' ? (n ? n + (n === 1 ? ' day' : ' days') + ' picked · tap again to remove' : 'Tap every day you want')
          : range.length === 0 ? 'Tap the first day' : range.length === 1 ? 'Now tap the last day' : n + ' days, ' + multiText({ dataset: { mode: 'range', dates: range.join(',') } });
        foot.innerHTML = '<button type="button" class="pick-clear" aria-label="Clear">' + ICON_X + '</button>' +
          '<button type="button" class="pick-done">Done</button>';
      }
    }
    function inRange(k) { return range.length === 2 && k >= range[0] && k <= range[1]; }
    function draw() {
      title.textContent = MONTHS[view.getMonth()] + ' ' + view.getFullYear();
      grid.innerHTML = '';
      var start = addDays(view, -view.getDay());
      for (var i = 0; i < 42; i++) {
        var d = addDays(start, i), k = iso(d);
        if (i === 35 && d.getMonth() !== view.getMonth()) break;
        var b = document.createElement('button');
        b.type = 'button'; b.className = 'cal-day'; b.textContent = d.getDate();
        b.dataset.iso = k;
        b.setAttribute('aria-label', DAY_NAMES[d.getDay()] + ', ' + MONTHS[d.getMonth()] + ' ' + d.getDate());
        if (d.getMonth() !== view.getMonth()) b.classList.add('out');
        if (sameDay(d, today)) b.classList.add('today');
        if (d < new Date(today.getFullYear(), today.getMonth(), today.getDate())) b.classList.add('past');
        var on = mode === 'one' ? sameDay(d, chosen) : mode === 'dates' ? picked.indexOf(k) >= 0 : range.indexOf(k) >= 0;
        if (on) { b.classList.add('sel'); b.setAttribute('aria-selected', 'true'); }
        if (mode === 'range' && inRange(k)) b.classList.add(range.indexOf(k) >= 0 ? (k === range[0] ? 'r-start' : 'r-end') : 'r-mid');
        b.tabIndex = sameDay(d, focusDay) ? 0 : -1;
        grid.appendChild(b);
      }
      drawFoot();
    }
    function tapDay(k) {
      if (mode === 'one') return finishOne(parseIso(k));
      if (mode === 'dates') { var i = picked.indexOf(k); if (i >= 0) picked.splice(i, 1); else picked.push(k); }
      else {
        if (range.length !== 1) range = [k];
        else if (k === range[0]) range = [];
        else range = k < range[0] ? [k, range[0]] : [range[0], k];
      }
      focusDay = parseIso(k); draw();
      var el = grid.querySelector('[data-iso="' + k + '"]'); if (el) el.focus();
    }
    function moveFocus(n) {
      focusDay = addDays(focusDay, n);
      if (focusDay.getMonth() !== view.getMonth() || focusDay.getFullYear() !== view.getFullYear()) view = new Date(focusDay.getFullYear(), focusDay.getMonth(), 1);
      draw();
      var el = grid.querySelector('[data-iso="' + iso(focusDay) + '"]'); if (el) el.focus();
    }

    pop.addEventListener('click', function (e) {
      var t = e.target.closest('button'); if (!t) return;
      if (t.classList.contains('cal-mode')) {
        mode = t.dataset.mode;
        if (mode === 'dates' && !picked.length && chosen) picked = [iso(chosen)];
        if (mode === 'range' && !range.length && chosen) range = [iso(chosen)];
        draw(); return;
      }
      if (t.classList.contains('cal-nav')) { view = new Date(view.getFullYear(), view.getMonth() + Number(t.dataset.step), 1); focusDay = new Date(view); draw(); return; }
      if (t.classList.contains('cal-day')) return tapDay(t.dataset.iso);
      if (t.dataset.days) return finishOne(addDays(today, Number(t.dataset.days)));
      if (t.classList.contains('pick-done')) return finishMulti();
      if (t.classList.contains('pick-clear')) { if (mode === 'one') return finishOne(null); picked = []; range = []; draw(); return; }
    });
    grid.addEventListener('keydown', function (e) {
      var step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[e.key];
      if (step) { e.preventDefault(); moveFocus(step); }
      else if (e.key === 'PageUp' || e.key === 'PageDown') { e.preventDefault(); var x = new Date(focusDay); x.setMonth(x.getMonth() + (e.key === 'PageUp' ? -1 : 1)); moveFocus(Math.round((x - focusDay) / 864e5)); }
    });
    draw();
    var f = grid.querySelector('[tabindex="0"]'); if (f) f.focus();
  }

  /* ---------- scroll-wheel clock ----------
   * Three rows show (before · chosen · after). One mouse-wheel notch, one arrow key or one
   * swipe step moves exactly one number: nothing is skipped. Minutes go 00 … 59. */

  function buildWheel(input) {
    var v = /^(\d{1,2}):(\d{2})/.exec(input.value || '');
    var h, m;
    if (v) { h = +v[1]; m = +v[2]; }
    else {
      // nothing set yet: the next full hour (or an hour after the start time for the end field)
      var from = input.name === 'end' && input.form && input.form.elements.time ? /^(\d{1,2}):(\d{2})/.exec(input.form.elements.time.value) : null;
      if (from) { h = (+from[1] + 1) % 24; m = +from[2]; } else { h = (new Date().getHours() + 1) % 24; m = 0; }
    }
    var mins = []; for (var i = 0; i < 60; i++) mins.push(i);
    var cols = {
      h: { items: [12, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], fmt: String, label: 'Hours' },
      m: { items: mins, fmt: pad, label: 'Minutes' },
      ap: { items: ['AM', 'PM'], fmt: String, label: '' }
    };
    var state = { h: h % 12, m: m, ap: h >= 12 ? 1 : 0 };

    pop.innerHTML =
      '<div class="wheels"></div>' +
      '<div class="pick-foot">' +
        '<button type="button" class="pick-chip" data-t="09:00">9 AM</button>' +
        '<button type="button" class="pick-chip" data-t="13:00">1 PM</button>' +
        '<button type="button" class="pick-chip" data-t="18:00">6 PM</button>' +
        '<button type="button" class="pick-clear" aria-label="Clear the time">' + ICON_X + '</button>' +
        '<button type="button" class="pick-done">Done</button>' +
      '</div>';
    var wrap = pop.querySelector('.wheels');

    function value() { return pad(state.h + (state.ap ? 12 : 0)) + ':' + pad(cols.m.items[state.m]); }

    Object.keys(cols).forEach(function (key) {
      var c = cols[key];
      var el = document.createElement('div');
      el.className = 'wheel wheel-' + key; el.tabIndex = 0;
      el.setAttribute('role', 'listbox'); el.setAttribute('aria-label', c.label || 'AM or PM');
      el.innerHTML = '<div class="wheel-pad"></div>' + c.items.map(function (it, i) {
        return '<div class="wheel-item" role="option" data-i="' + i + '"><span class="wv">' + c.fmt(it) + '</span>' +
          (c.label ? '<span class="wl">' + c.label + '</span>' : '') + '</div>';
      }).join('') + '<div class="wheel-pad"></div>';
      wrap.appendChild(el);
      c.el = el;

      function mark() {
        Array.prototype.forEach.call(el.querySelectorAll('.wheel-item'), function (n, i) {
          n.classList.toggle('on', i === state[key]); n.setAttribute('aria-selected', String(i === state[key]));
        });
      }
      c.go = function (i, smooth) {
        i = Math.max(0, Math.min(c.items.length - 1, i));
        state[key] = i; mark();
        el.scrollTo({ top: i * ITEM, behavior: smooth ? 'smooth' : 'auto' });
      };
      // mouse wheel / trackpad: one step per notch (small trackpad moves add up to one step)
      var acc = 0, lastStep = 0;
      el.addEventListener('wheel', function (e) {
        e.preventDefault();
        var d = e.deltaMode === 1 ? e.deltaY * 40 : e.deltaY;
        acc += d;
        var t = Date.now();
        if (Math.abs(acc) >= 30 && t - lastStep > 60) { c.go(state[key] + (acc > 0 ? 1 : -1), true); acc = 0; lastStep = t; }
      }, { passive: false });
      // touch swipe: native scroll with snapping; pick what ends in the middle
      var settle = null;
      el.addEventListener('scroll', function () {
        clearTimeout(settle);
        settle = setTimeout(function () {
          var i = Math.round(el.scrollTop / ITEM);
          if (i !== state[key]) { state[key] = Math.max(0, Math.min(c.items.length - 1, i)); mark(); }
          if (Math.abs(el.scrollTop - state[key] * ITEM) > 1) el.scrollTo({ top: state[key] * ITEM, behavior: 'smooth' });
        }, 90);
      });
      el.addEventListener('click', function (e) { var it = e.target.closest('.wheel-item'); if (it) c.go(Number(it.dataset.i), true); });
      el.addEventListener('keydown', function (e) {
        if (e.key === 'ArrowDown') { e.preventDefault(); c.go(state[key] + 1, true); }
        else if (e.key === 'ArrowUp') { e.preventDefault(); c.go(state[key] - 1, true); }
        else if (e.key === 'Enter') { e.preventDefault(); done(); }
        else if (/^\d$/.test(e.key) && key !== 'ap') {
          // typing a number jumps to it
          var n = Number(e.key), idx = c.items.indexOf(key === 'h' ? (n === 0 ? 12 : n) : n);
          if (idx >= 0) c.go(idx, true);
        }
      });
    });

    function done() { commit(input, value()); close(true); }
    pop.addEventListener('click', function (e) {
      var b = e.target.closest('button'); if (!b) return;
      if (b.classList.contains('pick-done')) return done();
      if (b.classList.contains('pick-clear')) { commit(input, ''); return close(true); }
      if (b.dataset.t) { commit(input, b.dataset.t); return close(true); }
    });

    requestAnimationFrame(function () {
      Object.keys(cols).forEach(function (k) { cols[k].go(state[k], false); });
      cols.h.el.focus();
    });
    pop.__value = value;
  }

  /* ---------- start ---------- */

  function enhanceAll(scope) {
    Array.prototype.forEach.call((scope || document).querySelectorAll('input[type="date"], input[type="time"]'), enhance);
  }
  root.VT = root.VT || {};
  root.VT.pickers = { enhanceAll: enhanceAll, close: close, dateText: dateText, timeText: timeText, setMulti: setMulti, multiText: multiText };
  // a dialog closing takes its pop-over with it
  document.addEventListener('close', function () { close(false); }, true);
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () { enhanceAll(); });
  else enhanceAll();
})(typeof window !== 'undefined' ? window : this);
