(function () {
  if (window.hzIdle) return;
  var LIMIT = 10 * 60000, WARN = 9 * 60000;
  var AT = 'hz_admin_active', TAB = 'hz_idle_tab', OUT = 'hz_idle_out', CREDS = 'nadiya_admin_creds';
  var NADIYA = 'https://family-radar-server.onrender.com/nadiya/api';
  var EVENTS = ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart', 'scroll'];
  var ended = false, mem = 0, marked = 0, told = 0, box = null, peers = [];
  var framed = false;
  try { framed = window.top !== window; } catch (e) { framed = true; }

  function read(s, k) { try { return window[s].getItem(k); } catch (e) { return null; } }
  function write(s, k, v) { try { if (v === null) window[s].removeItem(k); else window[s].setItem(k, v); } catch (e) {} }
  function creds() { try { var c = JSON.parse(read('sessionStorage', CREDS)); return c && c.staffToken ? c : null; } catch (e) { return null; } }
  function mark() { mem = Date.now(); write('localStorage', AT, String(mem)); }
  function idle() { return Date.now() - (Number(read('localStorage', AT)) || mem); }
  function arm() {
    var c = creds();
    if (!c) return false;
    var key = String(c.staffToken).slice(-16);
    if (read('sessionStorage', TAB) !== key) { write('sessionStorage', TAB, key); mark(); }
    return true;
  }
  function send(kind) {
    peers.forEach(function (p) { try { if (!p.w.closed) p.w.postMessage({ hz: kind }, p.o); } catch (e) {} });
  }
  function hide() { if (box) { box.remove(); box = null; } }
  function show(left) {
    if (!box) {
      box = document.createElement('div');
      box.id = 'hzIdleBox';
      box.setAttribute('role', 'alertdialog');
      box.style.cssText = 'position:fixed;inset:0;z-index:2147483647;display:flex;align-items:center;justify-content:center;padding:20px;background:rgba(4,8,14,.72);font:15px/1.5 system-ui,-apple-system,Segoe UI,Roboto,sans-serif';
      box.innerHTML = '<div style="max-width:360px;padding:24px;border:1px solid rgba(255,255,255,.18);border-radius:18px;background:#1a212c;color:#eef3f8;text-align:center"><b style="font-size:17px">Ви ще тут?</b><p style="margin:10px 0 18px;color:#c5d0dd">Вихід із керування через <span></span> с.</p><button type="button" style="min-height:42px;padding:0 24px;border:0;border-radius:10px;background:linear-gradient(120deg,#6aa8ff,#35d6c4);color:#05131c;font:inherit;font-weight:700;cursor:pointer">Я тут</button></div>';
      box.querySelector('button').onclick = function () { mark(); hide(); send('active'); };
      document.body.appendChild(box);
    }
    box.querySelector('span').textContent = left;
  }
  function end(byIdle) {
    if (ended) return;
    ended = true;
    var token = read('localStorage', 'nadiya_token'), me = null;
    try { me = JSON.parse(read('localStorage', 'nadiya_me')); } catch (e) {}
    if (token && me && me.role === 'admin') {
      try { fetch(NADIYA + '/logout', { method: 'POST', keepalive: true, headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: '{}' }).catch(function () {}); } catch (e) {}
      write('localStorage', 'nadiya_token', null);
      write('localStorage', 'nadiya_me', null);
    }
    write('localStorage', 'hz_drv', null);
    write('sessionStorage', CREDS, null);
    write('sessionStorage', 'nadiya_doctor_creds', null);
    write('sessionStorage', TAB, null);
    if (byIdle) write('sessionStorage', OUT, '1');
    else send('logout');
    location.reload();
  }
  function bump(e) {
    if (ended || (e && e.isTrusted === false) || !creds()) return;
    if (!framed && !arm()) return;
    if (idle() >= LIMIT) { if (!framed) end(true); return; }
    var now = Date.now();
    if (now - marked > 3000) { marked = now; mark(); }
    if (now - told > 5000) { told = now; send('active'); }
    hide();
  }
  function attach(doc) { EVENTS.forEach(function (n) { doc.addEventListener(n, bump, { capture: true, passive: true }); }); }
  function frames(doc) {
    var list = doc.querySelectorAll('iframe');
    for (var i = 0; i < list.length; i++) {
      try { var d = list[i].contentDocument; if (d) { attach(d); frames(d); } } catch (e) {}
    }
  }
  function check() {
    if (ended) return;
    if (!arm()) { hide(); return; }
    frames(document);
    var passed = idle();
    if (passed >= LIMIT) end(true);
    else if (passed >= WARN && document.body) show(Math.ceil((LIMIT - passed) / 1000));
    else hide();
  }

  window.hzIdle = {
    end: end,
    keep: function () { if (creds()) mark(); },
    peer: function (w, o) { peers = peers.filter(function (p) { return !p.w.closed && p.w !== w; }); peers.push({ w: w, o: o }); }
  };
  attach(document);
  if (framed) return;
  window.addEventListener('message', function (e) {
    var ok = peers.some(function (p) { return p.w === e.source && p.o === e.origin; });
    if (ok && e.data && e.data.hz === 'active' && creds() && idle() < LIMIT) { mark(); hide(); }
  });
  document.addEventListener('visibilitychange', check);
  window.addEventListener('pageshow', check);
  setInterval(check, 1000);
  check();
})();
