(async () => {
  const API = 'https://family-radar-server.onrender.com/api/v1/registration';
  const $ = id => document.getElementById(id);
  const hash = new URLSearchParams(location.hash.slice(1));
  let data = { s: hash.get('s'), p: hash.get('p'), l: hash.get('l') };
  const token = hash.get('id_token'), failed = hash.get('error');
  if (token || failed) {
    try { data = JSON.parse(sessionStorage.hzSignin || '{}'); } catch { data = {}; }
    if (hash.get('state') !== data.s) data = {};
  }
  history.replaceState(null, '', location.pathname);
  const uk = (data.l || navigator.language || '').startsWith('uk');
  const tr = (u, e) => uk ? u : e;
  document.documentElement.lang = uk ? 'uk' : 'en';
  const apps = {
    'audio': 'CREATIVE STUDIO PRO',
    'torrent': tr('ТОРЕНТ', 'TORENT'),
    'autosender': tr('ЛІНИВЕЦЬ', 'SLOTH'),
    'adblock': 'NOADS VPN',
    'antijam': tr('АНТИГЛУШИЛКА', 'ANTIJAM GPS')
  };
  const known = Object.hasOwn(apps, data.p);
  $('app').textContent = known ? 'HERTZ · ' + apps[data.p] : 'HERTZ';
  $('title').textContent = tr('Швидка реєстрація', 'Quick sign-up');
  const status = text => { $('status').textContent = text; };
  if (!/^[a-f0-9]{64}$/.test(data.s || '') || !known) {
    $('step').hidden = true;
    status(tr('Відкрийте цю сторінку кнопкою входу в програмі.', 'Open this page using the sign-in button in the app.'));
    return;
  }
  sessionStorage.hzSignin = JSON.stringify(data);
  $('code').textContent = data.s.slice(0, 6).toUpperCase();
  $('hint').textContent = tr('Звірте код із кодом у вікні програми. Якщо він інший або ви не відкривали програму, закрийте сторінку.', 'Check that this code matches the app. If it differs, or you did not start sign-in, close this page.');
  const link = document.createElement('a');
  link.href = 'privacy/' + data.p + '.html';
  link.target = '_blank';
  link.rel = 'noopener';
  link.textContent = tr('політику конфіденційності', 'privacy policy');
  $('consent').append(tr('Погоджуюся передати ім’я та пошту з облікового запису й код пристрою Hertz Electronics для реєстрації та підтримки. Прочитано ', 'I agree to share my account name, email and device ID with Hertz Electronics for registration and support. I have read the '), link, '.');
  $('agree').onchange = () => { $('buttons').inert = !$('agree').checked; };
  $('mstext').textContent = tr('Продовжити з Microsoft', 'Continue with Microsoft');
  let busy = false;
  async function submit(provider, credential) {
    if (busy) return;
    busy = true;
    status(tr('Підтверджуємо…', 'Confirming…'));
    try {
      const r = await fetch(API + '/social', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sid: data.s, provider, credential, consent: true }) });
      if (!(await r.json()).ok) throw Error();
      sessionStorage.removeItem('hzSignin');
      $('step').hidden = true;
      $('title').textContent = tr('Готово', 'All set');
      status(tr('Поверніться до програми. Цю вкладку можна закрити.', 'Return to the app. You can close this tab.'));
    } catch {
      status(tr('Не вдалося підтвердити вхід. Спробуйте ще раз із програми.', 'Sign-in could not be confirmed. Please retry from the app.'));
    } finally { busy = false; }
  }
  if (token) {
    $('agree').checked = true;
    $('buttons').inert = false;
    submit('microsoft', token);
  } else if (failed) status(tr('Вхід скасовано.', 'Sign-in cancelled.'));
  let ids;
  try { ids = await (await fetch(API + '/providers')).json(); } catch {}
  if (!ids?.ok) { status(tr('Сервер недоступний. Спробуйте за хвилину.', 'Service unavailable. Try again in a minute.')); return; }
  if (ids.microsoft) {
    $('ms').hidden = false;
    $('ms').onclick = () => {
      location.href = 'https://login.microsoftonline.com/consumers/oauth2/v2.0/authorize?' + new URLSearchParams({ client_id: ids.microsoft, response_type: 'id_token', redirect_uri: location.origin + '/signin.html', response_mode: 'fragment', scope: 'openid profile email', state: data.s, nonce: data.s, prompt: 'select_account' });
    };
  }
  const gsi = document.createElement('script');
  gsi.src = 'https://accounts.google.com/gsi/client';
  gsi.onload = () => {
    google.accounts.id.initialize({ client_id: ids.google, nonce: data.s, callback: r => submit('google', r.credential) });
    google.accounts.id.renderButton($('google'), { type: 'standard', theme: 'outline', size: 'large', text: 'continue_with', width: Math.min(320, Math.max(200, $('google').clientWidth || 320)), locale: uk ? 'uk' : 'en' });
  };
  gsi.onerror = () => status(tr('Гугл недоступний.', 'Google is unavailable.'));
  document.head.append(gsi);
})();
