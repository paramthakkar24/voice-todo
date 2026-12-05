/* The real date and time, from the internet, not from this device.
 * The page asks its own server (Vercel when live) for the current time: the server's clock is kept in sync
 * over the internet. If this device's clock is off by more than a minute, every `new Date()` and `Date.now()`
 * in the app is moved by that difference, so "today", "late", "missed" and reminders use the real time.
 * (A browser page may not read Google's clock directly: other sites' replies are closed to it.)
 * If the server can't be reached, the device clock is used as before. */
(function (root) {
  'use strict';
  var RealDate = root.Date;
  var offset = 0;

  function apply(ms) {
    offset = ms;
    if (Math.abs(offset) < 60e3 || root.Date !== RealDate) return;   // close enough, or already fixed
    function FixedDate() {
      var a = arguments;
      if (!(this instanceof FixedDate)) return new RealDate(RealDate.now() + offset).toString();
      if (a.length === 0) return new RealDate(RealDate.now() + offset);
      return new (Function.prototype.bind.apply(RealDate, [null].concat(Array.prototype.slice.call(a))))();
    }
    FixedDate.prototype = RealDate.prototype;
    FixedDate.now = function () { return RealDate.now() + offset; };
    FixedDate.UTC = RealDate.UTC;
    FixedDate.parse = RealDate.parse;
    root.Date = FixedDate;
    try { root.dispatchEvent(new CustomEvent('vt-clock', { detail: { offset: offset } })); } catch (e) { /* old browsers */ }
  }

  function sync() {
    if (!root.fetch || !root.location || !/^https?:/.test(root.location.protocol)) return;
    var sent = RealDate.now();
    fetch(root.location.pathname + '?t=' + sent, { method: 'HEAD', cache: 'no-store' }).then(function (res) {
      var h = res.headers.get('date');
      if (!h) return;
      var got = RealDate.now(), server = new RealDate(h).getTime();
      if (isNaN(server)) return;
      // the header is whole seconds; take the middle of the trip and half a second
      apply(server + 500 - (sent + got) / 2);
    }).catch(function () { /* offline: the device clock it is */ });
  }

  root.VT = root.VT || {};
  root.VT.clock = { offset: function () { return offset; }, sync: sync };
  sync();
})(typeof window !== 'undefined' ? window : this);
