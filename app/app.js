// Застосунок «Надія»: листування пацієнта з адміністратором і лікарем, платні консультації.
// Та сама сторінка — для пацієнта, лікаря й адміністратора (у застосунку на телефоні й у браузері).
'use strict';
(() => {
  const API = 'https://family-radar-server.onrender.com/nadiya/api';
  const version = '2026-12-21';
  const notice = (label, control) => h('label', {class:'check'}, control, h('span', {}, label + ' ', h('a',{href:'/privacy_policy.html', target:'_blank',rel:'noopener noreferrer',text:'Захист даних'})));
  const checkbox = () => h('input',{type:'checkbox'});
  const offer = () => h('a',{href:'/public_offer.html',target:'_blank',rel:'noopener noreferrer',text:'Умови та повернення коштів'});
  const destination = () => {
    const target = S.me?.role === 'patient' && sessionStorage.getItem('nadiya_booking') === '1' ? '#/book' : '#/';
    sessionStorage.removeItem('nadiya_booking');
    if (location.hash === target) route(); else location.hash = target;
  };
  const $app = document.getElementById('app');
  const $toast = document.getElementById('toast');
  const NA = window.NadiyaApp || null; // міст Андроїд-застосунку (якщо відкрито в ньому)

  const store = {
    get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
    set: (k, v) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch {} },
  };
  const S = {
    token: store.get('nadiya_token'),
    me: (() => { try { return JSON.parse(store.get('nadiya_me') || 'null'); } catch { return null; } })(),
    threads: [], tab: null, listTimer: null, cur: null, blobs: new Map(),
  };

  // ---------- дрібниці ----------
  function h(tag, props, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'text') el.textContent = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (k === 'value') el.value = v;
      else el.setAttribute(k, v === true ? '' : v);
    }
    for (const c of kids.flat()) if (c != null && c !== false) el.append(c instanceof Node ? c : document.createTextNode(String(c)));
    return el;
  }
  let toastT;
  function toast(msg, ms = 3500) {
    $toast.textContent = msg; $toast.classList.add('on');
    clearTimeout(toastT); toastT = setTimeout(() => $toast.classList.remove('on'), ms);
  }
  const TZ = { timeZone: 'Europe/Kyiv' };
  const fmtTime = (ts) => new Date(ts).toLocaleTimeString('uk-UA', { ...TZ, hour: '2-digit', minute: '2-digit' });
  const fmtDay = (ts) => new Date(ts).toLocaleDateString('uk-UA', { ...TZ, day: 'numeric', month: 'long' });
  const fmtShort = (ts) => {
    const d = new Date(ts), n = new Date();
    return d.toDateString() === n.toDateString() ? fmtTime(ts) : d.toLocaleDateString('uk-UA', { ...TZ, day: '2-digit', month: '2-digit' });
  };
  function left(ms) {
    if (ms <= 0) return 'час минув';
    const hh = Math.floor(ms / 3600000), mm = Math.floor((ms % 3600000) / 60000);
    return hh ? `${hh} год ${mm} хв` : `${mm} хв`;
  }
  const initials = (n) => String(n || '?').trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join('').toUpperCase() || '?';
  function ask(text, okText) {
    return new Promise((res) => {
      const done = (v) => { box.remove(); res(v); };
      const ok = h('button', { class: 'btn primary', type: 'button', text: okText || 'Так', onclick: () => done(true) });
      const box = h('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true', onclick: (e) => { if (e.target === box) done(false); } },
        h('div', { class: 'card' }, h('p', { style: 'margin:0 0 18px;font-size:16px', text }),
          h('div', { class: 'acts' }, h('button', { class: 'btn ghost', type: 'button', text: 'Ні', onclick: () => done(false) }), ok)));
      document.body.append(box); ok.focus();
    });
  }
  const newClientId = () => 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
  const isStaff = () => S.me && S.me.role !== 'patient';
  const STATUS = { pending_payment: 'Очікує оплати', active: 'Активна', closed: 'Завершена', expired: 'Час минув', open: '' };

  // ---------- звертання до сервера ----------
  class ApiErr extends Error { constructor(status, code, msg) { super(msg); this.status = status; this.code = code; } }
  async function api(method, path, { body, raw, headers = {}, blob } = {}) {
    const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), 90000);
    const hd = { ...headers };
    if (S.token) hd.Authorization = 'Bearer ' + S.token;
    if (body !== undefined) hd['Content-Type'] = 'application/json';
    let r;
    try {
      r = await fetch(API + path, { method, headers: hd, body: raw !== undefined ? raw : body !== undefined ? JSON.stringify(body) : undefined, signal: ctl.signal });
    } catch (e) {
      throw new ApiErr(0, 'network', 'Немає зв\'язку з сервером. Перевірте інтернет.');
    } finally { clearTimeout(t); }
    if (blob && r.ok) return r.blob();
    let d = {};
    try { d = await r.json(); } catch {}
    if (r.status === 401 && path !== '/login') { logout(true); throw new ApiErr(401, 'unauthorized', 'Увійдіть знову.'); }
    if (!r.ok || d.ok === false) {
      const msg = d.message || (r.status >= 500 ? 'Сервер тимчасово недоступний. Спробуйте за хвилину.' : 'Помилка запиту.');
      throw new ApiErr(r.status, d.error || 'error', msg);
    }
    return d;
  }

  // ---------- сповіщення застосунку ----------
  function registerPush(token) {
    if (!S.token) return;
    let t = token;
    if (!t && NA && NA.getPushToken) { try { t = NA.getPushToken(); } catch {} }
    if (t) api('POST', '/push/register', { body: { token: t, platform: 'android' } }).catch(() => {});
  }
  window.__nadiyaPushToken = (t) => registerPush(t);
  window.__nadiyaOpenThread = (id) => { if (id) location.hash = '#/t/' + id; };
  window.__nadiyaOpenSection = (sec) => { if (/^(book|card|docs)$/.test(sec)) location.hash = '#/' + sec; };

  // ---------- вхід / вихід ----------
  function saveAuth(d) {
    S.token = d.token; S.me = d.me;
    store.set('nadiya_token', d.token); store.set('nadiya_me', JSON.stringify(d.me));
    registerPush();
  }
  // Запит на видалення акаунта й даних (вимога Google Play): іде адміністратору в чат підтримки
  async function deleteAccount() {
    if (!(await ask('Видалити ваш акаунт, листування, файли й медичну картку? Ми видалимо все протягом 30 днів (крім записів, які клініка зобовʼязана зберігати за законом). Скасувати буде неможливо.', 'Видалити акаунт'))) return;
    try {
      const d = await api('GET', '/support');
      await api('POST', `/threads/${d.thread.id}/messages`, { body: { clientId: newClientId(), text: '🗑 ЗАПИТ НА ВИДАЛЕННЯ АКАУНТА: прошу видалити мій акаунт і всі мої дані (' + (S.me.email || '') + ').' } });
      toast('Запит на видалення надіслано. Ми видалимо акаунт і дані протягом 30 днів і повідомимо вас.', 7000);
    } catch (e) { toast('Не вдалося надіслати запит. Напишіть на andriyherts@gmail.com з темою «Видалити акаунт».', 8000); }
  }

  function logout(silent) {
    if (!silent && S.token) {
      let pt = null;
      try { pt = NA && NA.getPushToken ? NA.getPushToken() : null; } catch {}
      api('POST', '/logout', { body: pt ? { pushToken: pt } : {} }).catch(() => {}); // і сповіщення цього акаунта на цей телефон більше не йдуть
    }
    S.token = null; S.me = null; S.threads = [];
    driveToken = null; driveTokenAt = 0;
    sessionStorage.removeItem('nadiya_admin_creds');
    sessionStorage.removeItem('nadiya_doctor_creds');
    sessionStorage.removeItem('nadiya_booking');
    store.set('hz_user', null);
    store.set('nadiya_token', null); store.set('nadiya_me', null);
    stopTimers();
    for (const u of S.blobs.values()) URL.revokeObjectURL(u);
    S.blobs.clear();
    if (location.hash !== '#/login') location.hash = '#/login'; else route();
  }

  function stopTimers() {
    clearInterval(S.listTimer); S.listTimer = null;
    if (S.cur) { clearTimeout(S.cur.timer); clearInterval(S.cur.clock); S.cur = null; }
  }

  // Повтори, поки сервер клініки прокидається (до ~хвилини)
  async function withWake(fn, $msg) {
    for (let i = 0; ; i++) {
      try { return await fn(); }
      catch (e) {
        if (e.code !== 'site_unavailable' || i >= 5) throw e;
        $msg.textContent = 'Сервер клініки прокидається — ще кілька секунд…';
        await new Promise((r) => setTimeout(r, 12000));
      }
    }
  }

  async function owner(password) {
    const r = await fetch('https://andreygerc11-music-site.onrender.com/api/wife-blog/verify', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ login: 'administration@dev.com', password }) });
    if (r.status === 429) throw new Error('Забагато спроб. Зачекайте кілька хвилин.');
    const d = await r.json().catch(() => ({}));
    if (!r.ok || !d.staffToken) throw new Error(r.status === 403 ? 'Невірний логін або пароль' : 'Сервер не відповів. Спробуйте ще раз.');
    sessionStorage.setItem('nadiya_admin_creds', JSON.stringify({ login: 'administration@dev.com', staffToken: d.staffToken }));
    location.replace('/admin');
  }

  function viewLogin() {
    const err = h('div', { class: 'err', role: 'alert' });
    const googleAgree = checkbox();
    const login = h('input', { type: 'text', autocomplete: 'username', required: true, inputmode: 'email' });
    const pass = h('input', { type: 'password', autocomplete: 'current-password', required: true });
    const btn = h('button', { class: 'btn primary block', type: 'submit', text: 'Увійти' });
    const form = h('form', { class: 'card auth', onsubmit: async (e) => {
      e.preventDefault(); err.textContent = ''; btn.disabled = true; btn.textContent = 'Входимо…';
      try {
        if (!NA && window.top === window && /^administration@dev\.com$/i.test(login.value.trim())) return await owner(pass.value);
        const d = await withWake(() => api('POST', '/login', { body: { login: login.value.trim(), password: pass.value } }), err);
        if (d.confirm) return askCode(d.email);
        saveAuth(d); destination();
      } catch (ex) { err.textContent = ex.message; }
      finally { btn.disabled = false; btn.textContent = 'Увійти'; }
    } },
      h('h1', { text: 'Вхід' }),
      h('p', { class: 'lead', text: 'Для пацієнтів і лікарів: консультації, запис і чат з клінікою «Надія».' }),
      h('label', { class: 'f' }, 'Пошта (лікарі — логін)', login),
      h('label', { class: 'f' }, 'Пароль', pass),
      err, btn,
      h('button', { type: 'button', class: 'link', text: 'Забули пароль?', onclick: () => { S.forgotMail = login.value.includes('@') ? login.value.trim() : ''; location.hash = '#/forgot'; } }),
      h('div', { class: 'or', text: 'або' }),
      notice('Для входу через Google погоджуюся передати ім’я й пошту та створити кабінет, якщо його ще немає.',googleAgree),
      googleButton(err,googleAgree),
      h('div', { class: 'switch' }, 'Немає акаунта? ', h('button', { type: 'button', text: 'Зареєструватися', onclick: () => { location.hash = '#/register'; } })));
    $app.replaceChildren(topBar(), h('div', { class: 'center' }, form));
    if (window.matchMedia && matchMedia('(pointer:fine)').matches) login.focus(); // на телефоні клавіатура не вискакує сама
  }

  function viewRegister() {
    const err = h('div', { class: 'err', role: 'alert' });
    const f = {
      fullName: h('input', { type: 'text', autocomplete: 'name', required: true }),
      email: h('input', { type: 'email', autocomplete: 'email', required: true }),
      phone: h('input', { type: 'tel', autocomplete: 'tel', placeholder: '+380…' }),
      birthDate: h('input', { type: 'date' }),
      password: h('input', { type: 'password', autocomplete: 'new-password', required: true, minlength: '10', maxlength:'72' }),
    };
    const agree = h('input', { type: 'checkbox', required: true });
    const btn = h('button', { class: 'btn primary block', type: 'submit', text: 'Створити акаунт' });
    const form = h('form', { class: 'card auth', onsubmit: async (e) => {
      e.preventDefault(); err.textContent = '';
      if (f.password.value.length < 10 || new TextEncoder().encode(f.password.value).length > 72) { err.textContent = 'Пароль має містити щонайменше 10 символів і займати до 72 байтів.'; return; }
      btn.disabled = true; btn.textContent = 'Створюємо…';
      try {
        const body = { fullName: f.fullName.value.trim(), email: f.email.value.trim(), phone: f.phone.value.trim(), birthDate: f.birthDate.value, password: f.password.value, terms:agree.checked, version };
        S.draft = body;
        const d = await withWake(() => api('POST', '/register', { body }), err);
        if (d.confirm) return askCode(d.email);
        S.draft = null; saveAuth(d); destination();
      } catch (ex) { err.textContent = ex.message; }
      finally { btn.disabled = false; btn.textContent = 'Створити акаунт'; }
    } },
      h('h1', { text: 'Реєстрація' }),
      h('p', { class: 'lead', text: 'Акаунт діє і в застосунку, і на сайті nadiya.pp.ua.' }),
      h('label', { class: 'f' }, "Прізвище, ім'я, по батькові", f.fullName),
      h('label', { class: 'f' }, 'Пошта', f.email),
      h('label', { class: 'f' }, 'Телефон', f.phone),
      h('label', { class: 'f' }, 'Дата народження', f.birthDate),
      h('label', { class: 'f' }, 'Пароль (від 10 символів)', f.password),
      h('label', { class: 'check' }, agree, h('span', {}, 'Погоджуюсь на обробку персональних даних згідно з ',
        h('a', { href: '/privacy_policy', target: '_blank', rel: 'noopener', text: 'Політикою конфіденційності' }), ' і приймаю ',
        h('a', { href: '/public_offer', target: '_blank', rel: 'noopener', text: 'публічну оферту' }))),
      err, btn,
      h('div', { class: 'or', text: 'або' }), googleButton(err,agree),
      h('div', { class: 'switch' }, 'Вже є акаунт? ', h('button', { type: 'button', text: 'Увійти', onclick: () => { location.hash = '#/login'; } })));
    if (S.draft) {
      for (const k of Object.keys(f)) f[k].value = S.draft[k];
      agree.checked = !!S.draft.terms;
    }
    $app.replaceChildren(topBar(), h('div', { class: 'center' }, form));
  }

  const pendingMail = () => { try { return sessionStorage.getItem('nadiya_confirm') || ''; } catch { return ''; } };
  function askCode(email) {
    try { sessionStorage.setItem('nadiya_confirm', email); } catch {}
    S.sentAt = Date.now();
    if (location.hash === '#/confirm') route(); else location.hash = '#/confirm';
  }
  const codeInput = () => h('input', { type: 'text', class: 'code', inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: '6', pattern: '[0-9]{6}', required: true });
  function resendButton(err, send) {
    const btn = h('button', { type: 'button', class: 'btn ghost block', onclick: async () => {
      btn.disabled = true; err.textContent = '';
      try { await send(); S.sentAt = Date.now(); toast('Код надіслано ще раз.'); }
      catch (ex) { err.textContent = ex.message; }
      tick();
    } });
    let timer = null;
    const tick = () => {
      clearTimeout(timer);
      const wait = Math.ceil(((S.sentAt || 0) + 60000 - Date.now()) / 1000);
      btn.disabled = wait > 0;
      btn.textContent = wait > 0 ? `Надіслати ще раз (${wait} с)` : 'Надіслати ще раз';
      if (wait > 0) timer = setTimeout(() => { if (btn.isConnected) tick(); }, 1000);
    };
    tick();
    return btn;
  }
  function codeForm(label, submit, ...kids) {
    const btn = h('button', { class: 'btn primary block', type: 'submit', text: label });
    return h('form', { class: 'card auth', onsubmit: async (e) => {
      e.preventDefault(); btn.disabled = true; btn.textContent = 'Зачекайте…';
      try { await submit(); }
      finally { btn.disabled = false; btn.textContent = label; }
    } }, ...kids.map((k) => k === 'submit' ? btn : k));
  }
  function finishAuth(d) {
    try { sessionStorage.removeItem('nadiya_confirm'); } catch {}
    S.draft = null; saveAuth(d); destination();
  }

  function viewConfirm() {
    const email = pendingMail();
    const err = h('div', { class: 'err', role: 'alert' });
    const code = codeInput();
    const form = codeForm('Підтвердити', async () => {
      err.textContent = '';
      try { finishAuth(await withWake(() => api('POST', '/confirm', { body: { email, code: code.value.trim() } }), err)); }
      catch (ex) { err.textContent = ex.message; }
    },
      h('h1', { text: 'Код із листа' }),
      h('p', { class: 'lead' }, 'Введіть 6 цифр, які ми надіслали на ', h('b', { text: email }), '. Немає листа — перевірте «Спам».'),
      h('label', { class: 'f' }, 'Код', code),
      err, 'submit',
      resendButton(err, () => api('POST', '/confirm/resend', { body: { email } })),
      h('button', { type: 'button', class: 'link', text: 'Змінити пошту', onclick: () => { location.hash = '#/register'; } }));
    $app.replaceChildren(topBar(), h('div', { class: 'center' }, form));
    code.focus();
  }

  function viewForgot() {
    const err = h('div', { class: 'err', role: 'alert' });
    const email = h('input', { type: 'email', autocomplete: 'email', required: true, value: S.forgotMail || '' });
    const code = codeInput();
    const pass = h('input', { type: 'password', autocomplete: 'new-password', required: true, minlength: '10', maxlength: '72' });
    const send = () => api('POST', '/forgot', { body: { email: email.value.trim() } });
    const back = h('button', { type: 'button', class: 'link', text: 'Повернутися до входу', onclick: () => { location.hash = '#/login'; } });
    const show = (...nodes) => $app.replaceChildren(topBar(), h('div', { class: 'center' }, ...nodes));
    const second = () => {
      const again = resendButton(err, send);
      show(codeForm('Зберегти пароль', async () => {
        err.textContent = '';
        try { finishAuth(await withWake(() => api('POST', '/reset', { body: { email: email.value.trim(), code: code.value.trim(), password: pass.value } }), err)); }
        catch (ex) { err.textContent = ex.message; }
      },
        h('h1', { text: 'Новий пароль' }),
        h('p', { class: 'lead' }, 'Якщо ', h('b', { text: email.value.trim() }), ' зареєстрована, ми надіслали на неї код. Немає листа — перевірте «Спам».'),
        h('label', { class: 'f' }, 'Код із листа', code),
        h('label', { class: 'f' }, 'Новий пароль (від 10 символів)', pass),
        err, 'submit', again,
        h('button', { type: 'button', class: 'link', text: 'Змінити пошту', onclick: () => { err.textContent = ''; code.value = ''; first(); } }), back));
      code.focus();
    };
    const first = () => show(codeForm('Отримати код', async () => {
      err.textContent = '';
      try { await withWake(send, err); S.sentAt = Date.now(); err.textContent = ''; second(); }
      catch (ex) { err.textContent = ex.message; }
    },
      h('h1', { text: 'Забули пароль?' }),
      h('p', { class: 'lead', text: 'Вкажіть пошту, з якою ви реєструвалися. Надішлемо код.' }),
      h('label', { class: 'f' }, 'Пошта', email),
      err, 'submit', back));
    first();
  }

  function topBar(extra) {
    return h('div', { class: 'top' },
      h(NA ? 'div' : 'a', { class: 'logo', href: NA ? null : '/', title: NA ? null : 'На головну сайту' }, h('img', { src: '/logo.png', alt: '' }), h('div', { class: 'nd-logo' }, 'НадіЯ', h('span', { text: '.' }))),
      h('div', { class: 'grow' }), extra || null);
  }

  // ---------- головний екран: список розмов ----------
  let $listPane, $chatPane;
  function viewMain(threadId, section) {
    S.section = section || 'chats';
    if (!$listPane || !$app.contains($listPane)) {
      const who = h('div', { class: 'grow' },
        h('div', { class: 'title', text: S.me.name }),
        h('div', { class: 'sub', text: S.me.role === 'patient' ? S.me.email : S.me.role === 'admin' ? 'Адміністратор' : 'Лікар' }));
      const head = h('div', { class: 'top' },
        h(NA ? 'div' : 'a', { class: 'logo', href: NA ? null : '/', title: NA ? null : 'На головну сайту' }, h('img', { src: '/logo.png', alt: '' }), h('div', { class: 'nd-logo nd-in' }, 'НадіЯ', h('span', { text: '.' }))), who,
        isStaff() ? h('button', { class: 'icon-btn', 'aria-label': 'Кабінет лікаря на сайті', title: 'Медкартки пацієнтів і розклад (кабінет лікаря на сайті)', onclick: () => { location.href = '/doctor-dashboard'; } }, h('i', { class: 'fa-solid fa-hospital-user' })) : null,
        h('button', { class: 'icon-btn', 'aria-label': 'Оновити', title: 'Оновити', onclick: () => { loadThreads(); if (S.section !== 'chats') renderSection(); } }, h('i', { class: 'fa-solid fa-rotate' })),
        S.me.role === 'patient' ? h('button', { class: 'icon-btn', 'aria-label': 'Видалити акаунт і дані', title: 'Видалити акаунт і дані', onclick: deleteAccount }, h('i', { class: 'fa-solid fa-user-xmark' })) : null,
        h('button', { class: 'icon-btn', 'aria-label': 'Вийти', title: 'Вийти', onclick: async () => { if (await ask('Вийти з акаунта?', 'Вийти')) logout(); } }, h('i', { class: 'fa-solid fa-right-from-bracket' })));
      // ліва колонка (на телефоні ховається, коли відкрита розмова) і права — розмова
      $listPane = h('div', { class: 'pane-list' }, head);
      $listPane.$body = h('div', { class: 'list-body' });
      $listPane.append($listPane.$body);
      $listPane.$nav = navBar(); $listPane.append($listPane.$nav);
      $chatPane = h('div', { class: 'pane-chat empty' });
      $app.replaceChildren(h('div', { class: 'split two' }, $listPane, $chatPane));
      renderList();
      loadThreads();
      if (S.me.role === 'patient' && !S.promo && !/NadiyaPlay/.test(navigator.userAgent)) loadPromo(); // у версії з Google Play реклами інших застосунків нема
      clearInterval(S.listTimer);
      S.listTimer = setInterval(() => { if (!document.hidden) loadThreads(); }, 15000);
    }
    if (threadId) { $listPane.classList.add('has-chat'); $chatPane.classList.remove('empty'); openThread(threadId); }
    else {
      $listPane.classList.remove('has-chat'); $chatPane.classList.add('empty');
      if (S.cur) { clearTimeout(S.cur.timer); clearInterval(S.cur.clock); S.cur = null; }
      $chatPane.replaceChildren(h('div', { class: 'center muted', text: isStaff() ? 'Оберіть розмову зліва' : '' }));
      if (S.section === 'chats') renderList(); else renderSection();
    }
    updateNav();
  }

  async function loadThreads() {
    try {
      const d = await api('GET', '/threads');
      S.threads = d.threads;
      renderList();
    } catch (e) { if (e.status !== 401) toast(e.message); }
  }

  function threadTitle(t) {
    if (t.type === 'support') return S.me.role === 'patient' ? 'Адміністратор клініки' : t.patient.name || t.patient.email;
    return S.me.role === 'patient' ? (t.doctor ? t.doctor.name : 'Лікар') : t.patient.name || t.patient.email;
  }

  function threadRow(t) {
    const sup = t.type === 'support';
    const prev = t.lastMessage ? t.lastMessage.text : sup ? 'Напишіть нам — допоможемо із записом і питаннями' : '';
    const sub = sup ? prev : [S.me.role !== 'patient' && t.doctor && S.me.role === 'admin' ? `→ ${t.doctor.name}` : null, prev].filter(Boolean).join(' · ');
    const on = S.cur && S.cur.id === t.id;
    return h('button', { class: 'row' + (on ? ' on' : ''), onclick: () => { location.hash = '#/t/' + t.id; } },
      h('div', { class: 'ava' + (sup ? ' sup' : '') }, sup && S.me.role === 'patient' ? h('i', { class: 'fa-solid fa-headset' }) : initials(threadTitle(t))),
      h('div', { class: 'mid' },
        h('div', { class: 'name', text: threadTitle(t) }),
        h('div', { class: 'prev', text: sub })),
      h('div', { class: 'right' },
        h('span', { text: t.lastMessage ? fmtShort(t.lastMessage.at) : '' }),
        !sup ? h('span', { class: 'chip ' + t.status, text: STATUS[t.status] || t.status }) : null,
        t.unread ? h('span', { class: 'badge', text: String(t.unread) }) : null));
  }

  function renderList() {
    if (!$listPane || !$listPane.$body) return;
    updateNav();
    if (S.section !== 'chats') return; // форми розділів не перемальовуємо щохвилини
    const body = $listPane.$body, kids = [];
    const ths = S.threads;
    if (S.me.role === 'patient') {
      kids.push(h('div', { class: 'cta' },
        h('h2', { text: 'Консультація лікаря' }),
        h('p', { text: 'Опишіть проблему, оплатіть — і 24 години листуйтеся з обраним лікарем прямо тут. Наприкінці — висновок і призначення.' }),
        h('button', { class: 'btn primary', onclick: () => { location.hash = '#/new'; } }, h('i', { class: 'fa-solid fa-user-doctor' }), 'Нова консультація')));
      const sup = ths.find((t) => t.type === 'support');
      kids.push(h('div', { class: 'section', text: 'Чат з клінікою — безкоштовно' }));
      kids.push(sup ? threadRow(sup) : h('button', { class: 'row', onclick: openSupport },
        h('div', { class: 'ava sup' }, h('i', { class: 'fa-solid fa-headset' })),
        h('div', { class: 'mid' }, h('div', { class: 'name', text: 'Адміністратор клініки' }), h('div', { class: 'prev', text: 'Запис, оплата, організаційні питання' }))));
      const cons = ths.filter((t) => t.type === 'consult');
      kids.push(h('div', { class: 'section', text: 'Мої консультації' }));
      if (!cons.length) kids.push(h('div', { class: 'empty-note', text: 'Ще немає консультацій.' }));
      cons.forEach((t) => kids.push(threadRow(t)));
      if (S.promo) kids.push(promoEl(S.promo));
    } else {
      if (S.me.role === 'admin' && !NA) kids.push(h('a',{class:'btn ghost block',href:'/admin',text:'Керування сайтом і сторінками'}));
      const tabs = S.me.role === 'admin'
        ? [['support', 'Чати з пацієнтами'], ['active', 'Активні консультації'], ['all', 'Усі консультації']]
        : [['active', 'Активні'], ['all', 'Усі']];
      if (!S.tab || !tabs.some(([k]) => k === S.tab)) S.tab = tabs[0][0];
      const unreadIn = (k) => ths.filter((t) => match(t, k)).reduce((s, t) => s + t.unread, 0);
      kids.push(h('div', { class: 'tabs', role: 'tablist' }, tabs.map(([k, label]) => {
        const n = unreadIn(k);
        return h('button', { class: 'tab' + (S.tab === k ? ' on' : ''), role: 'tab', 'aria-selected': String(S.tab === k), onclick: () => { S.tab = k; renderList(); } }, label + (n ? ` (${n})` : ''));
      })));
      const list = ths.filter((t) => match(t, S.tab));
      if (!list.length) kids.push(h('div', { class: 'empty-note', text: S.tab === 'support' ? 'Повідомлень від пацієнтів поки немає.' : 'Консультацій поки немає.' }));
      list.forEach((t) => kids.push(threadRow(t)));
    }
    body.replaceChildren(...kids);
  }
  function match(t, k) {
    if (k === 'support') return t.type === 'support';
    if (k === 'active') return t.type === 'consult' && (t.status === 'active' || (t.status === 'expired' && !t.conclusion));
    return t.type === 'consult';
  }

  // Реклама інших застосунків Hertz Electronics (список і банери — promo/promo.json на сайті; будь-яка помилка — без банера)
  function loadPromo() {
    fetch('https://nadiya.pp.ua/promo/promo.json', { cache: 'no-cache' }).then((r) => r.json()).then((j) => {
      const l = (j.items || []).filter((x) => x && x.code !== 'nadiya' && /^https:\/\//.test(x.img || '') && /^https:\/\//.test(x.url || ''));
      if (!l.length) return;
      S.promo = { title: j.title || 'Інші застосунки Hertz Electronics', item: l[Math.floor(Math.random() * l.length)] };
      renderList();
    }).catch(() => {});
  }
  function promoEl(p) {
    if (p.el) return p.el; // один елемент на весь сеанс — без перезавантаження картинки при оновленні списку
    const go = () => {
      if (!/^https:\/\//i.test(p.item.url)) return;
      if (NA && NA.openExternal) NA.openExternal(p.item.url);
      else window.open(p.item.url, '_blank', 'noopener');
    };
    return (p.el = h('div', { class: 'promo' },
      h('div', { class: 'section', style: 'padding:0 0 8px', text: p.title }),
      h('img', { src: p.item.img, alt: p.item.name, role: 'link', tabindex: '0', onclick: go, onkeydown: (e) => { if (e.key === 'Enter') go(); } })));
  }

  async function openSupport() {
    try { const d = await api('GET', '/support'); location.hash = '#/t/' + d.thread.id; }
    catch (e) { toast(e.message); }
  }

  // ---------- кабінет пацієнта: вкладки як на сайті ----------
  const SECTIONS = [['chats', '#/', 'fa-comments', 'Чати'], ['book', '#/book', 'fa-calendar-check', 'Запис'], ['card', '#/card', 'fa-notes-medical', 'Медкарта'], ['docs', '#/docs', 'fa-folder-open', 'Документи']];
  const STAFF_SECTIONS = [['chats', '#/', 'fa-comments', 'Чати'], ['patients', '#/patients', 'fa-users', 'Пацієнти'], ['sched', '#/sched', 'fa-calendar-days', 'Розклад']];
  function navBar() {
    return h('nav', { class: 'navbar', 'aria-label': 'Розділи' }, (isStaff() ? STAFF_SECTIONS : SECTIONS).map(([k, href, icon, label]) =>
      h('a', { href, 'data-sec': k }, h('i', { class: 'fa-solid ' + icon }), h('span', { text: label }), k === 'chats' ? h('b', { class: 'dot hidden' }) : null)));
  }
  function updateNav() {
    const nav = $listPane && $listPane.$nav;
    if (!nav) return;
    for (const a of nav.querySelectorAll('a')) a.classList.toggle('on', a.dataset.sec === (S.section === 'pcard' ? 'patients' : S.section));
    const unread = S.threads.reduce((n, t) => n + (t.unread || 0), 0), dot = nav.querySelector('.dot');
    dot.classList.toggle('hidden', !unread); dot.textContent = unread > 9 ? '9+' : String(unread);
  }

  function renderSection() {
    const body = $listPane.$body;
    body.replaceChildren(h('div', { class: 'center' }, h('div', { class: 'spin' })));
    ({ book: secBook, card: secCard, docs: secDocs, patients: secPatients, pcard: secPatientCard, sched: secSched })[S.section](body);
  }
  const retry = (body, e) => body.replaceChildren(h('div', { class: 'wrap' }, h('div', { class: 'err', text: e.message }), h('button', { class: 'btn ghost', text: 'Спробувати ще', onclick: renderSection })));

  async function loadProfile(body) {
    try { return (await withWake(() => api('GET', '/profile'), h('div'))).profile; }
    catch (e) { retry(body, e); return null; }
  }

  // Запис до лікаря (як на сайті: години Пн–Пт, до 60 днів наперед)
  async function secBook(body) {
    let docs, my;
    try { [docs, my] = await Promise.all([withWake(() => api('GET', '/doctors'), h('div')), withWake(() => api('GET', '/appointments'), h('div'))]); }
    catch (e) { retry(body, e); return; }
    const today = new Date();
    const iso = d => new Intl.DateTimeFormat('sv-SE', { timeZone:'Europe/Kyiv' }).format(d);
    const ua = (d) => d.split('-').reverse().join('.');
    const doc = h('select', {}, docs.doctors.map((d) => h('option', { value: d.login, text: d.name })));
    const date = h('input', { type: 'date', min: iso(today), max: iso(new Date(today.getTime() + 60 * 86400000)), value: iso(today) });
    const slotsBox = h('div', { class: 'slots' });
    const err = h('div', { class: 'err', role: 'alert' });
    let slotsRequest = 0;
    async function loadSlots() {
      const current = ++slotsRequest;
      err.textContent = ''; slotsBox.replaceChildren(h('div', { class: 'spin' }));
      try {
        const r = await api('POST', '/appointments/slots', { body: { doctorLogin: doc.value, date: date.value } });
        if (current !== slotsRequest) return;
        if (!r.weekday) { slotsBox.replaceChildren(h('div', { class: 'muted', text: 'Прийом лише з понеділка по п’ятницю — оберіть інший день.' })); return; }
        slotsBox.replaceChildren(...r.slots.map((s) => h('button', { class: 'slot', disabled: s.taken, title: s.taken ? 'Зайнято' : 'Вільно', onclick: () => bookIt(s.time) }, s.time)));
      } catch (e) { if (current !== slotsRequest) return; slotsBox.replaceChildren(); err.textContent = e.message; }
    }
    async function bookIt(time) {
      if (!(await ask(`Записатися до ${doc.options[doc.selectedIndex].text} на ${ua(date.value)} о ${time}?`, 'Записатися'))) return;
      try { await api('POST', '/appointments/book', { body: { doctorLogin: doc.value, date: date.value, time } }); toast('Ви записані на прийом.'); renderSection(); }
      catch (e) { await loadSlots(); err.textContent = e.message; }
    }
    doc.addEventListener('change', loadSlots); date.addEventListener('change', loadSlots);
    const mine = my.appointments.filter((a) => a.status !== 'cancelled').sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
    const list = mine.length ? mine.map((a) => h('div', { class: 'item' },
      h('div', { class: 'grow' }, h('div', { class: 'name', text: `${ua(a.date)} о ${a.time}` }), h('div', { class: 'muted', text: a.doctorName || '' })),
      a.date >= iso(today) ? h('button', { class: 'btn danger', style: 'padding:7px 12px', onclick: async () => {
        if (!(await ask('Скасувати цей запис?', 'Скасувати запис'))) return;
        try { await api('POST', '/appointments/cancel', { body: { id: a.id } }); toast('Запис скасовано.'); renderSection(); } catch (e) { toast(e.message); }
      } }, 'Скасувати') : h('span', { class: 'chip closed', text: 'Минув' }))) : [h('div', { class: 'muted', text: 'Записів поки немає.' })];
    body.replaceChildren(h('div', { class: 'wrap' },
      h('h2', { class: 'h', text: 'Запис на прийом' }),
      h('p', { class: 'muted', text: 'Оберіть фахівця, день і вільну годину. Час київський, понеділок – п’ятниця.' }),
      h('label', { class: 'f' }, 'Лікар', doc), h('label', { class: 'f' }, 'День', date),
      slotsBox, err, h('h2', { class: 'h', text: 'Мої записи' }), ...list));
    if (docs.doctors.length) loadSlots(); else slotsBox.replaceChildren(h('div', { class: 'muted', text: 'Немає доступних лікарів.' }));
  }

  // Медкарта: мої дані, консультації на сайті, відгук
  async function secCard(body) {
    const p = await loadProfile(body);
    if (!p) return;
    const f = {
      fullName: h('input', { type: 'text', value: p.fullName, maxlength: '200' }),
      phone: h('input', { type: 'tel', value: p.phone, maxlength: '40' }),
      birthDate: h('input', { type: 'date', value: p.birthDate }),
      medicalHistory: h('textarea', { rows: '6', maxlength: '5000', value: p.medicalHistory, placeholder: 'Діагнози, операції, алергії, які ліки приймаєте…' }),
    };
    const err = h('div', { class: 'err', role: 'alert' });
    const historyConsent = checkbox();
    const save = h('button', { class: 'btn primary', type: 'submit', text: 'Зберегти' });
    const form = h('form', { class: 'card', onsubmit: async (e) => {
      e.preventDefault(); err.textContent = '';
      if (f.medicalHistory.value.trim() && !historyConsent.checked) { err.textContent = 'Підтвердьте згоду на обробку скарг або залиште поле порожнім.'; return; }
      save.disabled = true;
      try { await api('POST', '/profile', { body: { fullName: f.fullName.value.trim(), phone: f.phone.value.trim(), birthDate: f.birthDate.value, medicalHistory: f.medicalHistory.value, healthConsent:historyConsent.checked, version } }); historyConsent.checked = false; toast('Збережено.'); }
      catch (ex) { err.textContent = ex.message; } finally { save.disabled = false; }
    } }, h('label', { class: 'f' }, "Прізвище, ім'я, по батькові", f.fullName), h('label', { class: 'f' }, 'Телефон', f.phone),
      h('label', { class: 'f' }, 'Дата народження', f.birthDate), h('label', { class: 'f' }, 'Історія хвороби, скарги', f.medicalHistory),
      notice('Даю ФОП Герц А. К. згоду на зберігання й обробку моїх даних про здоров’я для підготовки фахівців центру до консультації. Поле скарг необов’язкове.',historyConsent), err, save);
    const ST = { pending_payment: ['Очікує оплати', 'pending_payment'], paid: ['Оплачено', 'active'], completed: ['Завершено', 'closed'] };
    const hist = p.consultations.slice().reverse().map((c) => h('div', { class: 'card hist' },
      h('div', { class: 'row-h' }, h('b', { text: c.createdAt ? fmtDay(Date.parse(c.createdAt)) : 'Консультація' }), h('span', { class: 'chip ' + (ST[c.status] || [, 'closed'])[1], text: (ST[c.status] || [c.status])[0] })),
      c.doctorName ? h('div', { class: 'muted', text: 'Лікар: ' + c.doctorName }) : null,
      c.notes ? h('div', {}, h('div', { class: 'lbl', text: 'Висновок' }), h('div', { class: 'pre', text: c.notes })) : null,
      c.prescription ? h('div', {}, h('div', { class: 'lbl', text: 'Призначення' }), h('div', { class: 'pre', text: c.prescription })) : null));
    const rv = h('textarea', { rows: '3', maxlength: '1000', placeholder: 'Як вам допомогли в «Надії»?' });
    const publish = checkbox();
    const rvBtn = h('button', { class: 'btn ghost', type: 'submit', text: 'Надіслати відгук' });
    const review = h('form', { class: 'card', onsubmit: async (e) => {
      e.preventDefault();
      if (!publish.checked) { toast('Підтвердьте згоду на публікацію.'); return; }
      rvBtn.disabled = true;
      try { await api('POST', '/review', { body: { text: rv.value.trim(), publish:true, version } }); rv.value = ''; publish.checked = false; toast('Дякуємо! Відгук з’явиться на сайті після перевірки.'); }
      catch (ex) { toast(ex.message); } finally { rvBtn.disabled = false; }
    } }, h('label', { class: 'f' }, 'Відгук про клініку', rv), notice('Дозволяю опублікувати на сайті ім’я з профілю та цей відгук після модерації. Не вказую в тексті діагнозів чи контактів.',publish), rvBtn);
    body.replaceChildren(h('div', { class: 'wrap' }, h('h2', { class: 'h', text: 'Мої дані' }), form,
      p.consultations.length ? h('h2', { class: 'h', text: 'Консультації на сайті' }) : null, ...hist,
      h('h2', { class: 'h', text: 'Відгук' }), review));
  }

  // Документи: файли на Гугл Диску самого пацієнта (папка «Медичні документи»), лікар отримує лише перегляд — як на сайті
  const GOOGLE_WEB_CLIENT = '724333690730-kjj7rl1tn72vq452flbdhb1ngq3q7dqd.apps.googleusercontent.com';
  const DOCTOR_SHARE_EMAIL = 'andreygerc11@gmail.com';
  const MEDICAL_FOLDER = 'Медичні документи';
  let driveToken = null, driveTokenAt = 0;

  function loadGsi() {
    if (window.google && google.accounts) return Promise.resolve();
    return new Promise((res, rej) => {
      const sc = h('script', { src: 'https://accounts.google.com/gsi/client', async: true });
      sc.onload = () => res(); sc.onerror = () => rej(new Error('Не вдалося завантажити вхід Гугла.'));
      document.head.append(sc);
    });
  }

  // Доступ до Диска: у застосунку — рідне вікно Гугла (у вбудованому браузері Гугл його забороняє), на ПК — вікно Гугла на сторінці
  function getDriveToken() {
    if (driveToken && Date.now() - driveTokenAt < 50 * 60000) return Promise.resolve(driveToken);
    const done = (t) => { driveToken = t; driveTokenAt = Date.now(); return t; };
    if (NA && NA.driveToken) {
      return new Promise((res, rej) => {
        window.__nadiyaDrive = (t, er) => { window.__nadiyaDrive = null; t ? res(done(t)) : rej(new Error(er || 'Доступ до Диска не надано.')); };
        NA.driveToken();
      });
    }
    return loadGsi().then(() => new Promise((res, rej) => {
      google.accounts.oauth2.initTokenClient({
        client_id: GOOGLE_WEB_CLIENT, scope: 'https://www.googleapis.com/auth/drive.file',
        callback: (r) => (r.error ? rej(new Error('Доступ до Гугл Диска не надано.')) : res(done(r.access_token))),
        error_callback: () => rej(new Error('Вікно Гугла закрито.')),
      }).requestAccessToken();
    }));
  }

  async function driveJson(url, opt) {
    const r = await fetch(url, opt);
    if (r.status === 401) { driveToken = null; throw new Error('Доступ до Диска минув — спробуйте ще раз.'); }
    return r.json();
  }

  async function driveFolder(token) {
    const q = encodeURIComponent(`name='${MEDICAL_FOLDER}' and mimeType='application/vnd.google-apps.folder' and trashed=false`);
    const s = await driveJson(`https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id)`, { headers: { Authorization: 'Bearer ' + token } });
    if (s.files && s.files.length) return s.files[0].id;
    const c = await driveJson('https://www.googleapis.com/drive/v3/files', { method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: JSON.stringify({ name: MEDICAL_FOLDER, mimeType: 'application/vnd.google-apps.folder' }) });
    if (!c.id) throw new Error('Не вдалося створити папку на Диску.');
    return c.id;
  }

  async function uploadToDrive(file, token, folder, share) {
    const form = new FormData();
    form.append('metadata', new Blob([JSON.stringify({ name: file.name, parents: [folder] })], { type: 'application/json' }));
    form.append('file', file);
    const r = await driveJson('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,webViewLink,mimeType', { method: 'POST', headers: { Authorization: 'Bearer ' + token }, body: form });
    if (!r.id) throw new Error('Не вдалося завантажити «' + file.name + '» на Диск.');
    if (!/^[\w-]{10,180}$/.test(r.id)) throw new Error('Не вдалося перевірити файл на Диску.');
    await api('POST', '/documents', { body: { name: file.name, driveFileId:r.id, mimeType:r.mimeType || file.type, healthConsent:true, shareWith:share ? DOCTOR_SHARE_EMAIL : null, version } });
    if (share) {
      const result = await fetch(`https://www.googleapis.com/drive/v3/files/${r.id}/permissions?sendNotificationEmail=false`, {
        method:'POST', headers:{Authorization:'Bearer ' + token,'Content-Type':'application/json'},
        body:JSON.stringify({role:'reader', type:'user', emailAddress:DOCTOR_SHARE_EMAIL})
      });
      if (!result.ok) throw new Error('Файл додано до картки. Надання доступу не підтверджено. Перевірте дозволи на Диску.');
    }
  }

  const openLink = (url) => { if (!/^https:\/\/(?:drive|docs)\.google\.com\//i.test(url)) { toast('Перевірте посилання на Диск'); return; } if (NA && NA.openExternal) NA.openExternal(url); else window.open(url, '_blank', 'noopener'); };

  async function secDocs(body) {
    const p = await loadProfile(body);
    if (!p) return;
    const status = h('div', { class: 'muted', role: 'status', style: 'margin:10px 0' });
    const fileConsent = checkbox(), allowRead = checkbox();
    const input = h('input', { type: 'file', accept: 'image/jpeg,image/png,image/webp,application/pdf', multiple: true, class: 'hidden' });
    const add = h('button', { class: 'btn primary', onclick: () => {
      if (!fileConsent.checked) { status.textContent = 'Підтвердьте згоду на обробку документа.'; fileConsent.focus(); return; }
      input.click();
    } }, h('i', { class: 'fa-brands fa-google-drive' }), 'Додати документ');
    input.addEventListener('change', async () => {
      const files = [...input.files]; input.value = '';
      if (!files.length || !fileConsent.checked) return;
      if (files.some(f => !/^image\/(png|jpeg|webp)$|^application\/pdf$/.test(f.type) || f.size > 20*1024*1024)) {
        status.textContent = 'Виберіть фото JPG, PNG, WebP або PDF до 20 МБ кожен.'; return;
      }
      const share = allowRead.checked;
      if (share && !(await ask(`Надати ${DOCTOR_SHARE_EMAIL} право перегляду вибраних файлів (${files.length})? Відкликати його можна на Google Диску.`, 'Надати доступ'))) return;
      add.disabled = true;
      fileConsent.checked = allowRead.checked = false;
      try {
        status.textContent = 'Підключаю Гугл Диск…';
        const token = await getDriveToken();
        const folder = await driveFolder(token);
        for (let i = 0; i < files.length; i++) {
          status.textContent = `Завантажую ${i + 1} з ${files.length}: ${files[i].name}…`;
          await uploadToDrive(files[i], token, folder, share);
        }
        toast('Документи на вашому Гугл Диску й у медкартці.');
        renderSection();
      } catch (e) { status.textContent = ''; toast(e.message); }
      finally { add.disabled = false; }
    });
    const docs = p.documents.slice().reverse();
    body.replaceChildren(h('div', { class: 'wrap' },
      h('h2', { class: 'h', text: 'Медичні документи' }),
      h('p', { class: 'muted', text: 'Аналізи, виписки, знімки. Файли зберігаються на вашому Гугл Диску (папка «Медичні документи»), у картці зберігаються назви й посилання. Перевірте також дозволи самої папки на Диску.' }),
      notice('Погоджуюся додати документи до свого Google Диска та передати центру їхні назви й посилання для консультації.', fileConsent),
      notice('Окремо дозволяю перегляд вибраних документів для ' + DOCTOR_SHARE_EMAIL + '. Без цієї згоди сайт не надасть новий доступ. Відкликати його можна на Диску.', allowRead),
      input, add, status,
      ...(docs.length ? docs.map((d) => h('div', { class: 'item doc-row' },
        h('button', { class: 'doc-open', onclick: () => (d.webViewLink ? openLink(d.webViewLink) : toast('Файл на вашому Гугл Диску, папка «Медичні документи».')) },
          h('i', { class: 'fa-solid ' + (/pdf/.test(d.mimeType || '') ? 'fa-file-pdf' : /image/.test(d.mimeType || '') ? 'fa-file-image' : 'fa-file') }),
          h('div', { class: 'grow' }, h('div', { class: 'name', text: d.name }), h('div', { class: 'muted', text: d.uploadedAt ? fmtDay(Date.parse(d.uploadedAt)) : '' }))),
        h('button', { class: 'icon-btn del', 'aria-label': 'Видалити документ', title: 'Видалити', onclick: () => deleteDoc(d) }, h('i', { class: 'fa-solid fa-trash-can' }))))
        : [h('div', { class: 'empty-note', text: 'Документів поки немає.' })])));
  }

  // Прибрати з медкартки; файл, завантажений із застосунку, видаляється й з Диска (інші — лише вручну на Диску)
  async function deleteDoc(d) {
    if (!(await ask(`Видалити «${d.name}»?`, 'Видалити'))) return;
    try { await api('POST', '/documents/delete', { body: { id: d.id } }); }
    catch (e) { toast(e.message); return; }
    let fromDrive = false;
    try {
      const token = NA && NA.driveToken ? await getDriveToken() : driveToken;
      if (token && d.driveFileId) fromDrive = (await fetch('https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(d.driveFileId), { method: 'DELETE', headers: { Authorization: 'Bearer ' + token } })).ok;
    } catch {}
    toast(fromDrive ? 'Документ видалено з медкартки й Гугл Диска.' : 'Документ прибрано з медкартки. Сам файл лишився на вашому Гугл Диску.');
    renderSection();
  }

  // ---------- кабінет лікаря: як на сайті (пацієнти, медкартки, висновки, розклад) ----------
  const uaDate = (d) => (d || '').split('-').reverse().join('.');

  async function secPatients(body) {
    let list;
    try { list = (await withWake(() => api('GET', '/doctor/patients'), h('div'))).patients; } catch (e) { retry(body, e); return; }
    list.sort((a, b) => (a.fullName || a.email).localeCompare(b.fullName || b.email, 'uk'));
    const q = h('input', { type: 'search', placeholder: 'Пошук: ім’я, телефон, пошта', 'aria-label': 'Пошук пацієнта', value: S.pq || '' });
    const box = h('div');
    const draw = () => {
      const t = q.value.trim().toLowerCase(); S.pq = q.value;
      const f = list.filter((x) => !t || [x.fullName, x.phone, x.email].some((v) => String(v || '').toLowerCase().includes(t)));
      box.replaceChildren(...(f.length ? f.map((x) => h('button', { class: 'row', onclick: () => { location.hash = '#/p/' + encodeURIComponent(x.email); } },
        h('div', { class: 'ava', text: initials(x.fullName || x.email) }),
        h('div', { class: 'mid' }, h('div', { class: 'name', text: x.fullName || x.email }), h('div', { class: 'prev', text: [x.phone, x.email].filter(Boolean).join(' · ') })),
        h('div', { class: 'right' }, x.consultationsCount ? h('span', { class: 'chip active', text: 'Консультацій: ' + x.consultationsCount }) : null)))
        : [h('div', { class: 'empty-note', text: list.length ? 'Нікого не знайдено.' : 'Пацієнтів поки немає.' })]));
    };
    q.addEventListener('input', draw);
    draw();
    body.replaceChildren(h('div', { class: 'wrap', style: 'padding-bottom:0' }, h('h2', { class: 'h', text: `Пацієнти (${list.length})` }), h('label', { class: 'f' }, q)), box);
  }

  async function secPatientCard(body) {
    const email = S.pcard;
    let p;
    try { p = (await withWake(() => api('POST', '/doctor/patient', { body: { email } }), h('div'))).patient; } catch (e) { retry(body, e); return; }
    const field = (label, v) => v ? h('div', { class: 'kv' }, h('span', { class: 'muted', text: label }), h('b', { text: v })) : null;
    const noteForm = (c) => {
      const notes = h('textarea', { rows: '4', maxlength: '5000', value: (c && c.notes) || '' });
      const presc = h('textarea', { rows: '4', maxlength: '5000', value: (c && c.prescription) || '' });
      const btn = h('button', { class: 'btn primary', type: 'submit', text: 'Зберегти' });
      return h('form', { onsubmit: async (e) => {
        e.preventDefault(); btn.disabled = true;
        try {
          await api('POST', '/doctor/patient/note', { body: { email, consultationId: c ? c.id : undefined, notes: notes.value.trim(), prescription: presc.value.trim() } });
          toast('Збережено. Пацієнт бачить висновок у медкартці.'); renderSection();
        } catch (ex) { toast(ex.message); btn.disabled = false; }
      } }, h('label', { class: 'f' }, 'Висновок', notes), h('label', { class: 'f' }, 'Призначення', presc), btn);
    };
    const ST = { pending_payment: ['Очікує оплати', 'pending_payment'], paid: ['Оплачено', 'active'], completed: ['Завершено', 'closed'] };
    const cons = p.consultations.slice().reverse().map((c) => h('div', { class: 'card hist' },
      h('div', { class: 'row-h' }, h('b', { text: c.createdAt ? fmtDay(Date.parse(c.createdAt)) : 'Консультація' }),
        h('span', { class: 'chip ' + (ST[c.status] || [, 'closed'])[1], text: (ST[c.status] || [c.status || ''])[0] })),
      c.doctorName ? h('div', { class: 'muted', style: 'margin-bottom:8px', text: 'Лікар: ' + c.doctorName }) : null,
      noteForm(c)));
    const docs = p.documents.slice().reverse().map((d) => h('button', { class: 'item doc-open', onclick: () => (d.webViewLink ? openLink(d.webViewLink) : toast('Посилання на файл немає.')) },
      h('i', { class: 'fa-solid ' + (/pdf/.test(d.mimeType || '') ? 'fa-file-pdf' : /image/.test(d.mimeType || '') ? 'fa-file-image' : 'fa-file') }),
      h('div', { class: 'grow' }, h('div', { class: 'name', text: d.name }), h('div', { class: 'muted', text: d.uploadedAt ? fmtDay(Date.parse(d.uploadedAt)) : '' }))));
    body.replaceChildren(h('div', { class: 'wrap' },
      h('button', { class: 'btn ghost', style: 'padding:8px 14px;margin-bottom:6px', onclick: () => { location.hash = '#/patients'; } }, h('i', { class: 'fa-solid fa-arrow-left' }), 'Усі пацієнти'),
      h('h2', { class: 'h', text: p.fullName || p.email }),
      h('div', { class: 'card' }, field('Пошта', p.email), field('Телефон', p.phone), field('Дата народження', uaDate(p.birthDate)),
        h('div', { class: 'lbl', text: 'Історія хвороби, скарги' }), h('div', { class: 'pre', text: p.medicalHistory || '—' })),
      h('h2', { class: 'h', text: `Документи (${docs.length})` }), ...(docs.length ? docs : [h('div', { class: 'muted', text: 'Документів немає.' })]),
      h('h2', { class: 'h', text: 'Консультації й висновки' }), ...cons,
      h('div', { class: 'card' }, h('b', { text: 'Новий висновок (після очного прийому)' }), noteForm(null))));
  }

  async function secSched(body) {
    let list;
    try { list = (await withWake(() => api('GET', '/doctor/appointments'), h('div'))).appointments; } catch (e) { retry(body, e); return; }
    const today = new Date().toISOString().slice(0, 10);
    const upcoming = list.filter((a) => a.date >= today);
    const groups = {};
    for (const a of upcoming) (groups[a.date] = groups[a.date] || []).push(a);
    const rows = Object.keys(groups).sort().map((d) => [h('div', { class: 'section', style: 'padding-left:0', text: uaDate(d) }),
      ...groups[d].sort((a, b) => a.time.localeCompare(b.time)).map((a) => {
        const date = h('input', { type: 'date', value: a.date, min: today }), time = h('input', { type: 'time', value: a.time, step: '3600' });
        const move = h('div', { class: 'move hidden' }, date, time, h('button', { class: 'btn primary', style: 'padding:8px 14px', onclick: async () => {
          try { const r = await api('POST', '/doctor/appointment/update', { body: { id: a.id, date: date.value, time: time.value } }); toast(r.notified ? 'Перенесено, пацієнта сповіщено.' : 'Перенесено.'); renderSection(); }
          catch (e) { toast(e.message); }
        } }, 'Зберегти'));
        return h('div', { class: 'item', style: 'flex-wrap:wrap' },
          h('div', { class: 'grow' }, h('div', { class: 'name', text: `${a.time} · ${a.patientName || a.patientEmail || ''}` }),
            h('div', { class: 'muted', text: [S.me.role === 'admin' ? a.doctorName : null, a.patientEmail].filter(Boolean).join(' · ') })),
          h('button', { class: 'icon-btn', 'aria-label': 'Перенести', title: 'Перенести', onclick: () => move.classList.toggle('hidden') }, h('i', { class: 'fa-solid fa-clock-rotate-left' })),
          h('button', { class: 'icon-btn del', 'aria-label': 'Скасувати запис', title: 'Скасувати', onclick: async () => {
            if (!(await ask(`Скасувати запис ${uaDate(a.date)} о ${a.time}?`, 'Скасувати запис'))) return;
            try { await api('POST', '/doctor/appointment/cancel', { body: { id: a.id } }); toast('Запис скасовано.'); renderSection(); } catch (e) { toast(e.message); }
          } }, h('i', { class: 'fa-solid fa-xmark' })), move);
      })]).flat();
    body.replaceChildren(h('div', { class: 'wrap' }, h('h2', { class: 'h', text: 'Розклад прийомів' }),
      ...(rows.length ? rows : [h('div', { class: 'empty-note', text: 'Найближчих записів немає.' })])));
  }

  // ---------- вхід через Гугл ----------
  async function googleLogin(idToken, $err) {
    try { saveAuth(await withWake(() => api('POST', '/google', { body: { idToken, terms:true, version } }), $err)); destination(); }
    catch (e) { $err.textContent = e.message; }
  }
  function googleButton($err, agree) {
    const signIn = token => {
      if (!agree.checked) { $err.textContent = 'Спочатку підтвердьте згоду для входу через Google.'; agree.focus(); return; }
      googleLogin(token,$err);
    };
    const box = h('div', { class: 'gbox' });
    if (NA && NA.googleSignIn) {
      if (NA.googleAvailable && !NA.googleAvailable()) return null;
      box.append(h('button', { type: 'button', class: 'btn ghost block', onclick: () => {
        $err.textContent = '';
        window.__nadiyaGoogle = (t, er) => { window.__nadiyaGoogle = null; if (t) signIn(t); else if (er) $err.textContent = er; };
        NA.googleSignIn();
      } }, h('i', { class: 'fa-brands fa-google' }), 'Увійти через Google'));
      return box;
    }
    loadGsi().then(() => {
      google.accounts.id.initialize({ client_id: GOOGLE_WEB_CLIENT, callback: (r) => signIn(r.credential) });
      google.accounts.id.renderButton(box, { theme: 'filled_black', size: 'large', shape: 'pill', text: 'continue_with', locale: 'uk', width: 300 });
    }).catch(() => box.remove());
    return box;
  }

  // ---------- нова консультація ----------
  async function viewNew() {
    stopTimers(); $listPane = null;
    const back = h('button', { class: 'icon-btn', 'aria-label': 'Назад', onclick: () => { location.hash = '#/'; } }, h('i', { class: 'fa-solid fa-arrow-left' }));
    const body = h('div', { class: 'wrap' }, h('div', { class: 'center' }, h('div', { class: 'spin', 'aria-label': 'Завантаження' })));
    $app.replaceChildren(h('div', { class: 'top' }, back, h('div', { class: 'grow' }, h('div', { class: 'title', text: 'Нова консультація' }))),
      h('div', { style: 'flex:1;overflow-y:auto;' }, body));
    const msg = h('div', { class: 'muted' });
    let d;
    try { body.replaceChildren(msg); d = await withWake(() => api('GET', '/doctors'), msg); }
    catch (e) {
      body.replaceChildren(h('div', { class: 'err', text: e.message }), h('button', { class: 'btn ghost', text: 'Спробувати ще', onclick: viewNew }));
      return;
    }
    let pick = d.doctors.length === 1 ? d.doctors[0].login : null;
    const opts = d.doctors.map((doc) => {
      const r = h('input', { type: 'radio', name: 'doc', value: doc.login });
      if (pick === doc.login) r.checked = true;
      const lab = h('label', { class: 'doc-opt' + (pick === doc.login ? ' on' : '') }, r, h('div', { class: 'ava', text: initials(doc.name) }), h('div', {}, h('div', { class: 'name', text: doc.name }), h('div', { class: 'muted', text: 'Лікар клініки «Надія»' })));
      r.addEventListener('change', () => { pick = doc.login; opts.forEach((o) => o.classList.toggle('on', o === lab)); });
      return lab;
    });
    const consultConsent = checkbox();
    const complaint = h('textarea', { rows: '6', maxlength: '4000', placeholder: 'Що турбує, як давно, які обстеження вже були, які ліки приймаєте…' });
    const err = h('div', { class: 'err', role: 'alert' });
    const btn = h('button', { class: 'btn primary block', type: 'submit' }, h('i', { class: 'fa-solid fa-credit-card' }), `Перейти до оплати ${d.price} грн`);
    const form = h('form', { onsubmit: async (e) => {
      e.preventDefault(); err.textContent = '';
      if (!consultConsent.checked) { err.textContent = 'Підтвердьте згоду на обробку скарг для консультації.'; return; }
      if (!pick) { err.textContent = 'Оберіть лікаря.'; return; }
      if (complaint.value.trim().length < 3) { err.textContent = 'Опишіть коротко, що вас турбує.'; return; }
      btn.disabled = true;
      try {
        const r = await withWake(() => api('POST', '/consultations', { body: { doctorLogin: pick, complaint: complaint.value.trim(), healthConsent:true, version } }), err);
        location.href = r.payUrl; // сторінка оплати Монобанку → повернення на #/t/<id>
      } catch (ex) { err.textContent = ex.message; btn.disabled = false; }
    } },
      h('div', { class: 'section', style: 'padding-left:0', text: '1. Оберіть лікаря' }),
      d.doctors.length ? h('div', { class: 'doc-pick', role: 'radiogroup' }, opts) : h('div', { class: 'empty-note', text: 'Зараз немає доступних лікарів.' }),
      h('div', { class: 'section', style: 'padding-left:0', text: '2. Опишіть проблему' }),
      h('label', { class: 'f' }, 'Цей опис стане першим повідомленням — лікар побачить його після оплати', complaint),
      notice('Даю ФОП Герц А. К. згоду на збереження скарг із моменту створення замовлення та їх обробку для консультації обраним фахівцем.',consultConsent),
      offer(),
      h('div', { class: 'price' }, h('div', {}, h('div', { text: 'Консультація' }), h('div', { class: 'muted', text: `${d.hours} години листування з лікарем, висновок і призначення` })), h('b', { text: `${d.price} грн` })),
      err, btn,
      h('p', { class: 'muted', style: 'text-align:center', text: 'Оплата через Монобанк. Після оплати лікар отримає сповіщення.' }));
    body.replaceChildren(form);
  }

  // ---------- розмова ----------
  async function openThread(id) {
    id = Number(id);
    if (S.cur && S.cur.id === id) return;
    if (S.cur) { clearTimeout(S.cur.timer); clearInterval(S.cur.clock); }
    const cur = S.cur = { id, thread: null, msgs: new Map(), byClient: new Map(), lastId: 0, lastDay: '', delay: 3000, sig: '' };
    const back = h('button', { class: 'icon-btn back', 'aria-label': 'Назад до списку', onclick: () => { location.hash = '#/'; } }, h('i', { class: 'fa-solid fa-arrow-left' }));
    cur.$title = h('div', { class: 'title', text: 'Розмова' });
    cur.$sub = h('div', { class: 'sub' });
    cur.$status = h('div', { class: 'status hidden' });
    cur.$concl = h('div', { class: 'hidden' });
    cur.$msgs = h('div', { class: 'msgs', role: 'log', 'aria-label': 'Повідомлення' }, h('div', { class: 'center' }, h('div', { class: 'spin' })));
    cur.$bottom = h('div');
    $chatPane.replaceChildren(h('div', { class: 'top' }, back, h('div', { class: 'grow' }, cur.$title, cur.$sub)), cur.$status, cur.$concl, cur.$msgs, cur.$bottom);
    renderList();
    cur.clock = setInterval(() => { if (cur.thread) renderStatus(cur); }, 30000);
    await poll(cur, true);
  }

  async function poll(cur, first) {
    if (S.cur !== cur) return;
    clearTimeout(cur.timer);
    if (document.hidden && !first) { cur.timer = setTimeout(() => poll(cur), 3000); return; }
    // з першого власного непрочитаного — щоб оновити галочки «прочитано»
    let after = cur.lastId;
    for (const m of cur.msgs.values()) if (m.mine && !m.readAt && m.id && m.id <= after) after = Math.min(after, m.id - 1);
    try {
      const d = await api('GET', `/threads/${cur.id}/messages?after=${after}`);
      if (S.cur !== cur) return;
      if (first) cur.$msgs.replaceChildren();
      applyThread(cur, d.thread);
      const atBottom = cur.$msgs.scrollHeight - cur.$msgs.scrollTop - cur.$msgs.clientHeight < 80;
      let added = false;
      for (const m of d.messages) added = upsertMsg(cur, m) || added;
      if (first || (added && atBottom)) cur.$msgs.scrollTop = cur.$msgs.scrollHeight;
      if (first && !d.messages.length) cur.$msgs.append(h('div', { class: 'empty-note', text: cur.thread.type === 'support' ? 'Напишіть адміністратору — відповімо якнайшвидше.' : 'Повідомлень ще немає.' }));
      if (added) { const t = S.threads.find((x) => x.id === cur.id); if (t) { t.unread = 0; renderList(); } }
      cur.delay = 3000; cur.$sub.textContent = subLine(cur.thread);
    } catch (e) {
      if (S.cur !== cur) return;
      if (e.status === 404) { toast('Розмову не знайдено.'); location.hash = '#/'; return; }
      if (e.status === 401) return;
      cur.delay = Math.min(cur.delay * 2, 30000);
      cur.$sub.textContent = e.code === 'network' ? 'Немає зв\'язку…' : 'Сервер недоступний, повторюю…';
      if (first) cur.$msgs.replaceChildren(h('div', { class: 'empty-note', text: e.message }));
    }
    cur.timer = setTimeout(() => poll(cur), cur.delay);
  }

  function subLine(t) {
    if (t.type === 'support') return S.me.role === 'patient' ? 'Безкоштовно · запис, оплата, питання' : t.patient.email;
    if (S.me.role === 'patient') return 'Консультація лікаря';
    return t.patient.email + (S.me.role === 'admin' && t.doctor ? ` · ${t.doctor.name}` : '');
  }

  function applyThread(cur, t) {
    const sig = [t.status, t.canWrite, t.conclusion, t.prescription, t.expiresAt].join('|');
    cur.thread = t;
    cur.$title.textContent = threadTitle(t);
    if (sig === cur.sig) return;
    cur.sig = sig;
    renderStatus(cur); renderConclusion(cur); renderBottom(cur);
  }

  function renderStatus(cur) {
    const t = cur.thread, el = cur.$status;
    if (t.type === 'support') { el.className = 'status hidden'; return; }
    const staffCan = isStaff() && ['active', 'expired'].includes(t.status);
    const fin = staffCan ? h('button', { class: 'btn ghost', style: 'padding:7px 14px', onclick: () => completeDialog(cur) }, h('i', { class: 'fa-solid fa-file-medical' }), 'Завершити') : null;
    let cls = 'status', text;
    if (t.status === 'pending_payment') { cls += ' warn'; text = S.me.role === 'patient' ? `Очікує оплати ${t.price} грн. Якщо ви вже оплатили — зачекайте кілька секунд.` : 'Пацієнт ще не оплатив.'; }
    else if (t.status === 'active') { cls += ' ok'; text = `Консультація активна до ${fmtTime(t.expiresAt)} · залишилось ${left(t.expiresAt - Date.now())}`; }
    else if (t.status === 'expired') text = isStaff() ? 'Час консультації минув. Додайте висновок і призначення.' : 'Час консультації минув. Лікар ще може додати висновок.';
    else if (t.status === 'closed') text = `Консультацію завершено ${t.closedAt ? fmtDay(t.closedAt) : ''}.`;
    else text = STATUS[t.status] || t.status;
    const pay = t.status === 'pending_payment' && S.me.role === 'patient'
      ? h('button', { class: 'btn primary', style: 'padding:7px 14px', onclick: async (e) => {
          e.target.disabled = true;
          try { const r = await api('POST', `/consultations/${t.id}/pay`); location.href = r.payUrl; }
          catch (ex) { toast(ex.message); e.target.disabled = false; }
        } }, 'Оплатити') : null;
    el.className = cls;
    el.replaceChildren(...[h('i', { class: t.status === 'active' ? 'fa-regular fa-clock' : 'fa-solid fa-circle-info' }), h('span', { class: 'grow', text }), pay, fin].filter(Boolean));
  }

  function renderConclusion(cur) {
    const t = cur.thread;
    if (t.type !== 'consult' || (!t.conclusion && !t.prescription)) { cur.$concl.className = 'hidden'; return; }
    cur.$concl.className = 'conclusion';
    cur.$concl.replaceChildren(...[
      t.conclusion ? h('h3', { text: 'Висновок лікаря' }) : null, t.conclusion ? h('div', { text: t.conclusion }) : null,
      t.prescription ? h('h3', { text: 'Призначення' }) : null, t.prescription ? h('div', { text: t.prescription }) : null].filter(Boolean));
  }

  function renderBottom(cur) {
    const t = cur.thread;
    if (!t.canWrite) {
      const note = h('div', { class: 'closed-note' }, t.status === 'pending_payment' ? 'Писати лікарю можна після оплати.' : 'Розмова лише для читання.');
      if (S.me.role === 'patient' && t.type === 'consult' && ['closed', 'expired'].includes(t.status)) {
        note.append(h('br'), h('button', { class: 'btn primary', onclick: () => { location.hash = '#/new'; } }, 'Нова консультація'));
      }
      cur.$bottom.replaceChildren(note);
      return;
    }
    if (cur.$composer && cur.$bottom.contains(cur.$composer)) return;
    const ta = h('textarea', { rows: '1', maxlength: '4000', placeholder: 'Повідомлення…', 'aria-label': 'Текст повідомлення' });
    const grow = () => { ta.style.height = 'auto'; ta.style.height = Math.min(ta.scrollHeight, 140) + 'px'; };
    ta.addEventListener('input', grow);
    const fine = window.matchMedia && matchMedia('(pointer:fine)').matches;
    const send = () => { const v = ta.value.trim(); if (!v) return; ta.value = ''; grow(); sendText(cur, v); ta.focus(); };
    ta.addEventListener('keydown', (e) => { if (fine && e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } });
    const file = h('input', { type: 'file', accept: 'image/*,application/pdf', multiple: true, class: 'hidden' });
    file.addEventListener('change', () => { for (const f of file.files) sendFile(cur, f); file.value = ''; });
    cur.$composer = h('div', { class: 'composer' }, file,
      h('button', { class: 'icon-btn', 'aria-label': 'Додати фото або PDF', title: 'Фото або PDF', onclick: () => file.click() }, h('i', { class: 'fa-solid fa-paperclip' })),
      ta,
      h('button', { class: 'icon-btn send', 'aria-label': 'Надіслати', onclick: send }, h('i', { class: 'fa-solid fa-paper-plane' })));
    cur.$bottom.replaceChildren(cur.$composer);
  }

  // ---------- повідомлення ----------
  function isMine(m) {
    if (m.senderRole === 'system') return false;
    return S.me.role === 'patient' ? m.senderRole === 'patient' : m.senderRole !== 'patient';
  }

  function upsertMsg(cur, m) {
    const mine = isMine(m);
    const prev = cur.msgs.get(m.id) || (m.clientId && cur.byClient.get(m.clientId));
    const rec = { ...m, mine };
    if (prev) {
      if (prev.readAt === m.readAt && prev.id === m.id && !prev.local) return false;
      rec.el = prev.el;
      cur.msgs.delete(prev.id || ('local:' + prev.clientId));
      const el = msgEl(rec);
      prev.el.replaceWith(el); rec.el = el;
    } else {
      const day = fmtDay(m.createdAt);
      if (day !== cur.lastDay) { cur.lastDay = day; cur.$msgs.append(h('div', { class: 'day', text: day })); }
      rec.el = msgEl(rec);
      cur.$msgs.querySelector('.empty-note')?.remove();
      cur.$msgs.append(rec.el);
    }
    cur.msgs.set(m.id, rec);
    if (m.clientId) cur.byClient.set(m.clientId, rec);
    if (m.id > cur.lastId) cur.lastId = m.id;
    return !prev;
  }

  function msgEl(m) {
    if (m.senderRole === 'system') return h('div', { class: 'msg sys', text: m.text });
    const meta = h('div', { class: 'meta' }, m.createdAt ? fmtTime(m.createdAt) : '');
    if (m.mine) {
      if (m.failed) meta.replaceChildren('⚠ не надіслано — натисніть, щоб повторити');
      else if (m.local) meta.append(' ', h('i', { class: 'fa-regular fa-clock', 'aria-label': 'надсилається' }));
      else meta.append(' ', h('span', { class: m.readAt ? 'read' : '', 'aria-label': m.readAt ? 'прочитано' : 'надіслано', text: m.readAt ? '✓✓' : '✓' }));
    }
    const showWho = !m.mine && (isStaff() ? m.senderRole !== 'patient' : true) && m.senderName;
    const el = h('div', { class: 'msg ' + (m.mine ? 'mine' : 'theirs') + (m.failed ? ' failed' : '') },
      showWho ? h('div', { class: 'who', text: m.senderName }) : null,
      m.file ? fileEl(m) : null,
      m.text ? h('div', { text: m.text }) : null,
      meta);
    if (m.failed) el.addEventListener('click', () => m.retry && m.retry());
    return el;
  }

  async function blobUrl(fileId) {
    if (S.blobs.has(fileId)) return S.blobs.get(fileId);
    const b = await api('GET', '/files/' + fileId, { blob: true });
    const u = URL.createObjectURL(b);
    S.blobs.set(fileId, u);
    if (S.blobs.size > 150) { const [k, v] = S.blobs.entries().next().value; URL.revokeObjectURL(v); S.blobs.delete(k); }
    return u;
  }

  function fileEl(m) {
    const f = m.file;
    if (m.local) return h('div', { class: 'muted', text: '📎 ' + f.name + ' — надсилаю…' });
    if (f.mime.startsWith('image/')) {
      const img = h('img', { class: 'ph', alt: f.name });
      blobUrl(f.id).then((u) => { img.src = u; }).catch(() => { img.alt = 'Не вдалося завантажити фото'; });
      img.addEventListener('click', () => { if (img.src) lightbox(img.src, f.name); });
      return img;
    }
    return h('button', { class: 'doc', onclick: () => openDoc(f) }, h('i', { class: 'fa-solid fa-file-pdf' }),
      h('div', {}, h('div', { text: f.name }), h('div', { class: 'muted', text: Math.max(1, Math.round(f.size / 1024)) + ' КБ · відкрити' })));
  }

  async function openDoc(f) {
    try {
      const u = await blobUrl(f.id);
      if (NA && NA.saveFile) {
        const b = await (await fetch(u)).blob();
        const b64 = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1]); r.onerror = rej; r.readAsDataURL(b); });
        NA.saveFile(b64, f.name, f.mime);
      } else {
        const a = h('a', { href: u, target: '_blank', rel: 'noopener' });
        document.body.append(a); a.click(); a.remove();
      }
    } catch (e) { toast(e.message || 'Не вдалося відкрити файл.'); }
  }

  function lightbox(src, alt) {
    const close = () => box.remove();
    const box = h('div', { class: 'lightbox', role: 'dialog', 'aria-label': alt, onclick: close },
      h('img', { src, alt }),
      h('button', { class: 'icon-btn', 'aria-label': 'Закрити', onclick: close }, h('i', { class: 'fa-solid fa-xmark' })));
    document.addEventListener('keydown', function esc(e) { if (e.key === 'Escape') { close(); document.removeEventListener('keydown', esc); } });
    document.body.append(box);
  }

  function addLocal(cur, rec) {
    rec.local = true; rec.mine = true; rec.createdAt = Date.now();
    const day = fmtDay(rec.createdAt);
    if (day !== cur.lastDay) { cur.lastDay = day; cur.$msgs.append(h('div', { class: 'day', text: day })); }
    cur.$msgs.querySelector('.empty-note')?.remove();
    rec.el = msgEl(rec);
    cur.$msgs.append(rec.el);
    cur.byClient.set(rec.clientId, rec);
    cur.$msgs.scrollTop = cur.$msgs.scrollHeight;
  }

  function failLocal(cur, rec, e, retry) {
    if (e.status === 409) { toast(e.message); poll(cur); }
    else if (e.status !== 401) toast(e.message);
    rec.failed = true; rec.retry = () => { rec.failed = false; const el = msgEl(rec); rec.el.replaceWith(el); rec.el = el; retry(); };
    const el = msgEl(rec); rec.el.replaceWith(el); rec.el = el;
  }

  function sendText(cur, text) {
    const rec = { clientId: newClientId(), text, senderRole: S.me.role };
    addLocal(cur, rec);
    const go = async () => {
      try { const d = await api('POST', `/threads/${cur.id}/messages`, { body: { clientId: rec.clientId, text } }); if (S.cur === cur) upsertMsg(cur, d.message); }
      catch (e) { if (S.cur === cur) failLocal(cur, rec, e, go); }
    };
    go();
  }

  function sendFile(cur, file) {
    const okType = /^image\/(jpeg|png|webp)$/.test(file.type) || file.type === 'application/pdf';
    if (!okType) { toast('Можна надсилати фото (jpg, png, webp) або PDF.'); return; }
    if (file.size > 10 * 1024 * 1024) { toast('Файл завеликий (до 10 МБ).'); return; }
    const rec = { clientId: newClientId(), text: '', senderRole: S.me.role, file: { name: file.name, mime: file.type, size: file.size } };
    addLocal(cur, rec);
    const go = async () => {
      try {
        const d = await api('POST', `/threads/${cur.id}/files`, { raw: file, headers: { 'Content-Type': file.type, 'X-File-Name': encodeURIComponent(file.name), 'X-Client-Id': rec.clientId } });
        if (S.cur === cur) upsertMsg(cur, d.message);
      } catch (e) { if (S.cur === cur) failLocal(cur, rec, e, go); }
    };
    go();
  }

  function completeDialog(cur) {
    const t = cur.thread;
    const concl = h('textarea', { rows: '5', maxlength: '5000', value: t.conclusion || '' });
    const presc = h('textarea', { rows: '5', maxlength: '5000', value: t.prescription || '' });
    const err = h('div', { class: 'err', role: 'alert' });
    const close = () => modal.remove();
    const btn = h('button', { class: 'btn primary', type: 'submit', text: 'Завершити консультацію' });
    const modal = h('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true' }, h('form', { class: 'card', onsubmit: async (e) => {
      e.preventDefault(); err.textContent = '';
      if (!concl.value.trim() && !presc.value.trim()) { err.textContent = 'Напишіть висновок або призначення.'; return; }
      btn.disabled = true;
      try {
        const d = await api('POST', `/consultations/${t.id}/complete`, { body: { conclusion: concl.value.trim(), prescription: presc.value.trim() } });
        close(); if (S.cur === cur) { applyThread(cur, d.thread); poll(cur); }
        loadThreads(); toast('Консультацію завершено. Пацієнт отримав висновок.');
      } catch (ex) { err.textContent = ex.message; btn.disabled = false; }
    } },
      h('h2', { text: 'Завершення консультації' }),
      h('p', { class: 'muted', text: `Пацієнт: ${t.patient.name || t.patient.email}. Висновок і призначення з'являться вгорі розмови, писати після цього не можна.` }),
      h('label', { class: 'f' }, 'Висновок', concl),
      h('label', { class: 'f' }, 'Призначення', presc),
      err,
      h('div', { class: 'acts' }, h('button', { class: 'btn ghost', type: 'button', text: 'Скасувати', onclick: close }), btn)));
    document.body.append(modal);
    concl.focus();
  }

  // ---------- маршрути ----------
  function route() {
    const hash = location.hash || '#/';
    if (!S.token || !S.me) {
      stopTimers(); $listPane = null;
      if (hash === '#/book') sessionStorage.setItem('nadiya_booking','1');
      if (hash === '#/forgot') return viewForgot();
      if (hash === '#/confirm' && pendingMail()) return viewConfirm();
      return hash === '#/register' ? viewRegister() : viewLogin();
    }
    if (['#/login', '#/register', '#/forgot', '#/confirm'].includes(hash)) { location.hash = '#/'; return; }
    if (hash === '#/new') return S.me.role === 'patient' ? viewNew() : (location.hash = '#/');
    const sec = { '#/book': 'book', '#/card': 'card', '#/docs': 'docs' }[hash];
    if (sec) return S.me.role === 'patient' ? viewMain(null, sec) : (location.hash = '#/');
    const ssec = { '#/patients': 'patients', '#/sched': 'sched' }[hash];
    if (ssec) return isStaff() ? viewMain(null, ssec) : (location.hash = '#/');
    const pc = /^#\/p\/(.+)$/.exec(hash);
    if (pc) { if (!isStaff()) return (location.hash = '#/'); try { S.pcard = decodeURIComponent(pc[1]); } catch { S.pcard = ''; } return viewMain(null, 'pcard'); }
    const m = /^#\/t\/(\d+)$/.exec(hash);
    viewMain(m ? Number(m[1]) : null);
  }
  window.addEventListener('hashchange', route);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden || !S.token) return;
    if (S.cur) poll(S.cur);
    if ($listPane) loadThreads();
  });
  let ownerC = null;
  try { ownerC = !S.token && JSON.parse(sessionStorage.getItem('nadiya_admin_creds')); } catch {}
  if (ownerC && ownerC.staffToken) {
    fetch('https://andreygerc11-music-site.onrender.com/api/staff/app-login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ staffToken: ownerC.staffToken }) })
      .then((r) => r.ok ? r.json() : Promise.reject(r)).then(saveAuth).catch(() => {}).finally(route);
  } else route();
  if (S.token) {
    registerPush();
    api('GET', '/me').then((d) => { S.me = d.me; store.set('nadiya_me', JSON.stringify(d.me)); }).catch(() => {});
  }
})();
