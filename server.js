const express = require('express');
const cors = require('cors');
const axios = require('axios');
const multer = require('multer');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const FormData = require('form-data');
const ffmpeg = require('fluent-ffmpeg');
const ffmpegInstaller = require('@ffmpeg-installer/ffmpeg');
const { TelegramBot } = require('node-telegram-bot-api');
const bcrypt = require('bcryptjs');
const { rateLimit, ipKeyGenerator } = require('express-rate-limit');
const { JWT } = require('google-auth-library');

// Сервісний акаунт Google для стріму з Drive (автентифікований доступ оминає
// публічну квоту завантажень "downloadQuotaExceeded"). Ключ — у GOOGLE_SA_JSON.
let _saClient = null; // null = ще не ініціалізовано, false = немає/помилка
function getSaClient() {
    if (_saClient !== null) return _saClient;
    try {
        if (!process.env.GOOGLE_SA_JSON) { _saClient = false; return false; }
        const sa = JSON.parse(process.env.GOOGLE_SA_JSON);
        _saClient = new JWT({ email: sa.client_email, key: sa.private_key, scopes: ['https://www.googleapis.com/auth/drive.readonly'] });
    } catch (e) { console.error('❌ GOOGLE_SA_JSON некоректний:', e.message); _saClient = false; }
    return _saClient;
}
async function getSaToken() {
    const c = getSaClient();
    if (!c) return null;
    try { const t = await c.getAccessToken(); return (t && t.token) || null; }
    catch (e) { console.error('❌ Токен сервісного акаунта:', e.message); return null; }
}

ffmpeg.setFfmpegPath(ffmpegInstaller.path);

const app = express();
app.use('/api', (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
});
// Render працює за проксі: без цього express-rate-limit кидає помилку
// ERR_ERL_UNEXPECTED_X_FORWARDED_FOR і ламає захищені роути (логін, реєстрація,
// запис на консультацію, кабінет лікаря). Довіряємо одному проксі Render.
app.set('trust proxy', 1);
app.use(cors({ origin: ['https://nadiya.pp.ua', 'https://www.nadiya.pp.ua', 'https://golos-proty-raku.pp.ua', 'https://www.golos-proty-raku.pp.ua', /^https:\/\/(www-)?nadiya-pp-ua\.translate\.goog$/] }));

// Легкий keep-alive: будь-який пінг на /ping будить сервер (Render free засинає).
// Пінгувати треба САМЕ цю onrender-адресу, а не сторінки сайту (вони на GitHub Pages).
app.get('/ping', (req, res) => res.status(200).send('ok'));
app.disable('x-powered-by');
app.use((req, res, next) => { res.set({ 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'strict-origin-when-cross-origin', 'Strict-Transport-Security': 'max-age=31536000' }); next(); });
const jsonBig = express.json({ limit: '50mb', verify: (req, res, buf) => { req.rawBody = buf; } });
const jsonSmall = express.json({ limit: '1mb', verify: (req, res, buf) => { req.rawBody = buf; } });
app.use((req, res, next) => (/^\/api\/(admin\/(upload|site-content)|wife-blog$)/.test(req.path) ? jsonBig : jsonSmall)(req, res, next));
app.use((req, res, next) => {
    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) return res.status(400).json({ error: 'Перевірте формат запиту' });
    const t = req.body.staffToken;
    if (typeof t !== 'string') return next();
    delete req.body.staffToken;
    const c = readStaff(t);
    if (!c) return res.status(403).json({ error: "Сесія закінчилась — увійдіть знову" });
    req.body.login = c.login; req.body.password = c.password;
    next();
});

const upload = multer({ dest: require('os').tmpdir(), limits: { fileSize: 50 * 1024 * 1024, fields: 8, fieldSize: 8192, files: 1, parts: 10 } });

// Запити від сервера застосунку «Надія» (пацієнта там уже перевірено) підписані його ключем Ed25519.
// Усі вони йдуть з однієї адреси сервера, тому ліміт частоти для них не діє. Ключ — з адреси застосунку.
const NADIYA_KEY_URL = 'https://family-radar-server.onrender.com/nadiya/api/site-key';
let nadiyaKey = null, nadiyaKeyAt = 0;
async function nadiyaPublicKey() {
    if (nadiyaKey && Date.now() - nadiyaKeyAt < 3600000) return nadiyaKey;
    const r = await axios.get(NADIYA_KEY_URL, { timeout: 15000 });
    nadiyaKey = crypto.createPublicKey(r.data.key);
    nadiyaKeyAt = Date.now();
    return nadiyaKey;
}
async function isNadiyaServer(req) {
    const ts = Number(req.get('x-nadiya-ts')), sig = req.get('x-nadiya-sig');
    if (!ts || !sig || Math.abs(Date.now() - ts) > 120000) return false;
    try {
        const bodyHash = crypto.createHash('sha256').update(req.rawBody || Buffer.alloc(0)).digest('hex');
        // повний шлях: у підключеному через app.use("/api/doctor") обробнику req.path скорочений
        const msg = Buffer.from(`${ts}.${req.method}.${req.originalUrl.split("?")[0]}.${bodyHash}`);
        return crypto.verify(null, msg, await nadiyaPublicKey(), Buffer.from(sig, 'base64'));
    } catch (e) { return false; }
}

const authRateLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 30,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req) => ipKeyGenerator(req.headers['cf-connecting-ip'] || req.ip),
    skipSuccessfulRequests: true,
    requestWasSuccessful: (req, res) => res.statusCode !== 429 && (res.locals.authOk ?? !!getDoctorAuth(req.body.login, req.body.password)),
    skip: isNadiyaServer,
    message: { error: "Забагато спроб. Спробуйте пізніше." }
});

const SESS_KEY = process.env.SESSION_SECRET || (process.env.GITHUB_TOKEN ? crypto.createHash('sha256').update('nadiya-sess|' + (process.env.ADMIN_PASSWORD || '') + '|' + process.env.GITHUB_TOKEN).digest() : crypto.randomBytes(32));
const normEmail = e => String(e || '').trim().toLowerCase();
const findUser = e => usersDB.find(u => normEmail(u.email) === normEmail(e));
function signUser(email) {
    const p = Buffer.from(JSON.stringify({ e: String(email), v: findUser(email)?.sessionVersion || 0, x: Date.now() + 30 * 864e5 })).toString('base64url');
    return p + '.' + crypto.createHmac('sha256', SESS_KEY).update(p).digest('base64url');
}
const codes = new Map(), letters = new Map();
const scriptMail = () => /^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(MAIL_URL) && MAIL_TOKEN.length >= 32;
const ownMail = () => scriptMail() || !!(EMAIL_API_KEY && EMAIL_FROM);
const MAIL_RELAY = 'https://family-radar-server.onrender.com/api/v1/site-mail';
const mailBox = new Map();
let relayReady = false;
const mailReady = () => ownMail() || relayReady;
async function checkRelay() {
    if (ownMail()) return;
    try {
        const r = await axios.get(MAIL_RELAY, { timeout: 70000 });
        if (typeof r.data?.ready === 'boolean') relayReady = r.data.ready;
    } catch {}
    setTimeout(checkRelay, (relayReady ? 30 : 3) * 60 * 1000).unref();
}
async function relayMail(message) {
    const now = Date.now();
    for (const [k, v] of mailBox) if (v.exp < now) mailBox.delete(k);
    if (mailBox.size >= 200) return false;
    const ticket = crypto.randomBytes(24).toString('base64url');
    mailBox.set(ticket, { exp: now + 120000, message });
    try {
        const r = await axios.post(MAIL_RELAY, { ticket }, { timeout: 90000 });
        return r.data?.ok === true;
    } catch { return false; } finally { mailBox.delete(ticket); }
}
const codeHash = (key, code) => crypto.createHmac('sha256', SESS_KEY).update('code|' + key + '|' + code).digest();
const CODE_LETTERS = {
    reset: ['Код для нового пароля — центр «Надія»', 'Якщо ви не просили новий пароль, просто не відповідайте на цей лист.'],
    verify: ['Підтвердіть пошту — центр «Надія»', 'Якщо ви не реєструвалися, нічого не робіть.'],
    bot: ['Код для запису через Телеграм — центр «Надія»', 'Якщо ви не записувалися через бота, нікому не передавайте цей код.']
};
function sendCode(purpose, email, exists, key = purpose + '|' + email) {
    const now = Date.now(), mail = purpose + '|' + email;
    for (const [k, v] of codes) if (v.until < now) codes.delete(k);
    for (const [k, v] of letters) if (v[v.length - 1] < now - 36e5) letters.delete(k);
    const sent = (letters.get(mail) || []).filter(t => t > now - 36e5);
    if (sent.length >= 3) return;
    letters.set(mail, [...sent, now]);
    if (!exists) return;
    const code = String(crypto.randomInt(1000000)).padStart(6, '0');
    codes.set(key, { hash: codeHash(key, code), until: now + 10 * 60000, tries: 0 });
    const [subject, note] = CODE_LETTERS[purpose];
    sendEmail(email, subject, appointmentEmailHtml(`Ваш код: <b style="font-size:24px">${code}</b>\nВін діє 10 хвилин. ${note}`));
}
function takeCode(key, code) {
    const entry = codes.get(key);
    if (!entry || entry.until < Date.now()) return null;
    if (!crypto.timingSafeEqual(entry.hash, codeHash(key, String(code || '').trim()))) {
        if (++entry.tries >= 5) codes.delete(key);
        return null;
    }
    codes.delete(key);
    return entry;
}
function staffCreds(login) {
    const l = String(login || '').toLowerCase();
    if (l === 'administration@dev.com' && ADMIN_PASSWORD) return { login: 'administration@dev.com', password: ADMIN_PASSWORD };
    const d = doctorsList.find(x => x && typeof x.login === 'string' && x.password && x.login.toLowerCase() === l);
    return d ? { login: d.login, password: d.password } : null;
}
const staffSig = (p) => crypto.createHmac('sha256', SESS_KEY).update('staff|' + p).digest('base64url');
const pwTag = (pw) => crypto.createHmac('sha256', SESS_KEY).update('pw|' + pw).digest('base64url').slice(0, 16);
function signStaff(login) {
    const c = staffCreds(login);
    if (!c) return null;
    const p = Buffer.from(JSON.stringify({ s: c.login, h: pwTag(c.password), x: Date.now() + 12 * 36e5 })).toString('base64url');
    return p + '.' + staffSig(p);
}
function readStaff(t) {
    const m = /^([\w-]+)\.([\w-]+)$/.exec(t || '');
    if (!m) return null;
    const sig = Buffer.from(staffSig(m[1])), got = Buffer.from(m[2]);
    if (sig.length !== got.length || !crypto.timingSafeEqual(sig, got)) return null;
    try {
        const o = JSON.parse(Buffer.from(m[1], 'base64url').toString('utf8'));
        if (!(o.x > Date.now())) return null;
        const c = staffCreds(o.s);
        return c && pwTag(c.password) === o.h ? c : null;
    } catch (e) { return null; }
}
function readUser(req) {
    const m = /^Bearer ([\w-]+)\.([\w-]+)$/.exec(req.headers.authorization || '');
    if (!m) return null;
    const sig = Buffer.from(crypto.createHmac('sha256', SESS_KEY).update(m[1]).digest('base64url'));
    const got = Buffer.from(m[2]);
    if (sig.length !== got.length || !crypto.timingSafeEqual(sig, got)) return null;
    try { const o = JSON.parse(Buffer.from(m[1], 'base64url').toString('utf8')); const u = o.x > Date.now() && o.e && findUser(o.e); return u && (o.v || 0) === (u.sessionVersion || 0) ? o.e : null; } catch (e) { return null; }
}
app.use(['/api/patient', '/api/appointments/book', '/api/appointments/my', '/api/appointments/cancel', '/api/gemini', '/api/sync-lyrics'], async (req, res, next) => {
    if (await isNadiyaServer(req)) return next();
    if (!usersReady) return res.status(503).json({ error: 'Сервер прокидається. Повторіть спробу за хвилину.' });
    const e = readUser(req);
    if (!e) return res.status(401).json({ error: 'Сесія закінчилась — увійдіть знову', relogin: true });
    if (/^\/api\/(patient|appointments)/.test(req.baseUrl) && findUser(e)?.emailVerified === false)
        return res.status(403).json({ error: 'Підтвердіть пошту: відкрийте «Забули пароль?», отримайте код і задайте пароль.', verifyEmail: true });
    if (req.body && typeof req.body === 'object') req.body.email = e;
    req.userEmail = e;
    next();
});
const contactLimiter = rateLimit({ windowMs: 60 * 60 * 1000, max: 5, standardHeaders: true, legacyHeaders: false, message: { error: "Забагато повідомлень. Спробуйте пізніше." } });
const OWNER_PATH = process.env.ADMIN_PATH || '';
async function ownerPage(f) {
    const r = await axios.get(`https://api.github.com/repos/${PATIENTS_REPO}/contents/owner/${f}.html`, { headers: { 'Authorization': `token ${GITHUB_TOKEN}`, 'Accept': 'application/vnd.github.raw' }, responseType: 'text', transformResponse: x => x });
    return r.data;
}
const sendOwnerPage = async (res, f) => {
    try { res.set({ 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' }).type('text/plain').send(await ownerPage(f)); }
    catch (e) { res.status(502).send(''); }
};
app.get('/api/p/:k/:f?', async (req, res) => {
    const f = req.params.f || 'owner';
    if (!OWNER_PATH || Buffer.byteLength(req.params.k) !== Buffer.byteLength(OWNER_PATH) || !crypto.timingSafeEqual(Buffer.from(req.params.k), Buffer.from(OWNER_PATH)) || !/^(owner|admin)$/.test(f) || !GITHUB_TOKEN || !PATIENTS_REPO)
        return res.status(404).type('html').send('<!DOCTYPE html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<title>Error</title>\n</head>\n<body>\n<pre>Cannot GET ' + String(req.path).replace(/[&<>"']/g, '') + '</pre>\n</body>\n</html>\n');
    await sendOwnerPage(res, f);
});
app.get('/api/mail-ticket/:t', (req, res) => {
    const e = mailBox.get(req.params.t);
    mailBox.delete(req.params.t);
    res.set('Cache-Control', 'no-store');
    if (!e || e.exp < Date.now()) return res.status(404).json({ error: 'Немає такого листа' });
    res.json(e.message);
});

// Лікар або адміністратор у застосунку «Надія»: пароль там уже перевірено при вході, сервер застосунку
// підписує запит і каже, хто це (nadiyaDoctor) — підставляємо його облікові дані, далі діють звичайні перевірки.
app.use('/api/doctor', async (req, res, next) => {
    const who = req.body && req.body.nadiyaDoctor;
    if (!who) return next();
    delete req.body.nadiyaDoctor;
    if (!(await isNadiyaServer(req))) return res.status(403).json({ error: "Невірний підпис запиту" });
    req.consultPatients = Array.isArray(req.body.consultPatients) ? req.body.consultPatients : [];
    if (who === 'administration@dev.com' && ADMIN_PASSWORD) { req.body.login = who; req.body.password = ADMIN_PASSWORD; return next(); }
    const doc = doctorsList.find(d => d && typeof d.login === 'string' && d.login.toLowerCase() === String(who).toLowerCase());
    if (!doc) return res.status(403).json({ error: "Лікаря не знайдено" });
    req.body.login = doc.login; req.body.password = doc.password;
    next();
});

// === ЗМІННІ З RENDER ===
const GROQ_API_KEY = process.env.GROQ_API_KEY;
const GEMINI_API_KEY = process.env.GEMINI_API_KEY;

// Моделі Groq із запасними — Groq періодично знімає моделі з експлуатації.
// Якщо поточна недоступна (model_not_found/400), автоматично пробуємо наступну.
const GROQ_MODELS = [
    "llama-3.1-8b-instant",                          // найщедріші безкоштовні ліміти — пріоритет
    "openai/gpt-oss-20b",
    "meta-llama/llama-4-scout-17b-16e-instruct",
    "openai/gpt-oss-120b",
    "meta-llama/llama-4-maverick-17b-128e-instruct"
];
let groqModelOk = null; // перша робоча модель (запамʼятовуємо, щоб не перебирати щоразу)
async function groqChat(messages, maxTokens = 2000, temperature = 0.3) {
    const order = groqModelOk ? [groqModelOk, ...GROQ_MODELS.filter(m => m !== groqModelOk)] : GROQ_MODELS;
    let lastErr;
    for (const model of order) {
        try {
            const res = await axios.post('https://api.groq.com/openai/v1/chat/completions',
                { model, messages, max_tokens: maxTokens, temperature },
                { headers: { 'Authorization': `Bearer ${GROQ_API_KEY}` } });
            if (groqModelOk !== model) { groqModelOk = model; console.log(`🤖 Groq модель: ${model}`); }
            return res.data.choices[0].message.content.trim();
        } catch (e) {
            lastErr = e;
            const code = e.response && e.response.data && e.response.data.error && e.response.data.error.code;
            const status = e.response && e.response.status;
            // модель недоступна -> пробуємо наступну; ключ не діє / ліміт -> запасний Gemini
            if (code === 'model_not_found' || code === 'model_decommissioned' || status === 400 || status === 404) continue;
            if (GEMINI_API_KEY && (status === 401 || status === 403 || status === 429 || code === 'invalid_api_key')) return geminiChat(messages, maxTokens, temperature);
            throw e;
        }
    }
    if (GEMINI_API_KEY) return geminiChat(messages, maxTokens, temperature);
    throw lastErr || new Error('Жодна модель Groq недоступна');
}

// Запасний генератор тексту (Google Gemini), коли Groq не працює (недійсний ключ або ліміт)
let geminiNoted = false;
async function geminiChat(messages, maxTokens = 2000, temperature = 0.3) {
    const sys = messages.filter(m => m.role === 'system').map(m => m.content).join('\n\n');
    const contents = messages.filter(m => m.role !== 'system').map(m => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] }));
    const body = { contents, generationConfig: { maxOutputTokens: Math.max(1024, maxTokens * 2), temperature, thinkingConfig: { thinkingBudget: 0 } } };
    if (sys) body.systemInstruction = { parts: [{ text: sys }] };
    const res = await axios.post(`https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${GEMINI_API_KEY}`,
        body, { headers: { 'Content-Type': 'application/json' }, timeout: 90000 });
    if (!geminiNoted) { geminiNoted = true; console.log('🤖 Groq недоступний — тексти пише Gemini'); }
    const parts = (((res.data.candidates || [])[0] || {}).content || {}).parts || [];
    const text = parts.map(p => p.text || '').join('').trim();
    if (!text) throw new Error('Gemini повернув порожню відповідь');
    return text;
}
const MONO_TOKEN = process.env.MONO_TOKEN;
const GITHUB_TOKEN = process.env.GITHUB_TOKEN;
const GITHUB_REPO = process.env.GITHUB_REPO;
const SITE_REPO = process.env.SITE_REPO || 'andreygerc11/andreygerc11-music-site.';
const SELF_URL = process.env.RENDER_EXTERNAL_URL || 'https://andreygerc11-music-site.onrender.com';
let sitePush = true;
const ghErr = e => e.response ? e.response.status + ' ' + ((e.response.data && e.response.data.message) || '') : e.message;
// Окремий ПРИВАТНИЙ репозиторій для медичних даних пацієнтів — НЕ той, що обслуговує
// GitHub Pages для сайту. Формат: "власник/репозиторій", напр. "andreygerc11/nadiya-patients-private".
const PATIENTS_REPO = process.env.PATIENTS_REPO;
const BOT_TOKEN = process.env.BOT_TOKEN;
const GOOGLE_API_KEY = process.env.GOOGLE_API_KEY;
const TELEGRAM_CHAT_ID = process.env.TELEGRAM_CHAT_ID || "5853625377";
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD;
// Пошта через Resend (незалежний від Telegram канал сповіщень пацієнту).
const EMAIL_API_KEY = process.env.EMAIL_API_KEY;
const MAIL_URL = process.env.MAIL_URL || '';
const MAIL_TOKEN = process.env.MAIL_TOKEN || '';
const EMAIL_FROM = process.env.EMAIL_FROM || 'Надія <no-reply@golos-proty-raku.pp.ua>';

// === ТВІЙ ID ПАПКИ GOOGLE DRIVE З ПОВНИМИ ТРЕКАМИ ===
const FULL_FOLDER_ID = "1FGNuLTq9mFHqoUSqp-7PSKHixZHq3W2j";

// === ГЛОБАЛЬНІ ЗМІННІ ТА КЕШ ===
let aiBlogPosts = [];
let globalMusicList = [];
let usersDB = [], usersReady = false;
let usersSha = '';
let siteReviews = [];
let reviewsSha = '';

// Редагований контент сайту (CMS). Плоский об'єкт ключ→текст; головна сторінка
// підставляє значення поверх дефолтів за атрибутом data-cms. Зберігається у
// публічному репо (site_content.json) — тексти не є чутливими.
let siteContent = {};
let siteContentReady = false;
let siteContentSha = '';

// Записи на прийом (календар). Чутливі дані (пацієнт+лікар+час) — зберігаємо у
// ПРИВАТНОМУ репо одним файлом appointments.json, щоб легко перевіряти зайняті слоти.
let appointments = [];
let appointmentsSha = '';
// Робочі години: слоти по 60 хв, 09:00–18:00 (останній прийом 17:00). Пн–Пт.
const SLOT_TIMES = ['09:00', '10:00', '11:00', '12:00', '13:00', '14:00', '15:00', '16:00', '17:00'];

// ==========================================
// 1. ТЕЛЕГРАМ БОТ ТА АДМІН-ФУНКЦІЇ
// ==========================================
const ADMIN_ID = 5853625377;
const CHANNEL_ID = process.env.CHANNEL_ID || "@golosprotyraku"; 
const BOT_PRICE = 3736; 

let bot;
if (BOT_TOKEN) {
    bot = new TelegramBot(BOT_TOKEN, { 
        polling: { autoStart: true, params: { timeout: 10 } } 
    });
    bot.on('polling_error', (error) => {
        if (error.code !== 'ETELEGRAM') {
            console.log('Телеграм тимчасово недоступний');
        }
    });
    console.log("✅ Telegram Bot успішно запущено.");

    // Нативне меню команд Telegram (кнопка «Меню» / список при вводі «/»)
    bot.setMyCommands([
        { command: 'menu', description: '📋 Головне меню' },
        { command: 'start', description: '▶️ Почати / перезапустити бота' }
    ]).catch(() => {});

    // Сесія майстра запису на прийом (chatId → { email, doctorLogin, date })
    const botApptSession = {};
    const botPending = new Map();

    async function askBotCode(chatId, text, flow) {
        const email = normEmail(text);
        delete botApptSession[chatId];
        botPending.delete(chatId);
        if (!validMail(email)) return bot.sendMessage(chatId, "❌ Це не схоже на email. Спробуйте ще раз через меню.");
        if (!mailReady()) return bot.sendMessage(chatId, "Запис у боті зараз недоступний. Запишіться на сайті.", { reply_markup: { inline_keyboard: [[{ text: "🌐 Записатися на сайті", url: "https://nadiya.pp.ua/app/#/book" }]] } });
        botPending.set(chatId, { email, flow });
        sendCode('bot', email, !!findUser(email), 'bot|' + chatId + '|' + email);
        return bot.sendMessage(chatId, "Якщо ця пошта зареєстрована на сайті, ми надіслали на неї код із 6 цифр. Напишіть його сюди у відповідь. Немає акаунта — зареєструйтесь на сайті.", { reply_markup: { force_reply: true } });
    }

    async function takeBotCode(chatId, code) {
        const pending = botPending.get(chatId);
        const user = takeCode('bot|' + chatId + '|' + pending.email, code) && findUser(pending.email);
        if (!user) return bot.sendMessage(chatId, "❌ Невірний або прострочений код. Напишіть код ще раз або почніть знову через /menu.");
        botPending.delete(chatId);
        if (pending.flow === 'appt') {
            if (doctorsList.length === 0) return bot.sendMessage(chatId, "Наразі немає доступних лікарів для запису. Спробуйте пізніше.");
            botApptSession[chatId] = { email: user.email };
            return bot.sendMessage(chatId, `Дякуємо! Оберіть лікаря, до якого хочете записатися:`, { reply_markup: apptDoctorButtons() });
        }
        try {
            const result = await createConsultationInvoiceForEmail(user.email, chatId);
            await bot.sendMessage(chatId,
                `Дякуємо! Запис створено.\n\nІсторію консультацій та нотатки лікаря ви зможете побачити в особистому кабінеті на сайті (вхід за цим самим email).`,
                { reply_markup: { inline_keyboard: [[{ text: "💳 Оплатити 400 грн", url: result.url }]] } }
            );
        } catch (e) {
            await bot.sendMessage(chatId, "❌ Помилка створення оплати. Спробуйте пізніше або напишіть нам напряму.");
        }
    }

    const getMainMenu = () => {
        return {
            reply_markup: {
                inline_keyboard: [
                    [{ text: "📅 Записатися на прийом до лікаря", callback_data: "appt_start" }],
                    [{ text: "🏥 Онлайн-консультація (400 грн)", callback_data: "book_consultation" }],
                    [{ text: "👤 Особистий кабінет", url: "https://nadiya.pp.ua/login" }, { text: "📝 Реєстрація", url: "https://nadiya.pp.ua/register" }],
                    [{ text: "ℹ️ Про центр «Надія»", callback_data: "about_project" }],
                    [{ text: "🎵 Каталог пісень (37,36 грн)", callback_data: "show_menu" }],
                    [{ text: "🗣 Об'єднані голоси", callback_data: "united_voices" }],
                    [{ text: "📰 Читати блог", url: "https://nadiya.pp.ua/blog" }, { text: "🌐 Наш сайт", url: "https://nadiya.pp.ua" }],
                    [{ text: "🤝 Підтримати (Офіційно)", callback_data: "support_project" }]
                ]
            }
        };
    };

    // --- Кнопки майстра запису на прийом ---
    function apptDoctorButtons() {
        const rows = doctorsList.map(d => [{ text: `👨‍⚕️ ${d.name || d.login}`, callback_data: `appt_doc_${d.login}` }]);
        rows.push([{ text: "⬅️ До головного меню", callback_data: "back_to_main" }]);
        return { inline_keyboard: rows };
    }
    function apptDayButtons() {
        const names = ['Нд', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'];
        const now = new Date();
        const rows = [];
        for (let i = 1; rows.length < 8 && i <= 21; i++) {
            const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + i);
            const dow = d.getDay();
            if (dow === 0 || dow === 6) continue; // лише Пн–Пт
            const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
            rows.push([{ text: `${names[dow]} ${String(d.getDate()).padStart(2, '0')}.${String(d.getMonth() + 1).padStart(2, '0')}`, callback_data: `appt_day_${iso}` }]);
        }
        rows.push([{ text: "⬅️ До головного меню", callback_data: "back_to_main" }]);
        return { inline_keyboard: rows };
    }
    function apptSlotButtons(doctorLogin, date) {
        const free = freeSlotsFor(doctorLogin, date);
        if (free.length === 0) return null;
        const rows = [];
        for (let i = 0; i < free.length; i += 3) {
            rows.push(free.slice(i, i + 3).map(t => ({ text: `🕒 ${t}`, callback_data: `appt_slot_${t}` })));
        }
        rows.push([{ text: "⬅️ До головного меню", callback_data: "back_to_main" }]);
        return { inline_keyboard: rows };
    }

    bot.onText(/\/(start|menu)(.*)/, async (msg, match) => {
        const chatId = msg.chat.id;
        const command = match[1]; 
        const payload = match[2] ? match[2].trim() : '';

        if (command === 'start' && payload.startsWith('buy_')) {
            const trackId = payload.replace('buy_', '');
            await sendBotInvoice(chatId, trackId);
            return;
        }

        const welcomeText = command === 'start'
            ? `Вітаю! Це офіційний бот реабілітаційного центру «Надія».\n\nТут ви можете записатися на онлайн-консультацію з фізичної реабілітації, зайти у свій особистий кабінет, а також підтримати нашу благодійну музичну ініціативу.\n\nОберіть потрібний розділ:`
            : `📍 Головне меню:\nОберіть потрібний розділ нижче:`;

        bot.sendMessage(chatId, welcomeText, getMainMenu());
    });

    bot.on('callback_query', async (query) => {
        try { await bot.answerCallbackQuery(query.id); } catch (e) {}
        const chatId = query.message.chat.id;
        const messageId = query.message.message_id;

        try {
            if (query.data === 'about_project') {
                const aboutText = `<b>Про центр «Надія»</b>\n\n«Надія» — центр фізичної реабілітації. Ми допомагаємо відновлюватися після травм, операцій та захворювань: індивідуальні програми відновлення, робота кваліфікованих фізичних терапевтів, онлайн-консультації.\n\n🏥 Записатися на онлайн-консультацію (${CONSULTATION_PRICE_UAH} грн) можна прямо тут, у боті, або в особистому кабінеті на сайті.\n\nОкремо ми розвиваємо благодійну музичну ініціативу «Голос проти раку» — її пісні також доступні в цьому боті. 💙`;
                await bot.editMessageText(aboutText, { 
                    chat_id: chatId, 
                    message_id: messageId, 
                    parse_mode: 'HTML', 
                    reply_markup: { inline_keyboard: [[{ text: "⬅️ До головного меню", callback_data: "back_to_main" }]] } 
                });
            }

            if (query.data === 'support_project') {
                const supportText = `<b>🤝 Офіційна підтримка проєкту</b>\n\nПроєкт зареєстрований як ФОП, усі платежі проходять офіційно, зі сплатою податків.\n\nНайкращий спосіб підтримати проєкт — придбати пісню з каталогу або записатися на консультацію з фізичної реабілітації.`;
                await bot.editMessageText(supportText, {
                    chat_id: chatId,
                    message_id: messageId,
                    parse_mode: 'HTML',
                    reply_markup: { inline_keyboard: [
                        [{ text: "🏥 Записатися на консультацію", callback_data: "book_consultation" }],
                        [{ text: "⬅️ До головного меню", callback_data: "back_to_main" }]
                    ] }
                });
            }

            if (query.data === 'united_voices') {
                const voicesText = `<b>🗣 Об'єднані голоси</b>\n\nУ цій боротьбі ніхто не має залишатися сам. Цей розділ створений для того, щоб ми підтримували один одного.\n\nВи можете поділитися своєю історією незламності або приєднатися до нашого чату для спілкування.`;
                await bot.editMessageText(voicesText, { 
                    chat_id: chatId, 
                    message_id: messageId, 
                    parse_mode: 'HTML', 
                    reply_markup: { inline_keyboard: [
                        [{ text: "📝 Розповісти свою історію", callback_data: "write_story" }],
                        [{ text: "💬 Чат незламних", url: "https://t.me/golos_pidtrymka" }],
                        [{ text: "⬅️ До головного меню", callback_data: "back_to_main" }]
                    ] } 
                });
            }

            if (query.data === 'write_story') {
                const promptText = `Напишіть вашу історію прямо тут, у повідомленні. \n\nВи можете розповісти про свій шлях, поділитися порадою або просто словами підтримки. Я отримаю ваше повідомлення і ми разом вирішимо, як воно зможе допомогти іншим.`;
                await bot.sendMessage(chatId, promptText, { reply_markup: { force_reply: true } });
            }

            if (query.data === 'book_consultation') {
                const promptText = `Щоб записатися на онлайн-консультацію з фізичної реабілітації (400 грн), напишіть, будь ласка, ваш email у відповідь на це повідомлення — на нього ми прив'яжемо запис і історію консультацій у вашому особистому кабінеті на сайті.`;
                await bot.sendMessage(chatId, promptText, { reply_markup: { force_reply: true } });
            }

            if (query.data === 'back_to_main') {
                await bot.editMessageText(`📍 Головне меню:\nОберіть потрібний розділ нижче:`, {
                    chat_id: chatId, 
                    message_id: messageId, 
                    ...getMainMenu() 
                });
            }

            if (query.data === 'appt_start') {
                await bot.sendMessage(chatId, `Щоб записатися на ПРИЙОМ до лікаря, напишіть, будь ласка, ваш email у відповідь на це повідомлення (той самий, під яким ви зареєстровані на сайті).`, { reply_markup: { force_reply: true } });
                return;
            }

            if (query.data.startsWith('appt_doc_')) {
                const doctorLogin = query.data.replace('appt_doc_', '');
                const sess = botApptSession[chatId];
                if (!sess || !sess.email) { await bot.sendMessage(chatId, "Сесія завершилась. Почніть знову: /menu → «Записатися на прийом»."); return; }
                sess.doctorLogin = doctorLogin;
                const doc = doctorsList.find(d => d.login === doctorLogin);
                await bot.editMessageText(`Лікар: <b>${doc ? doc.name : doctorLogin}</b>\n\nОберіть день прийому (Пн–Пт):`, { chat_id: chatId, message_id: messageId, parse_mode: 'HTML', reply_markup: apptDayButtons() });
                return;
            }

            if (query.data.startsWith('appt_day_')) {
                const date = query.data.replace('appt_day_', '');
                const sess = botApptSession[chatId];
                if (!sess || !sess.email || !sess.doctorLogin) { await bot.sendMessage(chatId, "Сесія завершилась. Почніть знову: /menu → «Записатися на прийом»."); return; }
                sess.date = date;
                await syncAppointmentsFromGitHub();
                const kb = apptSlotButtons(sess.doctorLogin, date);
                if (!kb) { await bot.editMessageText(`На цей день вільних годин немає. Оберіть інший день:`, { chat_id: chatId, message_id: messageId, reply_markup: apptDayButtons() }); return; }
                await bot.editMessageText(`Оберіть вільний час на <b>${date}</b> (прийом ~60 хв):`, { chat_id: chatId, message_id: messageId, parse_mode: 'HTML', reply_markup: kb });
                return;
            }

            if (query.data.startsWith('appt_slot_')) {
                const time = query.data.replace('appt_slot_', '');
                const sess = botApptSession[chatId];
                if (!sess || !sess.email || !sess.doctorLogin || !sess.date) { await bot.sendMessage(chatId, "Сесія завершилась. Почніть знову: /menu → «Записатися на прийом»."); return; }
                try {
                    const appt = await bookAppointmentCore(sess.email, sess.doctorLogin, sess.date, time, chatId);
                    delete botApptSession[chatId];
                    await bot.editMessageText(`✅ <b>Вас записано!</b>\n\nЛікар: <b>${appt.doctorName}</b>\nДата: <b>${appt.date}</b> о <b>${appt.time}</b>\n\nІсторію записів і призначення дивіться в особистому кабінеті на сайті.`, { chat_id: chatId, message_id: messageId, parse_mode: 'HTML', reply_markup: { inline_keyboard: [[{ text: "🌐 Відкрити кабінет", url: "https://nadiya.pp.ua/login" }], [{ text: "⬅️ До головного меню", callback_data: "back_to_main" }]] } });
                } catch (e) {
                    const msgMap = { TAKEN: "Цей час щойно зайняли. Оберіть інший.", PAST: "Цей час уже минув. Оберіть інший.", NOT_REGISTERED: "Email не зареєстрований на сайті." };
                    const kb = apptSlotButtons(sess.doctorLogin, sess.date);
                    await bot.editMessageText(`❌ ${msgMap[e.code] || 'Не вдалося записатися. Спробуйте ще раз.'}`, { chat_id: chatId, message_id: messageId, reply_markup: kb || apptDayButtons() });
                }
                return;
            }

            if (query.data.startsWith('show_menu')) {
                if (globalMusicList.length === 0) await fetchMusicFromDrive();
                if (globalMusicList.length === 0) {
                    await bot.sendMessage(chatId, "⏳ Пісні ще завантажуються, спробуйте через хвилину.");
                    return;
                }

                const parts = query.data.split('_');
                let page = 0;
                if (parts.length === 3) page = parseInt(parts[2]); 

                const ITEMS_PER_PAGE = 10; 
                const totalPages = Math.ceil(globalMusicList.length / ITEMS_PER_PAGE);
                const currentList = globalMusicList.slice(page * ITEMS_PER_PAGE, (page + 1) * ITEMS_PER_PAGE);

                const keyboard = currentList.map(t => [{ text: `🎵 ${t.name} – 37,36 грн`, callback_data: `buy_${t.fullId}` }]);

                const navButtons = [];
                if (page > 0) navButtons.push({ text: "⬅️ Назад", callback_data: `show_menu_${page - 1}` });
                if (page < totalPages - 1) navButtons.push({ text: "Вперед ➡️", callback_data: `show_menu_${page + 1}` });
                
                if (navButtons.length > 0) keyboard.push(navButtons);
                keyboard.push([{ text: "⬅️ До головного меню", callback_data: "back_to_main" }]); 

                await bot.editMessageText(`Оберіть пісню для завантаження (Сторінка ${page + 1} з ${totalPages}):`, { 
                    chat_id: chatId, 
                    message_id: messageId, 
                    reply_markup: { inline_keyboard: keyboard } 
                });
            }

            if (query.data.startsWith('buy_')) {
                const trackId = query.data.replace('buy_', '');
                await sendBotInvoice(chatId, trackId, messageId);
            }

        } catch (error) {
            console.error(`❌ Помилка обробки кнопки:`, error.message);
        }
    });

    bot.on('message', async (msg) => {
        if (msg.reply_to_message && msg.reply_to_message.text && msg.reply_to_message.text.includes("Напишіть вашу історію")) {
            const userHistory = msg.text;
            const userName = msg.from.first_name || "Користувач";
            const userHandle = msg.from.username ? `@${msg.from.username}` : "Немає юзернейму";

            await bot.sendMessage(ADMIN_ID, `📩 <b>Нова історія для «Об'єднаних голосів»!</b>\nВід: ${userName} (${userHandle})\n\n${userHistory}`, { parse_mode: 'HTML' });
            bot.sendMessage(msg.chat.id, "Дякую, що поділилися! Ваша історія отримана. Разом ми сильніші. 💙");
            return;
        }

        const asked = msg.reply_to_message?.text || '';
        const flow = asked.includes("Щоб записатися на ПРИЙОМ до лікаря") ? 'appt' : asked.includes("Щоб записатися на онлайн-консультацію") ? 'consult' : null;
        if (flow) return askBotCode(msg.chat.id, msg.text, flow);
        if (botPending.has(msg.chat.id) && /^\s*\d{6}\s*$/.test(msg.text || '')) await takeBotCode(msg.chat.id, msg.text);
    });

    async function sendBotInvoice(chatId, trackId, messageId = null) {
        const track = globalMusicList.find(t => t.fullId === trackId);
        if (!track) return bot.sendMessage(chatId, "❌ Трек не знайдено.");

        try {
            const monoRes = await axios.post('https://api.monobank.ua/api/merchant/invoice/create', {
                amount: BOT_PRICE, ccy: 980,
                merchantPaymInfo: { destination: `Трек: ${track.name}`, reference: `tg_${chatId}_${track.fullId}` },
                webHookUrl: "https://andreygerc11-music-site.onrender.com/api/webhook"
            }, { headers: { 'X-Token': MONO_TOKEN } });

            const text = `Ви обрали: <b>${track.name}</b>\n\n✅ Після оплати бот МИТТЄВО надішле вам аудіофайл прямо сюди.`;
            const opts = { 
                parse_mode: "HTML", 
                reply_markup: { 
                    inline_keyboard: [
                        [{ text: "💳 Оплатити 37,36 грн", url: monoRes.data.pageUrl }],
                        [{ text: "⬅️ Назад до списку", callback_data: "show_menu" }]
                    ] 
                } 
            };

            if (messageId) bot.editMessageText(text, { chat_id: chatId, message_id: messageId, ...opts });
            else bot.sendMessage(chatId, text, opts);
        } catch (e) { bot.sendMessage(chatId, "❌ Помилка сервісу оплати."); }
    }
}

async function sendTelegramMessage(text) {
    if (!TELEGRAM_CHAT_ID) return;
    try {
        if (bot) {
            await bot.sendMessage(TELEGRAM_CHAT_ID, text, { parse_mode: 'HTML' });
        } else if (BOT_TOKEN) {
            await axios.post(`https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`, { chat_id: TELEGRAM_CHAT_ID, text: text, parse_mode: 'HTML' });
        }
    } catch (e) {}
}

// Контактна форма сайту → лист адміну (Resend) + повідомлення в Telegram адміну.
app.post('/api/contact', contactLimiter, async (req, res) => {
    try {
        const { name, email, message, consent } = req.body;
        if (consent !== true) return res.status(400).json({ error: 'Підтвердьте згоду на обробку звернення.' });
        if (![name,email,message].every(v => typeof v === 'string' && v.trim()) || name.length > 120 || /[\r\n]/.test(name) || email.length > 254 || !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(email) || message.length > 3000) return res.status(400).json({error:'Перевірте ім’я, адресу пошти й текст звернення.'});
        const clean = s => s.trim().replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
        const n = clean(name), e = clean(email), m = clean(message);
        const html = `<h3>Нове повідомлення з сайту (сторінка «Контакти»)</h3>
            <p><b>Ім'я:</b> ${n}</p><p><b>Email:</b> ${e}</p>
            <p><b>Повідомлення:</b></p><p>${m.replace(/\n/g, '<br>')}</p>`;
        const delivered = await sendEmail('andriyherts@gmail.com', 'Звернення із сайту «Надія»', html + '<p>Згода на обробку звернення · ' + new Date().toISOString() + '</p>');
        if (!delivered) return res.status(503).json({ error: 'Не вдалося надіслати. Зателефонуйте або напишіть на пошту центру.' });
        res.json({ success: true });
    } catch { res.status(503).json({ error: 'Повторіть спробу пізніше.' }); }
});

async function syncUsersFromGitHub() {
    if (!GITHUB_TOKEN || !GITHUB_REPO) return;
    try {
        const res = await axios.get(`https://api.github.com/repos/${GITHUB_REPO}/contents/users.json`, { 
            headers: { 'Authorization': `token ${GITHUB_TOKEN}` } 
        });
        usersDB = JSON.parse(Buffer.from(res.data.content, 'base64').toString('utf8'));
        if (!Array.isArray(usersDB)) throw new Error();
        usersSha = res.data.sha;
        usersReady = true;
        console.log(`👤 Завантажено ${usersDB.length} користувачів з GitHub`);
    } catch (e) { 
        usersDB = []; usersReady = e.response?.status === 404;
    }
}

async function saveUsersToGitHub() {
    if (!usersReady || !GITHUB_TOKEN || !GITHUB_REPO) return false;
    try {
        const url = `https://api.github.com/repos/${GITHUB_REPO}/contents/users.json`;
        const sha = usersSha;
        const contentEncoded = Buffer.from(JSON.stringify(usersDB, null, 2), 'utf8').toString('base64');
        const res = await axios.put(url, { 
            message: `Оновлення бази користувачів`, 
            content: contentEncoded, 
            sha: sha || undefined 
        }, { headers: { 'Authorization': `token ${GITHUB_TOKEN}` } });
        usersSha = res.data.content.sha;
        return true;
    } catch { return false; }
}

// ==========================================
// 2В. ВІДГУКИ ПАЦІЄНТІВ (публічний репозиторій — це не медичні дані)
// ==========================================
async function syncReviewsFromGitHub() {
    if (!GITHUB_TOKEN || !GITHUB_REPO) return;
    try {
        const res = await axios.get(`https://api.github.com/repos/${GITHUB_REPO}/contents/reviews.json`, {
            headers: { 'Authorization': `token ${GITHUB_TOKEN}` }
        });
        siteReviews = JSON.parse(Buffer.from(res.data.content, 'base64').toString('utf8'));
        reviewsSha = res.data.sha;
        console.log(`⭐ Завантажено ${siteReviews.length} відгуків з GitHub`);
    } catch (e) {
        siteReviews = [];
    }
}

async function saveReviewsToGitHub() {
    if (!GITHUB_TOKEN || !GITHUB_REPO) return;
    try {
        const url = `https://api.github.com/repos/${GITHUB_REPO}/contents/reviews.json`;
        let sha = reviewsSha;
        if (!sha) {
            try {
                const getRes = await axios.get(url, { headers: { 'Authorization': `token ${GITHUB_TOKEN}` } });
                sha = getRes.data.sha;
            } catch (e) {}
        }
        const contentEncoded = Buffer.from(JSON.stringify(siteReviews, null, 2), 'utf8').toString('base64');
        const res = await axios.put(url, {
            message: `Оновлення відгуків`,
            content: contentEncoded,
            sha: sha || undefined
        }, { headers: { 'Authorization': `token ${GITHUB_TOKEN}` } });
        reviewsSha = res.data.content.sha;
    } catch (e) { }
}

async function syncSiteContentFromGitHub() {
    if (!GITHUB_TOKEN || !GITHUB_REPO) return;
    try {
        const res = await axios.get(`https://api.github.com/repos/${GITHUB_REPO}/contents/site_content.json`, {
            headers: { 'Authorization': `token ${GITHUB_TOKEN}` }
        });
        siteContent = JSON.parse(Buffer.from(res.data.content, 'base64').toString('utf8'));
        siteContentSha = res.data.sha;
        siteContentReady = true;
        console.log(`📝 Завантажено контент сайту: ${Object.keys(siteContent).length} полів`);
    } catch (e) {
        if (!(e.response && e.response.status === 404)) { console.error('❌ Контент сайту не завантажився, повтор за 30 с'); setTimeout(syncSiteContentFromGitHub, 30000); }
        else { siteContent = {}; siteContentSha = ''; siteContentReady = true; }
    }
}

let savingSite = false;
async function saveSiteContentToGitHub(next) {
    const url = 'https://api.github.com/repos/' + GITHUB_REPO + '/contents/site_content.json';
    const content = Buffer.from(JSON.stringify(next, null, 2)).toString('base64');
    const response = await axios.put(url, {
        message: 'Оновлення контенту сайту', content, sha: siteContentSha || undefined
    }, { timeout: 25000, headers: { Authorization: 'token ' + GITHUB_TOKEN } });
    siteContentSha = response.data.content.sha;
    siteContent = next;
}

let calendarBusy = false, calendarGeneration = 0, calendarReady = false, lastCalendar = '[]';
async function syncAppointmentsFromGitHub() {
    if (!GITHUB_TOKEN || !PATIENTS_REPO || calendarBusy) return false;
    const generation = calendarGeneration;
    try {
        const res = await axios.get('https://api.github.com/repos/' + PATIENTS_REPO + '/contents/appointments.json', {
            timeout:15000, headers:{Authorization:'token ' + GITHUB_TOKEN}
        });
        const data = JSON.parse(Buffer.from(res.data.content,'base64').toString('utf8'));
        if (!Array.isArray(data) || generation !== calendarGeneration || calendarBusy) return false;
        appointments = data;
        lastCalendar = JSON.stringify(data);
        appointmentsSha = res.data.sha;
        calendarReady = true;
        return true;
    } catch (err) {
        if (err.response?.status === 404 && !appointmentsSha && generation === calendarGeneration && !calendarBusy) {
            calendarReady = true;
            return true;
        }
        return false;
    }
}

async function saveAppointmentsToGitHub() {
    if (!calendarReady || calendarBusy) return false;
    calendarBusy = true;
    calendarGeneration++;
    const snapshot = JSON.stringify(appointments);
    try {
        const url = 'https://api.github.com/repos/' + PATIENTS_REPO + '/contents/appointments.json';
        const res = await axios.put(url, {
            message:'Оновлення записів на прийом',content:Buffer.from(snapshot).toString('base64'),sha:appointmentsSha || undefined
        }, {timeout:20000,headers:{Authorization:'token ' + GITHUB_TOKEN}});
        appointmentsSha = res.data.content.sha;
        lastCalendar = snapshot;
        return true;
    } catch {
        appointments = JSON.parse(lastCalendar);
        return false;
    } finally { calendarBusy = false; }
}

const CONSULTATION_PRICE_UAH = 400;

function patientFileKey(email) {
    return crypto.createHash('sha256').update(String(email).trim().toLowerCase()).digest('hex');
}

async function getPatientRecord(email) {
    if (!GITHUB_TOKEN || !PATIENTS_REPO || !email) return null;
    const key = patientFileKey(email);
    try {
        const res = await axios.get(`https://api.github.com/repos/${PATIENTS_REPO}/contents/patients/${key}.json`, {
            headers: { 'Authorization': `token ${GITHUB_TOKEN}` }
        });
        const record = JSON.parse(Buffer.from(res.data.content, 'base64').toString('utf8'));
        record._sha = res.data.sha;
        return record;
    } catch (e) {
        return null; // картки ще немає — пацієнт ще не заповнював профіль
    }
}

async function getPatientRecordByKey(key) {
    if (!GITHUB_TOKEN || !PATIENTS_REPO || !key) return null;
    try {
        const res = await axios.get(`https://api.github.com/repos/${PATIENTS_REPO}/contents/patients/${key}.json`, {
            headers: { 'Authorization': `token ${GITHUB_TOKEN}` }
        });
        const record = JSON.parse(Buffer.from(res.data.content, 'base64').toString('utf8'));
        record._sha = res.data.sha;
        return record;
    } catch (e) {
        return null;
    }
}

async function savePatientRecord(email, record) {
    if (!GITHUB_TOKEN || !PATIENTS_REPO || !email) return false;
    const key = patientFileKey(email);
    const url = `https://api.github.com/repos/${PATIENTS_REPO}/contents/patients/${key}.json`;
    try {
        const sha = record._sha;
        const toSave = { ...record };
        delete toSave._sha;
        const contentEncoded = Buffer.from(JSON.stringify(toSave, null, 2), 'utf8').toString('base64');
        const res = await axios.put(url, {
            message: `Оновлення картки пацієнта`,
            content: contentEncoded,
            sha: sha || undefined
        }, { headers: { 'Authorization': `token ${GITHUB_TOKEN}` } });
        return res.data.content.sha;
    } catch (e) {
        return false;
    }
}

function patientScope(auth,req) {
    if (auth.isAdmin) return null;
    const emails = appointments.filter(a => a.doctorLogin === auth.login && a.status !== 'cancelled').map(a => a.patientEmail);
    return new Set([...emails,...(req.consultPatients || [])].filter(Boolean).map(patientFileKey));
}

async function listPatientSummaries(scope) {
    if (!GITHUB_TOKEN || !PATIENTS_REPO) return [];
    try {
        const listRes = await axios.get(`https://api.github.com/repos/${PATIENTS_REPO}/contents/patients`, {
            headers: { 'Authorization': `token ${GITHUB_TOKEN}` }
        });
        const files = (listRes.data || []).filter(f => f.name.endsWith('.json') && (!scope || scope.has(f.name.slice(0,-5))));
        const records = await Promise.all(files.map(async f => {
            try {
                const key = f.name.replace(/\.json$/, '');
                const record = await getPatientRecordByKey(key);
                if (!record) return null;
                const consultations = record.consultations || [];
                return {
                    key,
                    email: record.email || '',
                    fullName: record.fullName || '',
                    phone: record.phone || '',
                    consultationsCount: consultations.length,
                    lastConsultationDate: consultations.length ? consultations[consultations.length - 1].createdAt : null
                };
            } catch (e) { return null; }
        }));
        return records.filter(Boolean);
    } catch (e) {
        return [];
    }
}

// ==========================================
// 3. БЕЗПЕКА ТА ЛІМІТИ GEMINI API
// ==========================================

function sanitizeUser(user) {
    if (!user) return user;
    const { password, sessionVersion, paidInvoices, ...safeUser } = user;
    return safeUser;
}

app.post('/api/auth/user', (req, res) => res.status(410).json({ error: 'Увійдіть через сторінку входу' }));

const aiLimiter = rateLimit({
    windowMs: 24 * 60 * 60 * 1000, max: 20, standardHeaders: true, legacyHeaders: false,
    keyGenerator: (req) => req.userEmail || ipKeyGenerator(req.headers['cf-connecting-ip'] || req.ip),
    message: { error: 'Денний ліміт вичерпано. Спробуйте завтра.' }
});

app.post('/api/gemini/text', aiLimiter, async (req, res) => {
    const { email, payload, isStoryboard } = req.body;
    
    if (!GEMINI_API_KEY) return res.status(500).json({ error: "Немає GEMINI_API_KEY" });
    if (!email) return res.status(400).json({ error: "Авторизація обов'язкова" });

    let user = usersDB.find(u => u.email === email);
    if (!user) return res.status(403).json({ error: "Користувача не знайдено" });

    if (isStoryboard) {
        if (user.clips_left <= 0) {
            return res.status(403).json({ error: "Ліміт вичерпано", code: "NO_TOKENS" });
        }
        user.clips_left -= 1;
        await saveUsersToGitHub();
    }

    try {
        const response = await axios.post(
            `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${GEMINI_API_KEY}`,
            payload,
            { headers: { 'Content-Type': 'application/json' } }
        );
        res.json(response.data);
    } catch (error) {
        if (isStoryboard) {
            user.clips_left += 1;
            await saveUsersToGitHub();
        }
        res.status(500).json({ error: "Помилка генерації через ШІ" });
    }
});

app.post('/api/gemini/image', aiLimiter, async (req, res) => {
    const { email, payload } = req.body;
    
    if (!GEMINI_API_KEY) return res.status(500).json({ error: "Немає GEMINI_API_KEY" });
    if (!email) return res.status(400).json({ error: "Авторизація обов'язкова" });

    let user = usersDB.find(u => u.email === email);
    if (!user) return res.status(403).json({ error: "Користувача не знайдено" });

    const promptText = Array.isArray(payload.instances) ? payload.instances[0].prompt : payload.instances.prompt;
    const aspect = payload.parameters?.aspectRatio || "1:1";
    
    const geminiPayload = {
        contents: [{ parts: [{ text: promptText }] }],
        generationConfig: {
            responseModalities: ["IMAGE"], 
            imageConfig: { aspectRatio: aspect }
        }
    };

    try {
        const response = await axios.post(
            `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-flash-image-preview:generateContent?key=${GEMINI_API_KEY}`,
            geminiPayload,
            { headers: { 'Content-Type': 'application/json' } }
        );
        const base64Image = response.data.candidates[0].content.parts[0].inlineData.data;
        res.json({ predictions: [{ bytesBase64Encoded: base64Image }] });
    } catch (error) {
        res.status(503).json({ error: "ШІ перевантажений" });
    }
});

// ==========================================
// 4. СИСТЕМА КОРИСТУВАЧІВ ТА АВТОРИЗАЦІЯ (ЧЕРЕЗ GITHUB)
// ==========================================

let accountQueue = Promise.resolve();
function queueUsers(job) {
    const result = accountQueue.then(job);
    accountQueue = result.catch(() => false);
    return result;
}
function addAccount(user) {
    return queueUsers(async () => {
        if (!usersReady || findUser(user.email)) return false;
        usersDB.push(user);
        if (await saveUsersToGitHub()) return true;
        usersDB = usersDB.filter(u => u !== user);
        return false;
    });
}
async function saveUserChange(user, change) {
    const before = { ...user };
    change(user);
    if (await saveUsersToGitHub()) return true;
    for (const k of Object.keys(user)) if (!(k in before)) delete user[k];
    Object.assign(user, before);
    return false;
}

async function readCard(email) {
    if (!GITHUB_TOKEN || !PATIENTS_REPO) return null;
    try {
        const res = await axios.get(`https://api.github.com/repos/${PATIENTS_REPO}/contents/patients/${patientFileKey(email)}.json`, { headers: { 'Authorization': `token ${GITHUB_TOKEN}` } });
        return JSON.parse(Buffer.from(res.data.content, 'base64').toString('utf8'));
    } catch (e) {
        if (e.response?.status === 404) return null;
        throw e;
    }
}
const clinicWrote = card => !!card && (!card.self || (card.consultations || []).some(c => c.doctorName || c.notes || c.prescription));
async function knownPatient(email) {
    if (await readCard(email)) return true;
    if (GITHUB_TOKEN && PATIENTS_REPO && !(await syncAppointmentsFromGitHub())) throw new Error('calendar');
    return appointments.some(a => normEmail(a.patientEmail) === email);
}
const KNOWN_MAIL = 'Ця пошта вже є в нашій базі. Увійдіть через Google або зателефонуйте нам.';
function confirmOwner(user, name) {
    return queueUsers(() => saveUserChange(user, u => {
        if (u.password) {
            delete u.password;
            u.sessionVersion = (u.sessionVersion || 0) + 1;
            if (name) u.name = name;
        }
        u.emailVerified = true;
    }));
}

app.post('/api/register', authRateLimiter, async (req, res) => {
    try {
        const { email, password, name, fullName, birthDate, phone, website, elapsedMs, human } = req.body;

        // --- Захист від ботів/спаму ---
        if (website) return res.json({ error: "Реєстрацію відхилено." });                    // honeypot заповнений = бот
        if (human !== true) return res.json({ error: "Підтвердіть, що ви не робот." });        // чекбокс «я не робот»
        if (req.body.terms !== true) return res.status(400).json({error:'Підтвердьте ознайомлення з умовами та політикою конфіденційності.'});
        if (typeof elapsedMs === 'number' && elapsedMs < 2500) {                                // форму заповнено миттєво = бот
            return res.json({ error: "Занадто швидко. Заповніть форму й спробуйте ще раз." });
        }

        // --- Валідація ---
        const em = String(email || '').trim().toLowerCase();
        const displayName = String(fullName || name || '').trim();
        if (!em || !password || !displayName) return res.json({ error: "Заповніть ПІБ, email і пароль." });
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(em)) return res.json({ error: "Некоректний email." });
        if (typeof password !== 'string' || password.length < 10 || Buffer.byteLength(password) > 72 || em.length > 254) return res.status(400).json({error:'Перевірте пошту й пароль (від 10 символів до 72 байтів).'});
        if (phone && !/^[+()\d\s-]{7,20}$/.test(String(phone))) return res.json({ error: "Некоректний номер телефону." });
        if (birthDate && !/^\d{4}-\d{2}-\d{2}$/.test(String(birthDate))) return res.json({ error: "Некоректна дата народження." });
        if (usersDB.find(u => (u.email || '').toLowerCase() === em)) {
            return res.json({ error: "Користувач з таким email вже існує" });
        }
        if (!mailReady() && await knownPatient(em)) return res.json({ error: KNOWN_MAIL });

        // Публічний users.json тримаємо мінімальним (без телефону/дати — це PII).
        const hashedPassword = await bcrypt.hash(password, 10);
        const newUser = { email: em, termsVersion: req.body.terms === true ? '2026-12-21' : undefined, password: hashedPassword, emailVerified: false, name: displayName.slice(0, 150), status: "free", clips_left: 1, createdAt: new Date().toISOString() };
        if (!(await addAccount(newUser))) return res.status(503).json({error:'Обліковий запис не збережено. Спробуйте пізніше.'});

        // ПІБ/телефон/дату народження зберігаємо у ПРИВАТНІЙ медкартці (не в публічному репо).
        try {
            if (!(await getPatientRecord(em))) await savePatientRecord(em, { email: em, fullName: displayName.slice(0, 150), phone: String(phone || '').trim().slice(0, 20), birthDate: String(birthDate || '').slice(0, 10), medicalHistory: '', consultations: [], self: true });
        } catch (e) { /* профіль можна дозаповнити пізніше в кабінеті */ }

        if (mailReady()) {
            sendCode('verify', em, true);
            return res.json({ success: true, confirm: true, user: sanitizeUser(newUser) });
        }

        res.json({ success: true, user: sanitizeUser(newUser), token: signUser(newUser.email) });
    } catch (e) { res.status(500).json({ error: 'Операція не вдалася. Повторіть спробу пізніше.' }); }
});

// Універсальний вхід: лікар / адмін / пацієнт. Повертає role для маршрутизації.
app.post('/api/login', authRateLimiter, async (req, res) => {
    res.locals.authOk = false;
    try {
        const { email, password } = req.body; // "email" — це або логін лікаря, або email пацієнта
        if (typeof email !== 'string' || typeof password !== 'string' || !password || email.length > 254 || password.length > 1024) return res.status(400).json({error:'Перевірте дані входу.'});
        const id = email.trim();

        // 1) Лікар або адміністратор (логіни з DOCTORS_JSON / administration@dev.com)
        const dAuth = getDoctorAuth(id, password);
        if (dAuth) {
            res.locals.authOk = true;
            return res.json({ success: true, role: dAuth.isAdmin ? 'admin' : 'doctor', doctorName: dAuth.name, login: id, staffToken: signStaff(id) });
        }

        // 2) Пацієнт (email + пароль)
        const user = usersDB.find(u => (u.email || '').toLowerCase() === id.toLowerCase());
        const passwordMatches = user && user.password && await bcrypt.compare(password || '', user.password);
        if (passwordMatches) {
            res.locals.authOk = true;
            if (user.emailVerified === false) {
                if (mailReady()) {
                    sendCode('verify', normEmail(user.email), true);
                    return res.json({ success: false, confirm: true, email: user.email, error: 'Підтвердіть пошту: ми надіслали на неї код.' });
                }
                if (clinicWrote(await readCard(user.email))) return res.json({ blocked: true, error: KNOWN_MAIL });
            }
            return res.json({ success: true, role: 'patient', user: sanitizeUser(user), token: signUser(user.email) });
        }

        res.json({ error: "Невірний логін або пароль" });
    } catch (e) { res.status(500).json({ error: 'Операція не вдалася. Повторіть спробу пізніше.' }); }
});

const GOOGLE_SIGNIN_CLIENT = process.env.GOOGLE_SIGNIN_CLIENT || '724333690730-kjj7rl1tn72vq452flbdhb1ngq3q7dqd.apps.googleusercontent.com';
app.post('/api/social-auth', authRateLimiter, async (req, res) => {
    try {
        const trusted = await isNadiyaServer(req);
        const cred = String((req.body && req.body.credential) || '');
        if (trusted) {
            const email = String(req.body.email || '').trim(), name = req.body.name;
            if (!email) return res.status(400).json({ error: "Email обов'язковий" });
            let user = findUser(email);
            if (!user && req.body.terms !== true) return res.status(400).json({error:'Підтвердьте умови реєстрації.'});
            if (!user) { user = { email, name, createdAt:new Date().toISOString(), termsVersion:req.body.terms === true ? '2026-12-21' : undefined, emailVerified: true, status: "free", clips_left: 1 }; if (!(await addAccount(user))) return res.status(503).json({error:'Не вдалося зберегти обліковий запис.'}); }
            const takeover = user.emailVerified === false;
            if (takeover && !(await confirmOwner(user, String(name || '').slice(0, 150)))) return res.status(503).json({error:'Не вдалося зберегти обліковий запис.'});
            return res.json({ success: true, takeover, user: sanitizeUser(user) });
        }
        if (!cred) return res.status(400).json({ error: 'Оновіть сторінку й спробуйте ще раз' });
        let g;
        try { g = (await axios.get('https://oauth2.googleapis.com/tokeninfo', { params: { id_token: cred }, timeout: 10000 })).data; } catch (e) { return res.status(401).json({ error: 'Гугл не підтвердив вхід' }); }
        if (g.aud !== GOOGLE_SIGNIN_CLIENT || !(g.email_verified === true || g.email_verified === 'true') || !g.email) return res.status(401).json({ error: 'Гугл не підтвердив вхід' });
        const email = String(g.email).toLowerCase(), name = String(g.name || '').slice(0, 150);
        let user = usersDB.find(u => (u.email || '').toLowerCase() === email);
        if (!user) {
            if (req.body.terms !== true) return res.status(400).json({error:'Для першого входу відкрийте реєстрацію та підтвердьте умови.'});
            user = { email, name, termsVersion:'2026-12-21', createdAt:new Date().toISOString(), emailVerified: true, status: "free", clips_left: 1 };
            if (!(await addAccount(user))) return res.status(503).json({error:'Не вдалося зберегти обліковий запис.'});
        } else if (user.emailVerified !== true && !(await confirmOwner(user, name))) {
            return res.status(503).json({error:'Не вдалося зберегти обліковий запис.'});
        }
        res.json({ success: true, user: sanitizeUser(user), token: signUser(user.email) });
    } catch (e) { res.status(500).json({ error: 'Операція не вдалася. Повторіть спробу пізніше.' }); }
});

app.post('/api/logout-all', authRateLimiter, async (req, res) => {
    const email = readUser(req);
    const user = email && findUser(email);
    if (!user) return res.status(401).json({ error: 'Сесія закінчилась — увійдіть знову', relogin: true });
    if (!(await queueUsers(() => saveUserChange(user, u => { u.sessionVersion = (u.sessionVersion || 0) + 1; })))) return res.status(503).json({ error: 'Повторіть спробу пізніше.' });
    res.json({ success: true });
});

const ipLimiter = (max) => rateLimit({
    windowMs: 15 * 60 * 1000, max, standardHeaders: true, legacyHeaders: false,
    keyGenerator: (req) => ipKeyGenerator(req.headers['cf-connecting-ip'] || req.ip),
    skip: isNadiyaServer,
    message: { error: 'Забагато спроб. Спробуйте пізніше.' }
});
const BAD_MAIL = { error: 'Некоректна пошта.' };
const NO_MAIL = { error: 'Надсилання листів зараз не працює. Напишіть нам — допоможемо відновити доступ.', contact: true };
const SENT = { success: true, message: 'Якщо така пошта зареєстрована, ми надіслали на неї код. Немає листа за кілька хвилин — перевірте «Спам» або напишіть нам.' };
const validMail = email => email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
const codeRequest = (purpose, wanted) => (req, res) => {
    const email = normEmail(req.body.email);
    if (!validMail(email)) return res.status(400).json(BAD_MAIL);
    if (!mailReady()) return res.status(400).json(NO_MAIL);
    const user = findUser(email);
    sendCode(purpose, email, !!user && wanted(user));
    res.json(SENT);
};
app.post('/api/password/code', ipLimiter(10), codeRequest('reset', () => true));
app.post('/api/email/code', ipLimiter(10), codeRequest('verify', u => u.emailVerified === false));
const WRONG_CODE = { error: 'Невірний або прострочений код.' };
app.post('/api/email/verify', ipLimiter(20), async (req, res) => {
    try {
        const email = normEmail(req.body.email), key = 'verify|' + email;
        const entry = takeCode(key, req.body.code), user = entry && findUser(email);
        if (!user) return res.status(400).json(WRONG_CODE);
        if (!(await queueUsers(() => saveUserChange(user, u => { u.emailVerified = true; })))) { codes.set(key, entry); return res.status(503).json({ error: 'Повторіть спробу пізніше.' }); }
        res.json({ success: true, user: sanitizeUser(user), token: signUser(user.email) });
    } catch (e) { res.status(500).json({ error: 'Операція не вдалася. Повторіть спробу пізніше.' }); }
});
app.post('/api/password/reset', ipLimiter(20), async (req, res) => {
    try {
        const email = normEmail(req.body.email), { code, password } = req.body;
        if (typeof password !== 'string' || password.length < 10 || Buffer.byteLength(password) > 72) return res.status(400).json({ error: 'Пароль має містити від 10 символів до 72 байтів.' });
        const key = 'reset|' + email;
        const entry = takeCode(key, code), user = entry && findUser(email);
        if (!user) return res.status(400).json(WRONG_CODE);
        const hash = await bcrypt.hash(password, 10);
        const saved = await queueUsers(() => saveUserChange(user, u => {
            u.password = hash;
            u.emailVerified = true;
            u.sessionVersion = (u.sessionVersion || 0) + 1;
        }));
        if (!saved) { codes.set(key, entry); return res.status(503).json({ error: 'Пароль не збережено. Спробуйте ще раз.' }); }
        res.json({ success: true, user: sanitizeUser(user), token: signUser(user.email) });
    } catch (e) { res.status(500).json({ error: 'Операція не вдалася. Повторіть спробу пізніше.' }); }
});

// ==========================================
// 5. МУЗИКА З GOOGLE DRIVE ТА ОПЛАТИ
// ==========================================
async function fetchMusicFromDrive() {
    try {
        if (!GOOGLE_API_KEY) return [];
        let files = [];
        let pageToken;
        do {
            const res = await axios.get('https://www.googleapis.com/drive/v3/files', {
                params: {
                    q: `'${FULL_FOLDER_ID}' in parents and trashed=false`,
                    fields: 'nextPageToken, files(id,name,createdTime)',
                    pageSize: 1000,
                    pageToken,
                    key: GOOGLE_API_KEY
                }
            });
            files = files.concat(res.data.files || []);
            pageToken = res.data.nextPageToken;
        } while (pageToken);

        globalMusicList = files.map(f => {
            const cleanName = f.name.replace(/\.[^/.]+$/, "").trim();
            return { name: cleanName, fullId: f.id, date: f.createdTime };
        });
        return globalMusicList;
    } catch (error) { return globalMusicList; }
}

app.get('/api/music', async (req, res) => {
    const list = await fetchMusicFromDrive();
    res.json(list);
});

app.get('/api/stream/:fileId', async (req, res) => {
    try {
        if (!/^[\w-]{10,80}$/.test(req.params.fileId)) return res.status(404).end();
        if (!globalMusicList.some(m => m.fullId === req.params.fileId)) await fetchMusicFromDrive();
        if (!globalMusicList.some(m => m.fullId === req.params.fileId)) return res.status(404).end();
        // Проксіюємо Range-заголовок до Google Drive, щоб браузер міг
        // коректно перемотувати та буферизувати потік.
        const headers = {};
        if (req.headers.range) headers.Range = req.headers.range;

        // Пріоритет — сервісний акаунт (оминає публічну квоту завантажень).
        // Якщо його нема — запасний варіант через API-ключ.
        const saToken = await getSaToken();
        let driveUrl;
        if (saToken) {
            driveUrl = `https://www.googleapis.com/drive/v3/files/${req.params.fileId}?alt=media`;
            headers.Authorization = `Bearer ${saToken}`;
        } else {
            if (!GOOGLE_API_KEY) throw new Error("Немає GOOGLE_API_KEY");
            driveUrl = `https://www.googleapis.com/drive/v3/files/${req.params.fileId}?alt=media&key=${GOOGLE_API_KEY}`;
        }

        const response = await axios({
            method: 'get',
            url: driveUrl,
            responseType: 'stream',
            headers,
            validateStatus: s => s === 200 || s === 206
        });

        res.status(response.status);
        res.setHeader('Content-Type', 'audio/mpeg');
        res.setHeader('Accept-Ranges', 'bytes');
        if (response.headers['content-range']) res.setHeader('Content-Range', response.headers['content-range']);
        if (response.headers['content-length']) res.setHeader('Content-Length', response.headers['content-length']);

        response.data.pipe(res);
    } catch (error) {
        const gstatus = error.response ? error.response.status : '-';
        console.error(`❌ /api/stream ${req.params.fileId} | Google статус: ${gstatus} | ${error.message}`);
        res.status(500).send("Помилка відтворення");
    }
});

const trackOrders = new Map();
app.post('/api/pay', ipLimiter(20), async (req, res) => {
    try {
        const songId = String(req.body.songId || ''), songName = String(req.body.songName || '').slice(0, 150);
        if (!/^[\w-]{10,80}$/.test(songId) || /^(tg_|consult_)/.test(songId)) return res.status(400).json({ error: "Помилка оплати" });
        if (!MONO_TOKEN) return res.status(503).json({ error: "Оплата тимчасово недоступна" });
        const order = crypto.randomBytes(18).toString('base64url');
        const monoRes = await axios.post('https://api.monobank.ua/api/merchant/invoice/create', {
            amount: 3736, ccy: 980, merchantPaymInfo: { destination: `Трек: ${songName}`, reference: songId },
            redirectUrl: "https://nadiya.pp.ua/success?o=" + order, webHookUrl: "https://andreygerc11-music-site.onrender.com/api/webhook"
        }, { headers: { 'X-Token': MONO_TOKEN } });
        for (const [k, v] of trackOrders) if (v.until < Date.now() || trackOrders.size > 5000) trackOrders.delete(k); else break;
        trackOrders.set(order, { invoiceId: monoRes.data.invoiceId, songId, songName, until: Date.now() + 48 * 36e5 });
        res.json({ url: monoRes.data.pageUrl });
    } catch (error) { res.status(500).json({ error: "Помилка оплати" }); }
});

app.get('/api/pay/order/:order', ipLimiter(120), async (req, res) => {
    const o = trackOrders.get(req.params.order);
    if (!o || o.until < Date.now()) return res.status(404).json({ error: 'Замовлення не знайдено' });
    try {
        if (!o.paid) {
            const r = await axios.get('https://api.monobank.ua/api/merchant/invoice/status', { params: { invoiceId: o.invoiceId }, headers: { 'X-Token': MONO_TOKEN }, timeout: 15000 });
            if (r.data.status !== 'success') return res.json({ paid: false, status: r.data.status });
            o.paid = true;
        }
        res.json({ paid: true, file: o.songId, name: o.songName });
    } catch (e) { res.status(503).json({ error: 'Повторіть спробу' }); }
});

app.post('/api/pay-subscription', ipLimiter(10), async (req, res) => {
    try {
        const email = normEmail(req.body.email);
        if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: "Некоректна пошта" });
        if (!MONO_TOKEN) return res.json({ url: "https://send.monobank.ua/" });
        const monoRes = await axios.post('https://api.monobank.ua/api/merchant/invoice/create', {
            amount: 34900, 
            ccy: 980, 
            merchantPaymInfo: { destination: "Пакет PRO: 10 Генерацій Кліпу", reference: email },
            redirectUrl: "https://nadiya.pp.ua/success", 
            webHookUrl: "https://andreygerc11-music-site.onrender.com/api/webhook"
        }, { headers: { 'X-Token': MONO_TOKEN } });
        res.json({ url: monoRes.data.pageUrl });
    } catch (error) { res.status(500).json({ error: "Помилка оплати пакету" }); }
});

let cachedMonoPubKey = null;
async function getMonoPubKey() {
    if (cachedMonoPubKey) return cachedMonoPubKey;
    const res = await axios.get('https://api.monobank.ua/api/merchant/pubkey', { headers: { 'X-Token': MONO_TOKEN } });
    cachedMonoPubKey = Buffer.from(res.data.key, 'base64');
    return cachedMonoPubKey;
}

async function isValidMonoSignature(req) {
    const signature = req.headers['x-sign'];
    if (!signature || !req.rawBody) return false;
    try {
        const pubKey = await getMonoPubKey();
        const verifier = crypto.createVerify('SHA256');
        verifier.update(req.rawBody);
        verifier.end();
        return verifier.verify(pubKey, signature, 'base64');
    } catch (e) {
        console.error('❌ Помилка перевірки підпису вебхука Monobank:', e.message);
        return false;
    }
}

function claimInvoice(invoiceId) {
    return queueUsers(async () => {
        if (!GITHUB_TOKEN || !GITHUB_REPO) return 'fail';
        const url = `https://api.github.com/repos/${GITHUB_REPO}/contents/payments.json`;
        const headers = { 'Authorization': `token ${GITHUB_TOKEN}` };
        let paid = [], sha;
        try {
            const res = await axios.get(url, { headers });
            paid = JSON.parse(Buffer.from(res.data.content, 'base64').toString('utf8'));
            sha = res.data.sha;
        } catch (e) { if (e.response?.status !== 404) return 'fail'; }
        if (paid.includes(invoiceId)) return 'repeat';
        try {
            await axios.put(url, { message: 'Оновлення списку оплат', content: Buffer.from(JSON.stringify([...paid, invoiceId]), 'utf8').toString('base64'), sha }, { headers });
            return 'ok';
        } catch (e) { return 'fail'; }
    });
}

app.post('/api/webhook', async (req, res) => {
    try {
        if (!MONO_TOKEN) return res.status(503).send('Payments disabled');
        if (!(await isValidMonoSignature(req))) {
            console.error('❌ Вебхук відхилено: невалідний підпис Monobank');
            return res.status(400).send('Invalid signature');
        }

        const { invoiceId, status, amount, ccy } = req.body;
        const reference = String(req.body.reference || '');
        if (status === 'success') {
            const expected = reference.startsWith('tg_') ? BOT_PRICE : reference.startsWith('consult_') ? CONSULTATION_PRICE_UAH * 100 : reference.includes('@') ? 34900 : null;
            if (expected !== null && (amount !== expected || ccy !== 980)) {
                console.error('❌ Вебхук: сума чи валюта не збігаються з очікуваною');
                await sendTelegramMessage(`⚠️ Оплата з неочікуваною сумою, нічого не нараховано. Рахунок: ${String(invoiceId).replace(/[^\w-]/g, '')}`);
                return res.status(200).send("OK");
            }
            if (expected === 34900) {
                if (!invoiceId || typeof invoiceId !== 'string') return res.status(400).send('No invoice');
                const result = await queueUsers(async () => {
                    if (!usersReady) return 'fail';
                    if (usersDB.some(u => u.paidInvoices?.includes(invoiceId))) return 'repeat';
                    let user = findUser(reference);
                    const created = !user;
                    if (created) { user = { email: normEmail(reference), clips_left: 0 }; usersDB.push(user); }
                    const saved = await saveUserChange(user, u => {
                        u.status = "premium";
                        u.clips_left = (u.clips_left || 0) + 10;
                        u.paidInvoices = [...(u.paidInvoices || []), invoiceId];
                    });
                    if (!saved && created) usersDB = usersDB.filter(u => u !== user);
                    return saved ? 'ok' : 'fail';
                });
                if (result === 'fail') return res.status(500).send("Error");
                if (result === 'repeat') return res.status(200).send("OK");
            }
            if (reference.startsWith('tg_')) {
                if (!invoiceId || typeof invoiceId !== 'string') return res.status(400).send('No invoice');
                const result = await claimInvoice(invoiceId);
                if (result === 'fail') return res.status(500).send("Error");
                if (result === 'repeat') return res.status(200).send("OK");
            }
            await sendTelegramMessage(`🔥 <b>Нова оплата!</b>\nРеференс: ${reference}`);

            if (reference && reference.startsWith('tg_') && bot) {
                const parts = reference.split('_');
                const tgChatId = parts[1];
                const tgTrackId = parts[2];
                const track = globalMusicList.find(t => t.fullId === tgTrackId) || { name: "Ваш трек" };

                try {
                    await bot.sendMessage(tgChatId, `🎉 <b>Оплата успішна!</b>\nЗавантажую файл <b>${track.name}</b>... Зачекайте пару секунд ⏳`, { parse_mode: "HTML" });

                    const fileStreamRes = await axios({ 
                        method: 'get', 
                        url: `https://www.googleapis.com/drive/v3/files/${tgTrackId}?alt=media&key=${GOOGLE_API_KEY}`, 
                        responseType: 'stream' 
                    });

                    await bot.sendAudio(tgChatId, fileStreamRes.data, {
                        caption: `💙 Дякую за підтримку!\nОсь ваш трек: <b>${track.name}</b>`,
                        parse_mode: "HTML",
                        title: track.name,
                        performer: "Андрій Герц (Golos Proty Raku)"
                    }, { filename: `${track.name}.mp3`, contentType: 'audio/mpeg' });

                } catch (audioErr) {
                    const fileUrl = `https://drive.google.com/uc?export=download&id=${tgTrackId}`;
                    const opts = { parse_mode: "HTML", reply_markup: { inline_keyboard: [[{ text: "⬇️ Скачати трек", url: fileUrl }]] } };
                    await bot.sendMessage(tgChatId, `🎉 <b>Дякую за підтримку!</b>\nОсь ваше посилання на файл: <b>${track.name}</b>`, opts);
                }
            } else if (reference && reference.startsWith('consult_')) {
                const match = reference.match(/^consult_([0-9a-f]{64})_(\d+)$/);
                if (match) {
                    const [, patientKey, consultationIdStr] = match;
                    const consultationId = Number(consultationIdStr);
                    const record = await getPatientRecordByKey(patientKey);
                    if (record) {
                        const consultation = (record.consultations || []).find(c => c.id === consultationId);
                        if (consultation && consultation.status === 'pending_payment') {
                            consultation.status = 'paid';
                            consultation.paidAt = new Date().toISOString();
                            await savePatientRecord(record.email, record);
                            await sendTelegramMessage(`📅 Оплачено онлайн-консультацію (${CONSULTATION_PRICE_UAH} грн)\nПацієнт: ${record.email}`);

                            // Якщо запис створено через бот — підтверджуємо оплату користувачу
                            // прямо в чаті бота (для запису з сайту telegramChatId === null).
                            if (consultation.telegramChatId && bot) {
                                try {
                                    await bot.sendMessage(consultation.telegramChatId,
                                        `🎉 <b>Оплату отримано! Дякуємо.</b>\n\nВаш запис на онлайн-консультацію з фізичної реабілітації підтверджено. Наш фахівець зв'яжеться з вами найближчим часом.\n\nІсторію консультацій, нотатки та призначення лікаря ви завжди знайдете в особистому кабінеті на сайті (вхід за email <b>${record.email}</b>).`,
                                        { parse_mode: "HTML", reply_markup: { inline_keyboard: [[{ text: "🌐 Відкрити кабінет", url: "https://nadiya.pp.ua/login" }]] } }
                                    );
                                } catch (notifyErr) {
                                    console.error('❌ Не вдалося надіслати підтвердження консультації в бот:', notifyErr.message);
                                }
                            }
                        }
                    }
                }
            }
        }
        res.status(200).send("OK");
    } catch (e) { res.status(500).send("Error"); }
});

// ==========================================
// 5. РОЗПІЗНАВАННЯ АУДІО ЧЕРЕЗ GEMINI 2.5 FLASH 
// ==========================================
function compressAudio(inputPath, outputPath) {
    return new Promise((resolve, reject) => {
        ffmpeg(inputPath).audioChannels(1).audioFrequency(16000).audioBitrate('32k').toFormat('mp3').on('end', () => resolve(outputPath)).on('error', reject).save(outputPath);
    });
}

app.post('/api/sync-lyrics', upload.single('audio'), async (req, res) => {
    if (!req.file) return res.status(400).json({ error: 'Оберіть аудіофайл' });
    let compressedPath = null;
    try {
        if (!GEMINI_API_KEY) return res.status(500).json({ error: "Немає GEMINI_API_KEY" });

        compressedPath = req.file.path + '_comp.mp3';
        await compressAudio(req.file.path, compressedPath);
        
        const fileBuffer = fs.readFileSync(compressedPath);
        const base64Audio = fileBuffer.toString('base64');

        const payload = {
            contents: [{
                parts: [
                    { text: "Ти експерт з транскрибації пісень. Уважно прослухай цей трек. Розпізнай слова пісні українською мовою і поверни їх у форматі LRC з точними таймкодами [MM:SS.xx] для кожного рядка. Відстань між рядками приблизно 5-10 секунд. ВИВЕДИ ТІЛЬКИ ТЕКСТ У ФОРМАТІ LRC, без жодних інших слів чи коментарів." },
                    { inlineData: { mimeType: "audio/mp3", data: base64Audio } }
                ]
            }]
        };

        const response = await axios.post(
            `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${GEMINI_API_KEY}`,
            payload,
            { headers: { 'Content-Type': 'application/json' } }
        );

        let lrcText = response.data.candidates[0].content.parts[0].text;
        
        lrcText = lrcText.replace(/\x60\x60\x60[a-z]*\n?/g, '').replace(/\x60\x60\x60/g, '').trim();

        res.json({ lrc: lrcText }); 
    } catch (error) { 
        res.status(500).json({ error: "Помилка розпізнавання ШІ (Gemini)" }); 
    } finally { 
        if (req.file && fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path);
        if (compressedPath && fs.existsSync(compressedPath)) fs.unlinkSync(compressedPath);
    }
});

// ==========================================
// 6. АВТОМАТИЧНИЙ БЛОГ (Llama 3.3 через Groq)
// ==========================================
// Окремі набори банерів під кожну категорію блогу
const NEWS_BANNERS = ['banner_news_1.svg', 'banner_news_2.svg', 'banner_news_3.svg'];
const PSY_BANNERS = ['banner_psy_1.svg', 'banner_psy_2.svg', 'banner_psy_3.svg'];
const REHAB_BANNERS = ['banner_rehab_1.svg', 'banner_rehab_2.svg', 'banner_rehab_3.svg'];
const BANNERS_BY_CATEGORY = { news: NEWS_BANNERS, psychology: PSY_BANNERS, rehab: REHAB_BANNERS };
// Банери для статей про рак/онкологію — зі старим брендом «Голос проти раку».
const CANCER_BANNERS = ['banner_cancer_1.svg', 'banner_cancer_2.svg', 'banner_cancer_3.svg'];
function randomFrom(arr) { return arr[Math.floor(Math.random() * arr.length)]; }
function randomNewsBanner() { return randomFrom(NEWS_BANNERS); }

// Чи стаття про рак/онкологію. "рак"/"онко" шукаємо лише на межі слова,
// щоб не чіпляти "хаРАКтер", "пРАКтика", "інтеРАКтивний" тощо.
function isCancerTopic(...texts) {
    const re = /(^|[^а-яіїєґ’'ʼ])(рак|онко)/;
    return texts.some(t => re.test((t || '').toLowerCase()));
}
// Вибір банера: стаття про рак → банер «Голос проти раку»; інакше — банер категорії («Надія»).
function pickBanner(category, title, content) {
    if (isCancerTopic(title, content)) return randomFrom(CANCER_BANNERS);
    return randomFrom(BANNERS_BY_CATEGORY[category] || NEWS_BANNERS);
}

// Нормалізація заголовка для дедуплікації (без тегів/пунктуації/регістру).
function normTitle(t) {
    return (t || '').toLowerCase().replace(/<[^>]*>/g, ' ').replace(/[^0-9a-zа-яіїєґ ]/g, ' ').replace(/\s+/g, ' ').trim();
}
// Чи така стаття вже є в блозі (за джерелом RSS або за нормалізованим заголовком).
function titleWords(t) {
    return new Set(normTitle(t).split(' ').filter(w => w.length > 3).map(w => w.slice(0, 5)));
}
function similarTitles(a, b) {
    const x = titleWords(a), y = titleWords(b);
    if (x.size < 2 || y.size < 2) return false;
    let n = 0; x.forEach(w => { if (y.has(w)) n++; });
    return n >= 3 && n / (x.size + y.size - n) >= 0.4;
}
function articleAlreadyExists(rawTitle, translatedTitle) {
    const nt = normTitle(translatedTitle);
    if (/(\S{3,})\1{2,}/i.test(translatedTitle || '')) return true;
    if (/гороскоп|horoscope|астролог/i.test((rawTitle || '') + ' ' + (translatedTitle || ''))) return true;
    return aiBlogPosts.some((p, i) =>
        (rawTitle && p.originalTitle === rawTitle) ||
        (nt && normTitle(p.title) === nt) ||
        (i < 80 && p.category !== 'rehab_wife' && (similarTitles(p.title, translatedTitle) || (rawTitle && p.originalTitle && similarTitles(p.originalTitle, rawTitle))))
    );
}

// Одноразова міграція: кожній категорії — свій набір банерів (стабільно за індексом).
// Замінює старі однакові фото/банери. Сервер володіє blog_posts.json → durable.
async function migrateCategoryBanners() {
    let changed = 0;
    aiBlogPosts.forEach((p, i) => {
        if (!p || p.category === 'rehab_wife') return; // поради терапевта мають свій банер медхабу
        // Стаття про рак → набір «Голос проти раку»; інакше — набір категорії «Надія».
        const set = isCancerTopic(p.title, p.content) ? CANCER_BANNERS : BANNERS_BY_CATEGORY[p.category];
        if (set && !set.includes(p.imageUrl)) {
            p.imageUrl = set[i % set.length];
            changed++;
        }
    });
    if (changed > 0) {
        await saveBlogToGitHub();
        console.log(`🎨 Оновлено банери у ${changed} постах (рак→Голос проти раку, решта→категорія).`);
    }
}

let blogLoaded = false;

async function syncBlogFromGitHub() {
    if (!GITHUB_TOKEN || !GITHUB_REPO) return;
    for (let i = 0; i < 3 && !blogLoaded; i++) {
        try {
            const res = await axios.get(`https://api.github.com/repos/${GITHUB_REPO}/contents/blog_posts.json`, {
                headers: { 'Authorization': `token ${GITHUB_TOKEN}`, 'Accept': 'application/vnd.github.raw' },
                responseType: 'text', transformResponse: [d => d], maxContentLength: Infinity
            });
            aiBlogPosts = JSON.parse(res.data);
            blogLoaded = true;
            console.log(`📚 Завантажено ${aiBlogPosts.length} постів з GitHub`);
        } catch (e) {
            if (e.response && e.response.status === 404) { aiBlogPosts = []; blogLoaded = true; return; }
            console.error('❌ Не вдалося завантажити блог з GitHub:', e.message);
            await new Promise(r => setTimeout(r, 4000));
        }
    }
}

async function saveBlogToGitHub() {
    if (!GITHUB_TOKEN || !GITHUB_REPO) return;
    if (!blogLoaded) { console.error('❌ Блог не збережено: дані з GitHub ще не завантажені'); return; }
    try {
        const url = `https://api.github.com/repos/${GITHUB_REPO}/contents/blog_posts.json`;
        let sha = null;
        try { 
            const getRes = await axios.get(url, { headers: { 'Authorization': `token ${GITHUB_TOKEN}`, 'Accept': 'application/vnd.github.object' } });
            sha = getRes.data.sha;
        } catch (e) {}

        const contentEncoded = Buffer.from(JSON.stringify(aiBlogPosts, null, 2), 'utf8').toString('base64');
        
        await axios.put(url, { 
            message: `Автооновлення блогу (${new Date().toLocaleDateString('uk-UA')})`, 
            content: contentEncoded, 
            sha 
        }, { headers: { 'Authorization': `token ${GITHUB_TOKEN}` }, maxBodyLength: Infinity, maxContentLength: Infinity });
        return true;
    } catch (e) { console.error('❌ Блог не збережено в GitHub:', e.message); return false; }
}

const allBlogSources = [
    // === НОВИНИ ===
    { type: "news", url: "https://news.google.com/rss/search?q=%D0%BE%D0%BD%D0%BA%D0%BE%D0%BB%D0%BE%D0%B3%D1%96%D1%8F+%D0%BB%D1%96%D0%BA%D1%83%D0%B2%D0%B0%D0%BD%D0%BD%D1%8F+%D1%80%D0%B0%D0%BA&hl=uk&gl=UA&ceid=UA:uk" },
    { type: "news", url: "https://news.google.com/rss/search?q=%D0%BB%D0%B5%D0%B9%D0%BA%D0%B5%D0%BC%D1%96%D1%8F+%D1%82%D0%B5%D1%80%D0%B0%D0%BF%D1%96%D1%8F&hl=uk&gl=UA&ceid=UA:uk" },
    { type: "news", url: "https://news.google.com/rss/search?q=%D1%96%D0%BD%D0%BD%D0%BE%D0%B2%D0%B0%D1%86%D1%96%D1%97+%D0%BB%D1%96%D0%BA%D1%83%D0%B2%D0%B0%D0%BD%D0%BD%D1%8F+%D1%80%D0%B0%D0%BA%D1%83&hl=uk&gl=UA&ceid=UA:uk" },
    { type: "news", url: "https://news.google.com/rss/search?q=cancer+research+breakthrough&hl=en-US&gl=US&ceid=US:en" },
    { type: "news", url: "https://news.google.com/rss/search?q=leukemia+treatment+advances&hl=en-US&gl=US&ceid=US:en" },
    
    // === ПСИХОЛОГІЯ ===
    { type: "psychology", url: "https://news.google.com/rss/search?q=%D0%BE%D0%BD%D0%BA%D0%BE%D0%BF%D1%81%D0%B8%D0%B7%D0%BE%D0%BB%D0%BE%D0%B3%D1%96%D1%8F&hl=uk&gl=UA&ceid=UA:uk" },
    { type: "psychology", url: "https://news.google.com/rss/search?q=%D0%BF%D1%81%D0%B8%D1%85%D0%BE%D0%BB%D0%BE%D0%B3%D1%96%D1%87%D0%BD%D0%B0+%D0%BF%D1%96%D0%B4%D1%82%D1%80%D0%B8%D0%BC%D0%BA%D0%B0+%D1%80%D0%B0%D0%BA&hl=uk&gl=UA&ceid=UA:uk" },
    { type: "psychology", url: "https://news.google.com/rss/search?q=cancer+psychological+support&hl=en-US&gl=US&ceid=US:en" },
    { type: "psychology", url: "https://news.google.com/rss/search?q=coping+with+cancer+diagnosis&hl=en-US&gl=US&ceid=US:en" },
    { type: "psychology", url: "https://news.google.com/rss/search?q=mental+health+cancer+patients&hl=en-US&gl=US&ceid=US:en" },
    
    // === РЕАБІЛІТАЦІЯ ===
    { type: "rehab", url: "https://news.google.com/rss/search?q=%D1%84%D1%96%D0%B7%D0%B8%D1%87%D0%BD%D0%B0+%D1%80%D0%B5%D0%B0%D0%B1%D1%96%D0%BB%D1%96%D1%82%D0%B0%D1%86%D1%96%D1%8F+%D0%B2%D1%96%D0%B4%D0%BD%D0%BE%D0%B2%D0%B0%D0%BB%D0%B5%D0%BD%D0%BD%D1%8F+%D1%80%D1%83%D1%85%D1%83&hl=uk&gl=UA&ceid=UA:uk" },
    { type: "rehab", url: "https://news.google.com/rss/search?q=%D0%BA%D1%96%D0%BD%D0%B5%D0%B7%D1%96%D0%BE%D1%82%D0%B5%D0%B9%D0%BF%D1%83%D0%B2%D0%B0%D0%BD%D0%BD%D1%8F+%D0%B0%D0%BF%D0%B0%D1%80%D0%B0%D1%82%D0%BD%D0%B0+%D1%80%D0%B5%D0%B0%D0%B1%D1%96%D0%BB%D1%96%D1%82%D0%B0%D1%86%D1%96%D1%8F&hl=uk&gl=UA&ceid=UA:uk" },
    { type: "rehab", url: "https://news.google.com/rss/search?q=%D0%B5%D1%80%D0%B3%D0%BE%D1%82%D0%B5%D1%80%D0%B0%D0%BF%D1%96%D1%8F+%D0%B0%D0%B4%D0%B0%D0%BF%D1%82%D0%B0%D1%86%D1%96%D1%8F&hl=uk&gl=UA&ceid=UA:uk" },
    { type: "rehab", url: "https://news.google.com/rss/search?q=physical+therapy+kinesiology+breakthrough&hl=en-US&gl=US&ceid=US:en" },
    { type: "rehab", url: "https://news.google.com/rss/search?q=%D1%80%D0%B5%D0%B0%D0%B1%D1%96%D0%BB%D1%96%D1%82%D0%B0%D1%86%D1%96%D1%8F+%D0%BF%D1%96%D1%81%D0%BB%D1%8F+%D0%BF%D0%BE%D1%80%D0%B0%D0%BD%D0%B5%D0%BD%D0%BD%D1%8F&hl=uk&gl=UA&ceid=UA:uk" },
    { type: "rehab", url: "https://news.google.com/rss/search?q=%D1%84%D1%96%D0%B7%D1%96%D0%BE%D1%82%D0%B5%D1%80%D0%B0%D0%BF%D1%96%D1%8F+%D1%81%D1%83%D1%87%D0%B0%D1%81%D0%BD%D1%96+%D0%BC%D0%B5%D1%82%D0%BE%D0%B4%D0%B8&hl=uk&gl=UA&ceid=UA:uk" },
    { type: "rehab", url: "https://news.google.com/rss/search?q=occupational+therapy+recovery+innovation&hl=en-US&gl=US&ceid=US:en" },
    { type: "rehab", url: "https://news.google.com/rss/search?q=rehabilitation+technology+breakthrough&hl=en-US&gl=US&ceid=US:en" }
];

function freshItems(r, days) {
    const xml = typeof r.data === 'string' ? r.data : '';
    const items = (xml.match(/<item>[\s\S]*?<\/item>/g) || []).map(it => {
        const m = it.match(/<pubDate>(.*?)<\/pubDate>/);
        return { it, t: m ? new Date(m[1]).getTime() : 0 };
    }).filter(x => x.t && Date.now() - x.t <= days * 86400000 && x.t <= Date.now() + 86400000).sort((x, y) => y.t - x.t);
    r.data = '<rss><channel>' + items.map(x => x.it).join('') + '</channel></rss>';
    return r;
}

async function rssGet(u) {
    try {
        const r = await axios.get(u, { timeout: 10000 });
        if (typeof r.data === 'string' && /<(item|entry)>/.test(r.data)) return freshItems(r, 7);
    } catch (e) {}
    const q = (u.match(/[?&]q=([^&]+)/) || [])[1] || '';
    const mkt = /hl=uk/.test(u) ? 'uk-UA' : 'en-US';
    const r = await axios.get('https://www.bing.com/news/search?q=' + q + '&format=rss&setmkt=' + mkt + '&qft=interval%3d%227%22', { timeout: 12000, headers: { 'User-Agent': 'Mozilla/5.0' }, responseType: 'text' });
    return freshItems(r, 7);
}

async function postToChannel(icon, title, content) {
    if (!bot || !CHANNEL_ID) return;
    try {
        const esc = t => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
        const short = String(content).replace(/<[^>]+>/g, ' ').replace(/[*#]/g, '').replace(/\s+/g, ' ').trim().substring(0, 280);
        await bot.sendMessage(CHANNEL_ID, `${icon} <b>${esc(title)}</b>

${esc(short)}...

👉 <a href="https://nadiya.pp.ua/blog">Читати повністю на сайті</a>`, { parse_mode: 'HTML' });
    } catch (e) { console.error('❌ Телеграм-канал:', e.message); }
}

let blogRunning = false;
async function fetchAndRewriteBlog(onStart) {
    if (!GROQ_API_KEY) { console.log("❌ GROQ_API_KEY не налаштований"); return; }
    if (blogRunning) return;
    if (!blogLoaded) await syncBlogFromGitHub();
    if (!blogLoaded) { console.error('❌ Генерацію блогу пропущено: блог з GitHub не завантажено'); return; }
    if (onStart) {
        const last = aiBlogPosts.reduce((m, p) => (p && p.originalTitle && p.id > m) ? p.id : m, 0);
        if (Date.now() - last < 11 * 3600000) { console.log('✅ Блог свіжий, при запуску не генерую'); return; }
    }
    blogRunning = true;
    try { await runBlogGeneration(); } finally { blogRunning = false; }
}

async function runBlogGeneration() {
    console.log("🔄 Запуск автоматичної генерації блогу (5 новин + 3 психологія)...");

    // Зачистка статті: прибираємо БУДЬ-ЯКІ HTML-теги (щоб <h2> тощо ніколи не потрапляли в текст),
    // markdown-заголовки (#) і зайві порожні рядки. Жирний **текст** лишаємо — сайт рендерить його як <b>.
    const sanitizeArticle = (txt) => (txt || '')
        .replace(/<[^>]+>/g, '')
        .replace(/^\s*#{1,6}\s*/gm, '')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
    
    let addedCount = 0;
    
    // === НОВИНИ ===
    let newsAddedThisRun = 0;
    const newsUrls = allBlogSources.filter(src => src.type === "news").map(src => src.url);
    const shuffledRss = newsUrls.sort(() => 0.5 - Math.random());

    for (const rssUrl of shuffledRss) {
        if (newsAddedThisRun >= 5) break; 
        try {
            const response = await rssGet(rssUrl); 
            const xml = response.data;
            const itemMatch = xml.match(/<item>([\s\S]*?)<\/item>/) || xml.match(/<entry>([\s\S]*?)<\/entry>/);
            if (!itemMatch) continue;

            const itemXml = itemMatch[1];
            const titleMatch = itemXml.match(/<title>(.*?)<\/title>/);
            const pubDateMatch = itemXml.match(/<pubDate>(.*?)<\/pubDate>/) || itemXml.match(/<published>(.*?)<\/published>/);

            if (titleMatch) {
                let rawTitle = titleMatch[1].replace("<![CDATA[", "").replace("]]>", "").trim();
                let cleanTitle = rawTitle.split(" - ")[0]; 
                if (aiBlogPosts.some(p => p.originalTitle === rawTitle)) continue;

                console.log(`✍️ Генерую новину: ${cleanTitle}`);
                let pubDate = pubDateMatch ? new Date(pubDateMatch[1]).toLocaleDateString('uk-UA') : new Date().toLocaleDateString('uk-UA');

                const fullResponse = await groqChat([
                    { role: "system", content: "Ти — професійний український журналіст. Переклади англійську новину та напиши аналітичну статтю українською. НЕ використовуй HTML-теги (ніяких <h2>, <p> тощо). Підзаголовки виділяй жирним через **Підзаголовок** на окремому рядку. Абзаци розділяй порожнім рядком. Перший рядок — ЗАГОЛОВОК, далі текст." },
                    { role: "user", content: `Новина: ${rawTitle}` }
                ], 2000, 0.3);
                const lines = fullResponse.split('\n');
                const translatedTitle = lines[0].replace(/[*#]/g, '').replace(/<[^>]+>/g, '').trim();
                const articleContent = sanitizeArticle(lines.slice(1).join('\n'));

                if (articleAlreadyExists(rawTitle, translatedTitle)) { console.log(`↩️ Пропущено дубль: ${translatedTitle}`); continue; }
                aiBlogPosts.unshift({
                    id: Date.now() + Math.floor(Math.random() * 1000),
                    date: pubDate, category: "news", originalTitle: rawTitle,
                    title: translatedTitle, content: articleContent, imageUrl: pickBanner('news', translatedTitle, articleContent)
                });
                addedCount++; newsAddedThisRun++;
                const saved = await saveBlogToGitHub();
                if (!saved) { aiBlogPosts.shift(); addedCount--; console.error('❌ Пост не збережено — у канал не шлю'); break; }

                await postToChannel('📰', translatedTitle, articleContent);
                await new Promise(r => setTimeout(r, 6000));
            }
        } catch (e) { console.error('❌ Новини (RSS/Groq):', e.response && e.response.data ? JSON.stringify(e.response.data).slice(0,400) : e.message); }
    }

    // === ПСИХОЛОГІЯ ===
    let psychAddedThisRun = 0;
    const psychUrls = allBlogSources.filter(src => src.type === "psychology").map(src => src.url);
    const shuffledPsychRss = psychUrls.sort(() => 0.5 - Math.random());

    for (const rssUrl of shuffledPsychRss) {
        if (psychAddedThisRun >= 3) break; 
        try {
            const response = await rssGet(rssUrl);
            const xml = response.data;
            const itemMatch = xml.match(/<item>([\s\S]*?)<\/item>/) || xml.match(/<entry>([\s\S]*?)<\/entry>/);
            if (!itemMatch) continue;

            const itemXml = itemMatch[1];
            const titleMatch = itemXml.match(/<title>(.*?)<\/title>/);
            const pubDateMatch = itemXml.match(/<pubDate>(.*?)<\/pubDate>/) || itemXml.match(/<published>(.*?)<\/published>/);

            if (titleMatch) {
                let rawTitle = titleMatch[1].replace("<![CDATA[", "").replace("]]>", "").trim();
                let cleanTitle = rawTitle.split(" - ")[0]; 
                if (aiBlogPosts.some(p => p.originalTitle === rawTitle)) continue;

                console.log(`🫂 Генерую статтю підтримки: ${cleanTitle}`);
                let pubDate = pubDateMatch ? new Date(pubDateMatch[1]).toLocaleDateString('uk-UA') : new Date().toLocaleDateString('uk-UA');

                const fullResponse = await groqChat([
                    { role: "system", content: "Ти психолог проєкту 'Голос проти раку'. Адаптуй статтю українською. НЕ використовуй HTML-теги (ніяких <h2>, <p> тощо). Підзаголовки виділяй жирним через **Підзаголовок** на окремому рядку. Абзаци розділяй порожнім рядком. Перший рядок — ЗАГОЛОВОК, потім текст. В кінці: 'Важливо: Цей матеріал створено для емоційної підтримки. Він не замінює консультацію лікаря'." },
                    { role: "user", content: `Матеріал: ${rawTitle}` }
                ], 2200, 0.3);
                const lines = fullResponse.split('\n');
                const translatedTitle = lines[0].replace(/[*#]/g, '').replace(/<[^>]+>/g, '').trim();
                const articleContent = sanitizeArticle(lines.slice(1).join('\n'));

                if (articleAlreadyExists(rawTitle, translatedTitle || cleanTitle)) { console.log(`↩️ Пропущено дубль: ${translatedTitle || cleanTitle}`); continue; }
                aiBlogPosts.unshift({
                    id: Date.now() + Math.floor(Math.random() * 1000),
                    date: pubDate, category: "psychology", originalTitle: rawTitle,
                    title: translatedTitle || cleanTitle, content: articleContent, imageUrl: pickBanner('psychology', translatedTitle || cleanTitle, articleContent)
                });
                addedCount++; psychAddedThisRun++;
                const saved = await saveBlogToGitHub();
                if (!saved) { aiBlogPosts.shift(); addedCount--; console.error('❌ Пост не збережено — у канал не шлю'); break; }
                await postToChannel('🫂', translatedTitle || cleanTitle, articleContent);

                await new Promise(r => setTimeout(r, 6000));
            }
        } catch (e) { console.error('❌ Психологія (RSS/Groq):', e.response && e.response.data ? JSON.stringify(e.response.data).slice(0,400) : e.message); }
    }

    // === РЕАБІЛІТАЦІЯ ===
    let rehabAddedThisRun = 0;
    const rehabUrls = allBlogSources.filter(src => src.type === "rehab").map(src => src.url);
    const shuffledRehabRss = rehabUrls.sort(() => 0.5 - Math.random());

    for (const rssUrl of shuffledRehabRss) {
        if (rehabAddedThisRun >= 2) break; 
        try {
            const response = await rssGet(rssUrl);
            const xml = response.data;
            const itemMatch = xml.match(/<item>([\s\S]*?)<\/item>/) || xml.match(/<entry>([\s\S]*?)<\/entry>/);
            if (!itemMatch) continue;

            const itemXml = itemMatch[1];
            const titleMatch = itemXml.match(/<title>(.*?)<\/title>/);
            const pubDateMatch = itemMatch[1].match(/<pubDate>(.*?)<\/pubDate>/) || itemMatch[1].match(/<published>(.*?)<\/published>/);

            if (titleMatch) {
                let rawTitle = titleMatch[1].replace("<![CDATA[", "").replace("]]>", "").trim();
                if (aiBlogPosts.some(p => p.originalTitle === rawTitle)) continue;

                console.log(`💪 Генерую статтю реабілітації: ${rawTitle.split(" - ")[0]}`);
                let pubDate = pubDateMatch ? new Date(pubDateMatch[1]).toLocaleDateString('uk-UA') : new Date().toLocaleDateString('uk-UA');

                const fullResponse = await groqChat([
                    { role: "system", content: "Ти — провідний експерт із фізичної реабілітації та ерготерапії. Твоє завдання: адаптувати статтю. ПИШИ ВИКЛЮЧНО УКРАЇНСЬКОЮ МОВОЮ. КАТЕГОРИЧНО ЗАБОРОНЕНО згадувати слова 'рак', 'онкологія' чи 'пухлина'. Пиши про загальну реабілітацію, відновлення руху, ерготерапію, сучасні інструменти (тейпування тощо) та психологічну опору після травм. НЕ використовуй HTML-теги (ніяких <h2>, <p> тощо). Емоційні підзаголовки виділяй жирним через **Підзаголовок** на окремому рядку, абзаци розділяй порожнім рядком. Першим рядком твоєї відповіді має бути СКОРЕГОВАНИЙ УКРАЇНСЬКИЙ ЗАГОЛОВОК, а потім сам текст. Додай секцію 'Як це працює'. Закінчуй дисклеймером: 'Важливо: Цей матеріал має ознайомчий характер. Перед застосуванням обовʼязково проконсультуйтеся з фізичним терапевтом'." },
                    { role: "user", content: `Новина для адаптації: ${rawTitle}` }
                ], 2200, 0.3);
                const lines = fullResponse.split('\n');
                const translatedTitle = lines[0].replace(/[*#]/g, '').replace(/<[^>]+>/g, '').trim();
                const articleContent = sanitizeArticle(lines.slice(1).join('\n'));

                if (articleAlreadyExists(rawTitle, translatedTitle)) { console.log(`↩️ Пропущено дубль: ${translatedTitle}`); continue; }
                aiBlogPosts.unshift({
                    id: Date.now() + Math.floor(Math.random() * 1000),
                    date: pubDate, category: "rehab", originalTitle: rawTitle,
                    title: translatedTitle, content: articleContent, imageUrl: pickBanner('rehab', translatedTitle, articleContent)
                });
                addedCount++; rehabAddedThisRun++;
                const saved = await saveBlogToGitHub();
                if (!saved) { aiBlogPosts.shift(); addedCount--; console.error('❌ Пост не збережено — у канал не шлю'); break; }
                await postToChannel('💪', translatedTitle || cleanTitle, articleContent);

                await new Promise(r => setTimeout(r, 6000));
            }
        } catch (e) { console.error('❌ Реабілітація (RSS/Groq):', e.response && e.response.data ? JSON.stringify(e.response.data).slice(0,400) : e.message); }
    }
    
    if (addedCount > 0) {
        await saveBlogToGitHub();
        console.log(`🎉 Автооновлення завершено. Додано нових матеріалів: ${addedCount}`);
    } else {
        console.log("✅ Перевірка завершена. Нових публікацій немає.");
    }
}

function postTime(p) {
    const m = String(p.date || '').match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})/);
    return m ? Date.UTC(+m[3], +m[2] - 1, +m[1]) : 0;
}

app.get('/api/blog', (req, res) => {
    const tip = p => (p.isWifeTip || p.category === 'rehab_wife') ? 1 : 0;
    res.json(aiBlogPosts.slice().sort((a, b) => (tip(b) - tip(a)) || (postTime(b) - postTime(a)) || ((b.id || 0) - (a.id || 0))));
});

// === НОВІ ШЛЯХИ ДЛЯ БЛОГУ ДРУЖИНИ ===
function isValidWifeAuth(login, password) {
    return login === 'administration@dev.com' && ADMIN_PASSWORD && password === ADMIN_PASSWORD;
}

// Лікарі з індивідуальними логіном/паролем. Джерело — env DOCTORS_JSON:
// масив об'єктів [{ "login": "...", "password": "...", "name": "Прізвище Ім'я По батькові" }].
let doctorsList = [];
try {
    if (process.env.DOCTORS_JSON) doctorsList = JSON.parse(process.env.DOCTORS_JSON);
    if (!Array.isArray(doctorsList)) doctorsList = [];
} catch (e) {
    console.error('❌ DOCTORS_JSON має бути валідним JSON-масивом:', e.message);
    doctorsList = [];
}
console.log(`👩‍⚕️ Завантажено лікарів з індивідуальним доступом: ${doctorsList.length}`);

// Лікарі, яких додав/змінив власник у кабінеті, — doctors.json у ПРИВАТНОМУ репозиторії (перекриває DOCTORS_JSON)
let doctorsSha = null;
async function syncDoctorsFromGitHub() {
    if (!GITHUB_TOKEN || !PATIENTS_REPO) return;
    try {
        const res = await axios.get(`https://api.github.com/repos/${PATIENTS_REPO}/contents/doctors.json`, { headers: { 'Authorization': `token ${GITHUB_TOKEN}` } });
        const list = JSON.parse(Buffer.from(res.data.content, 'base64').toString('utf8'));
        if (Array.isArray(list)) { doctorsList = list; doctorsSha = res.data.sha; console.log(`👩‍⚕️ Лікарі з кабінету власника: ${list.length}`); }
    } catch (e) { /* файлу ще немає — лишаються лікарі з DOCTORS_JSON */ }
}
async function saveDoctorsToGitHub() {
    if (!GITHUB_TOKEN || !PATIENTS_REPO) return false;
    const url = `https://api.github.com/repos/${PATIENTS_REPO}/contents/doctors.json`;
    try {
        let sha = doctorsSha;
        if (!sha) { try { sha = (await axios.get(url, { headers: { 'Authorization': `token ${GITHUB_TOKEN}` } })).data.sha; } catch (e) {} }
        const res = await axios.put(url, { message: 'Лікарі (кабінет власника)', content: Buffer.from(JSON.stringify(doctorsList, null, 2), 'utf8').toString('base64'), sha: sha || undefined },
            { headers: { 'Authorization': `token ${GITHUB_TOKEN}` } });
        doctorsSha = res.data.content.sha;
        return true;
    } catch (e) { console.error('Збереження лікарів:', e.message); return false; }
}
app.post('/api/admin/doctors', authRateLimiter, (req, res) => {
    const { login, password } = req.body || {};
    if (!isValidWifeAuth(login, password)) return res.status(403).json({ error: "Доступ лише для адміністратора" });
    res.json(doctorsList.map(d => ({ login: d.login, name: d.name || '', hasPassword: !!d.password })));
});
app.post('/api/admin/doctors/save', authRateLimiter, async (req, res) => {
    const { login, password, doctor } = req.body || {};
    if (!isValidWifeAuth(login, password)) return res.status(403).json({ error: "Доступ лише для адміністратора" });
    const d = doctor || {};
    const newLogin = String(d.login || '').trim().slice(0, 80), name = String(d.name || '').trim().slice(0, 120);
    const orig = String(d.origLogin || '').trim();
    if (!newLogin || !name) return res.status(400).json({ error: "Потрібні ім'я та логін лікаря" });
    if (newLogin.toLowerCase() === 'administration@dev.com') return res.status(400).json({ error: "Цей логін зайнятий адміністратором" });
    const clash = doctorsList.find(x => x.login.toLowerCase() === newLogin.toLowerCase() && x.login !== orig);
    if (clash) return res.status(400).json({ error: "Лікар з таким логіном уже є" });
    const ex = orig ? doctorsList.find(x => x.login === orig) : null;
    const pass = String(d.password || '');
    if (!ex && pass.length < 12) return res.status(400).json({ error: "Пароль нового лікаря — щонайменше 12 символів" });
    if (pass && pass.length < 12) return res.status(400).json({ error: "Пароль — щонайменше 12 символів" });
    if (ex) {
        if (ex.login !== newLogin) appointments.forEach(a => { if (a.doctorLogin === ex.login) a.doctorLogin = newLogin; });
        ex.login = newLogin; ex.name = name; if (pass) ex.password = pass;
    } else doctorsList.push({ login: newLogin, password: pass, name });
    const ok = await saveDoctorsToGitHub();
    if (ex && orig !== newLogin) await saveAppointmentsToGitHub();
    res.json({ success: ok, saved: ok });
});
app.post('/api/admin/doctors/delete', authRateLimiter, async (req, res) => {
    const { login, password, doctorLogin } = req.body || {};
    if (!isValidWifeAuth(login, password)) return res.status(403).json({ error: "Доступ лише для адміністратора" });
    const before = doctorsList.length;
    doctorsList = doctorsList.filter(x => x.login !== doctorLogin);
    if (doctorsList.length === before) return res.status(404).json({ error: "Лікаря не знайдено" });
    res.json({ success: await saveDoctorsToGitHub() });
});

// Повертає { name, isAdmin } для валідних креденшлів лікаря або адміна, інакше null.
// Кожен лікар бачить усіх пацієнтів (спільний доступ), але заходить під своїм паролем,
// щоб нотатки й призначення підписувалися його іменем.
function getDoctorAuth(login, password) {
    if (typeof login !== 'string' || typeof password !== 'string' || !login.trim() || !password) return null;
    const l = (login || '').trim();
    const p = password || '';
    const doc = doctorsList.find(d => d && typeof d.login === 'string' && d.login.toLowerCase() === l.toLowerCase() && d.password === p);
    if (doc) return { name: (doc.name || l), login: doc.login, isAdmin: false };
    if (isValidWifeAuth(l, p)) return { name: 'Адміністратор', login: 'admin', isAdmin: true };
    return null;
}

// ==========================================
// КАБІНЕТ ПАЦІЄНТА
// ==========================================
function sanitizePatientRecord(record) {
    if (!record) return record;
    const { _sha, ...safe } = record;
    return safe;
}

app.post('/api/patient/profile', authRateLimiter, async (req, res) => {
    try {
        const { email } = req.body;
        if (!email) return res.status(400).json({ error: "Email обов'язковий" });

        let record = await getPatientRecord(email);
        if (!record) {
            record = { email, fullName: '', phone: '', birthDate: '', medicalHistory: '', consultations: [] };
        }
        return res.json(sanitizePatientRecord(record));
    } catch (e) { res.status(500).json({ error: "Помилка сервера" }); }
});

app.post('/api/patient/delete-request', authRateLimiter, async (req, res) => {
    try {
        const user = findUser(req.userEmail || req.body.email);
        if (!user) return res.status(404).json({ error: 'Профіль не знайдено.' });
        if (user.deletionRequestedAt) return res.json({ success: true });
        const mail = String(user.email).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
        const saved = await queueUsers(() => saveUserChange(user, u => { u.deletionRequestedAt = new Date().toISOString(); }));
        if (!saved) return res.status(503).json({ error: 'Повторіть спробу пізніше.' });
        const text = `🗑 Пацієнт просить видалити акаунт і всі дані: ${mail}. Виконати протягом 30 днів у кабінеті адміністратора.`;
        await Promise.all([sendTelegramMessage(text), sendEmail('andriyherts@gmail.com', 'Запит на видалення акаунта — сайт «Надія»', appointmentEmailHtml(text))]);
        res.json({ success: true });
    } catch (e) { res.status(500).json({ error: 'Помилка сервера' }); }
});

app.put('/api/patient/profile', authRateLimiter, async (req, res) => {
    try {
        const { email, fullName, phone, birthDate, medicalHistory } = req.body;
        if (!email) return res.status(400).json({ error: "Email обов'язковий" });

        let record = await getPatientRecord(email);
        if (!record) record = { email, consultations: [] };

        if (fullName !== undefined) record.fullName = String(fullName || '').slice(0, 200);
        if (phone !== undefined) record.phone = String(phone || '').slice(0, 40);
        if (birthDate !== undefined) record.birthDate = String(birthDate || '').slice(0, 20);
        if (medicalHistory != null && typeof medicalHistory !== 'string') return res.status(400).json({error:'Перевірте опис скарг.'});
        if (medicalHistory?.trim() && medicalHistory !== record.medicalHistory) {
            if (req.body.healthConsent !== true) return res.status(400).json({error:'Потрібна окрема згода на обробку даних про здоров’я.'});
            if (req.body.healthConsent === true) record.historyConsent = { at: new Date().toISOString(), version: '2026-12-21' };
        }
        if (medicalHistory !== undefined) record.medicalHistory = (medicalHistory || '').slice(0, 5000);
        if (!record.consultations) record.consultations = [];

        const saved = await savePatientRecord(email, record);
        if (!saved) return res.status(500).json({ error: "Не вдалося зберегти дані" });
        res.json({ success: true });
    } catch (e) { res.status(500).json({ error: "Помилка сервера" }); }
});

// Спільна логіка для запису на консультацію — використовується і з
// сайту (/api/patient/book-consultation), і з Telegram-бота напряму.
async function createConsultationInvoiceForEmail(email, telegramChatId = null) {
    // Записатися на консультацію може лише зареєстрований на сайті користувач.
    // Це відсікає випадкові email із бота — запис прив'язується до реального
    // акаунта, під яким людина потім зайде в кабінет і побачить історію.
    const normalizedEmail = (email || '').trim().toLowerCase();
    const registeredUser = usersDB.find(u => (u.email || '').trim().toLowerCase() === normalizedEmail);
    if (!registeredUser) {
        const err = new Error('NOT_REGISTERED');
        err.code = 'NOT_REGISTERED';
        throw err;
    }

    if (!MONO_TOKEN) return { url: "https://send.monobank.ua/" };

    let record = await getPatientRecord(email);
    if (!record) record = { email, fullName: '', phone: '', birthDate: '', medicalHistory: '', consultations: [] };
    if (!record.consultations) record.consultations = [];
    // Запам'ятовуємо Telegram пацієнта — для майбутніх сповіщень про зміни прийому.
    if (telegramChatId) record.telegramChatId = String(telegramChatId);

    const consultationId = Date.now();
    record.consultations.push({
        id: consultationId,
        createdAt: new Date().toISOString(),
        status: 'pending_payment',
        amount: CONSULTATION_PRICE_UAH,
        doctorName: null,
        notes: null,
        prescription: null,
        paidAt: null,
        // Якщо запис зроблено через Telegram-бот — зберігаємо chatId, щоб після
        // оплати надіслати підтвердження прямо в бот (для запису з сайту — null).
        telegramChatId: telegramChatId ? String(telegramChatId) : null
    });

    const saved = await savePatientRecord(email, record);
    if (!saved) throw new Error("Не вдалося створити запис пацієнта");

    const key = patientFileKey(email);
    const monoRes = await axios.post('https://api.monobank.ua/api/merchant/invoice/create', {
        amount: CONSULTATION_PRICE_UAH * 100,
        ccy: 980,
        merchantPaymInfo: { destination: "Онлайн-консультація «Надія»", reference: `consult_${key}_${consultationId}` },
        redirectUrl: "https://nadiya.pp.ua/profile",
        webHookUrl: "https://andreygerc11-music-site.onrender.com/api/webhook"
    }, { headers: { 'X-Token': MONO_TOKEN } });

    return { url: monoRes.data.pageUrl };
}

app.post('/api/patient/book-consultation', authRateLimiter, async (req, res) => {
    try {
        const { email } = req.body;
        if (!email) return res.status(400).json({ error: "Email обов'язковий" });
        const result = await createConsultationInvoiceForEmail(email);
        res.json(result);
    } catch (error) {
        if (error && error.code === 'NOT_REGISTERED') {
            return res.status(403).json({ error: "Записатися на консультацію можуть лише зареєстровані пацієнти. Спочатку створіть акаунт на сайті." });
        }
        res.status(500).json({ error: "Помилка створення оплати консультації" });
    }
});

// Метадані документів, які пацієнт зберігає у СВОЄМУ Google Диску (файли
// туди вантажаться напряму з браузера пацієнта — сервер їх не бачить і не
// зберігає, лише посилання/назву/дату для списку в кабінеті й лікаря).
app.post('/api/patient/documents', authRateLimiter, async (req, res) => {
    try {
        const { email, name, driveFileId, webViewLink, mimeType } = req.body;
        if (!email || !driveFileId) return res.status(400).json({ error: "Email і driveFileId обов'язкові" });

        let record = await getPatientRecord(email);
        if (!record) record = { email, fullName: '', phone: '', birthDate: '', medicalHistory: '', consultations: [] };
        if (!record.documents) record.documents = [];

        if (req.body.healthConsent !== true) return res.status(400).json({error:'Підтвердьте передачу документа фахівцю.'});
        if (typeof driveFileId !== 'string' || !/^[\w-]{8,180}$/.test(driveFileId) || typeof name !== 'string') return res.status(400).json({error:'Перевірте документ.'});
        record.documents.push({
            shareConsent: req.body.shareWith === 'andreygerc11@gmail.com' && req.body.healthConsent === true ? req.body.shareWith : null,
            consentVersion: req.body.healthConsent === true ? '2026-12-21' : undefined,
            id: Date.now(),
            name: (name || 'Документ').slice(0, 200),
            driveFileId,
            webViewLink: 'https://drive.google.com/open?id=' + driveFileId,
            mimeType: mimeType || null,
            uploadedAt: new Date().toISOString()
        });

        const saved = await savePatientRecord(email, record);
        if (!saved) return res.status(500).json({ error: "Не вдалося зберегти документ" });
        res.json({ success: true });
    } catch (e) { res.status(500).json({ error: "Помилка сервера" }); }
});

// Прибрати документ із медкартки (сам файл лишається на Гугл Диску пацієнта)
app.post('/api/patient/documents/delete', authRateLimiter, async (req, res) => {
    try {
        const { email, id } = req.body;
        if (!email || id == null) return res.status(400).json({ error: "Email і id обов'язкові" });
        const record = await getPatientRecord(email);
        const before = (record && record.documents) || [];
        const left = before.filter(d => String(d.id) !== String(id));
        if (!record || left.length === before.length) return res.status(404).json({ error: "Документ не знайдено" });
        record.documents = left;
        const saved = await savePatientRecord(email, record);
        if (!saved) return res.status(500).json({ error: "Не вдалося видалити документ" });
        res.json({ success: true });
    } catch (e) { res.status(500).json({ error: "Помилка сервера" }); }
});

app.post('/api/patient/review', authRateLimiter, async (req, res) => {
    try {
        const { email, name, text } = req.body;
        if (req.body.publish !== true) return res.status(400).json({error:'Підтвердьте згоду на публікацію.'});
        if (!email || typeof text !== 'string' || !text || !text.trim()) return res.status(400).json({ error: "Текст відгуку обов'язковий" });

        siteReviews.push({
            consentVersion: req.body.publish === true ? '2026-12-21' : undefined,
            id: Date.now(),
            email,
            name: (name || 'Пацієнт').slice(0, 100),
            text: text.trim().slice(0, 1000),
            status: 'pending',
            createdAt: new Date().toISOString()
        });
        await saveReviewsToGitHub();
        res.json({ success: true });
    } catch (e) { res.status(500).json({ error: "Помилка сервера" }); }
});

app.get('/api/reviews', (req, res) => {
    res.json(siteReviews.filter(r => r.status === 'approved').map(r => ({ id: r.id, name: r.name, text: r.text, rating: r.rating, createdAt: r.createdAt })));
});

// ==========================================
// КОНТЕНТ САЙТУ (CMS) — публічне читання + редагування тільки адміном
// ==========================================
app.get('/api/site-content', (req, res) => {
    if (!siteContentReady) return res.status(503).json({error:'Вміст завантажується'});
    res.json(siteContent);
});

app.post('/api/admin/panel', authRateLimiter, async (req, res) => {
    const { login, password, page } = req.body || {};
    if (!isValidWifeAuth(login, password)) return res.status(403).json({ error: "Доступ лише для адміністратора" });
    if (!GITHUB_TOKEN || !PATIENTS_REPO) return res.status(503).json({ error: "Панель недоступна" });
    await sendOwnerPage(res, page === 'admin' ? 'admin' : 'owner');
});

const PANEL_PASS = 'https://family-radar-server.onrender.com/panel/pass/';
const radarTickets = new Map();
app.post('/api/admin/radar-ticket', authRateLimiter, (req, res) => {
    const { login, password } = req.body || {};
    if (!isValidWifeAuth(login, password)) return res.status(403).json({ error: "Доступ лише для адміністратора" });
    const now = Date.now();
    for (const [k, exp] of radarTickets) if (exp < now) radarTickets.delete(k);
    const ticket = crypto.randomBytes(24).toString('base64url');
    radarTickets.set(ticket, now + 120000);
    res.json({ ticket });
});
app.post('/api/admin/enter', authRateLimiter, async (req, res) => {
    const { ticket } = req.body || {};
    if (typeof ticket !== 'string' || !/^[\w-]{32}$/.test(ticket)) return res.status(403).json({ error: 'Введіть пароль' });
    try {
        const r = await axios.get(PANEL_PASS + ticket, { timeout: 60000 });
        if (!r.data || r.data.ok !== true) return res.status(403).json({ error: 'Введіть пароль' });
        res.locals.authOk = true;
        res.json({ staffToken: signStaff('administration@dev.com') });
    } catch (e) { res.status(502).json({ error: 'Панель застосунків не відповіла' }); }
});
app.get('/api/radar-ticket/:t', (req, res) => {
    const exp = radarTickets.get(req.params.t);
    radarTickets.delete(req.params.t);
    res.json({ ok: !!exp && exp > Date.now() });
});

function validSiteLink(value) {
    if (/[\x00-\x1f\\]/.test(value)) return false;
    try {
        const u = new URL(value, 'https://nadiya.pp.ua/');
        return ['https:', 'http:', 'tel:', 'mailto:'].includes(u.protocol) && !u.username && !u.password;
    } catch { return false; }
}

app.post('/api/admin/site-content', authRateLimiter, async (req, res) => {
    const { login, password, content, changes, expected } = req.body;
    if (!isValidWifeAuth(login, password)) return res.status(403).json({error:'Потрібні права адміністратора'});
    if (!siteContentReady || !GITHUB_TOKEN || !GITHUB_REPO || savingSite) return res.status(503).json({error:'Зачекайте кілька секунд і повторіть збереження.'});
    const patch = changes !== undefined;
    const input = patch ? changes : content;
    const valid = v => v && typeof v === 'object' && !Array.isArray(v);
    if (!valid(input) || (patch && !valid(expected))) return res.status(400).json({error:'Перевірте формат змін.'});
    const next = Object.assign(Object.create(null), patch ? siteContent : {});
    const conflicts = [];
    for (const [key,value] of Object.entries(input)) {
        if (!key || key.length > 200 || Object.hasOwn(Object.prototype, key) || key === 'prototype' || /[\x00-\x1f"<>\\]/.test(key)) return res.status(400).json({error:'Некоректне ім’я поля.'});
        if (patch && (!Object.hasOwn(expected,key) || ((siteContent[key] ?? null) !== expected[key] && (siteContent[key] ?? null) !== value))) conflicts.push(key);
        if (patch && value === null) { delete next[key]; continue; }
        const limit = /^(b:|f:|o:|theme$|pages$)/.test(key) ? 120000 : 16000;
        if (typeof value !== 'string' || value.length > limit) return res.status(400).json({error:'Перевірте розмір поля ' + key});
        if (/^h:/.test(key) && !validSiteLink(value)) return res.status(400).json({error:'Неприпустима адреса посилання.'});
        next[key] = value;
    }
    if (conflicts.length) return res.status(409).json({conflicts, error:'Інша сесія змінила ті самі поля. Збережіть копію чернетки й оновіть сторінку.'});
    const was = Object.keys(siteContent).length;
    if (!patch && was > 10 && Object.keys(next).length < was / 2 && req.body.force !== true) return res.status(409).json({error:'Збереження скасовано, щоб не втратити вміст.'});
    if (Buffer.byteLength(JSON.stringify(next,null,2)) > 1000000) return res.status(413).json({error:'Забагато вмісту для одного файлу. Зменште розмір блоків.'});
    savingSite = true;
    try {
        await saveSiteContentToGitHub(next);
        res.json({success:true});
    } catch (err) {
        if ([409,422].includes(err.response?.status)) {
            siteContentReady = false;
            await syncSiteContentFromGitHub();
            return res.status(409).json({error:'Вміст на сервері змінився. Повторіть збереження після оновлення.'});
        }
        res.status(503).json({error:'Не вдалося зберегти. Спробуйте ще раз пізніше.'});
    } finally { savingSite = false; }
});

// Завантаження зображень/дипломів у публічний репо (лише адмін). Повертає URL,
// який адмін-панель потім зберігає у site_content (напр. hero.bg, team1.photo).
app.post('/api/admin/upload', authRateLimiter, async (req, res) => {
    const { login, password, dataUrl, key } = req.body;
    if (!isValidWifeAuth(login, password)) return res.status(403).json({ error: "Доступ лише для адміністратора" });
    if (!GITHUB_TOKEN || !GITHUB_REPO) return res.status(500).json({ error: "Немає доступу до репозиторію" });
    if (!dataUrl || typeof dataUrl !== 'string') return res.status(400).json({ error: "Немає файлу" });

    const m = dataUrl.match(/^data:([^;]+);base64,(.+)$/);
    if (!m) return res.status(400).json({ error: "Некоректний формат файлу" });
    const mime = m[1];
    const b64 = m[2];
    const extMap = { 'image/jpeg': 'jpg', 'image/jpg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'application/pdf': 'pdf', 'video/mp4': 'mp4', 'video/webm': 'webm', 'video/quicktime': 'mov' };
    const ext = Object.hasOwn(extMap,mime) ? extMap[mime] : null;
    if (!ext) return res.status(400).json({ error: "Дозволені лише зображення (JPG/PNG/WEBP), PDF або відео (MP4/WEBM/MOV)" });

    const bytes = Buffer.from(b64, 'base64');
    const starts = hex => bytes.subarray(0,hex.length/2).equals(Buffer.from(hex,'hex'));
    const matchType = {
        jpg: starts('ffd8ff'), png: starts('89504e470d0a1a0a'), gif: starts('474946383761') || starts('474946383961'),
        webp: starts('52494646') && bytes.toString('ascii',8,12) === 'WEBP', pdf: starts('255044462d'),
        mp4: bytes.toString('ascii',4,8) === 'ftyp', mov: bytes.toString('ascii',4,8) === 'ftyp', webm: starts('1a45dfa3')
    };
    if (bytes.length < 12 || !matchType[ext] || bytes.toString('base64') !== b64) return res.status(400).json({error:'Формат файлу не відповідає його вмісту.'});
    const maxMb = /^video\//.test(mime) ? 35 : 5;
    if (bytes.length > maxMb * 1024 * 1024) return res.status(400).json({ error: `Файл завеликий (макс ${maxMb} МБ)` });

    const safeKey = String(key || 'file').replace(/[^a-zA-Z0-9_.-]/g, '_').slice(0, 40);
    const path = `uploads/${safeKey}-${Date.now()}.${ext}`;
    const body = { message: `Завантаження ${path} (адмін-панель)`, content: b64 };
    const h = { headers: { 'Authorization': `token ${GITHUB_TOKEN}` } };
    if (sitePush) {
        try {
            await axios.put(`https://api.github.com/repos/${SITE_REPO}/contents/${path}`, body, h);
            return res.json({ success: true, url: `https://nadiya.pp.ua/${path}` });
        } catch (e) {
            console.error('❌ Фото в репо сайту:', ghErr(e));
            if (e.response && [401, 403, 404].includes(e.response.status)) sitePush = false;
        }
    }
    try {
        await axios.put(`https://api.github.com/repos/${GITHUB_REPO}/contents/${path}`, body, h);
        res.json({ success: true, url: `${SELF_URL}/${path}` });
    } catch (e) {
        console.error('❌ Завантаження файлу:', ghErr(e));
        res.status(500).json({ error: "Не вдалося завантажити файл" });
    }
});

const uploadCache = new Map();
let uploadCacheBytes = 0;
const UPLOAD_TYPES = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', pdf: 'application/pdf', mp4:'video/mp4', mov:'video/quicktime', webm:'video/webm' };
app.get('/uploads/:file', async (req, res) => {
    const f = String(req.params.file || '');
    const m = f.match(/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,90}\.(jpg|png|webp|gif|pdf|mp4|mov|webm)$/);
    if (!m || !GITHUB_TOKEN || !GITHUB_REPO) return res.status(404).end();
    try {
        let buf = uploadCache.get(f);
        if (!buf) {
            const r = await axios.get(`https://api.github.com/repos/${GITHUB_REPO}/contents/uploads/${f}`, {
                headers: { 'Authorization': `token ${GITHUB_TOKEN}`, 'Accept': 'application/vnd.github.raw' }, responseType: 'arraybuffer'
            });
            buf = Buffer.from(r.data);
            uploadCache.set(f, buf); uploadCacheBytes += buf.length;
            while (uploadCacheBytes > 40 * 1024 * 1024 && uploadCache.size > 1) {
                const k = uploadCache.keys().next().value; uploadCacheBytes -= uploadCache.get(k).length; uploadCache.delete(k);
            }
        }
        res.set({ 'Content-Type': UPLOAD_TYPES[m[1]], 'Cache-Control': 'public, max-age=31536000, immutable', 'Cross-Origin-Resource-Policy': 'cross-origin' }).send(buf);
    } catch (e) { res.status(404).end(); }
});

// ==========================================
// КАЛЕНДАР ЗАПИСУ ДО ЛІКАРЯ (слоти по 60 хв, Пн–Пт 09:00–18:00)
// ==========================================
function publicDoctorsList() {
    return doctorsList.map(d => ({ login: d.login, name: d.name || d.login }));
}
function isWeekday(dateStr) {
    if (typeof dateStr !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return false;
    const d = new Date(dateStr + 'T00:00:00Z');
    return Number.isFinite(d.getTime()) && d.toISOString().slice(0,10) === dateStr && d.getUTCDay() >= 1 && d.getUTCDay() <= 5;
}
function futureSlot(date,time) {
    const now = new Date();
    const today = kyivDay(now);
    const minutes = new Intl.DateTimeFormat('en-GB',{timeZone:'Europe/Kyiv',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(now);
    return (date > today || date === today && time > minutes) && Date.parse(date) - Date.parse(today) <= 60*86400000;
}

app.get('/api/doctors', (req, res) => {
    res.json(publicDoctorsList());
});

// Вільні/зайняті слоти лікаря на конкретну дату
app.post('/api/appointments/slots', authRateLimiter, (req, res) => {
    const { doctorLogin, date } = req.body;
    if (!doctorLogin || !date) return res.status(400).json({ error: "Оберіть лікаря та дату" });
    const taken = appointments
        .filter(a => a.doctorLogin === doctorLogin && a.date === date && a.status !== 'cancelled')
        .map(a => a.time);
    const slots = SLOT_TIMES.map(t => ({ time: t, taken: taken.includes(t) || !futureSlot(date,t) }));
    res.json({ date, weekday: isWeekday(date), slots });
});

// Вільні слоти лікаря на дату (список часу)
function freeSlotsFor(doctorLogin, date) {
    const taken = appointments
        .filter(a => a.doctorLogin === doctorLogin && a.date === date && a.status !== 'cancelled')
        .map(a => a.time);
    return SLOT_TIMES.filter(t => !taken.includes(t) && futureSlot(date,t));
}

// Спільна логіка бронювання прийому (сайт і бот). Кидає Error з .code при помилці.
async function bookAppointmentCore(email, doctorLogin, date, time, telegramChatId = null) {
    const fail = (code) => { const e = new Error(code); e.code = code; return e; };
    if (!email || !doctorLogin || !date || !time) throw fail('MISSING');
    const normEmail = String(email).trim().toLowerCase();
    const user = usersDB.find(u => (u.email || '').trim().toLowerCase() === normEmail);
    if (!user) throw fail('NOT_REGISTERED');
    const doctor = doctorsList.find(d => d.login === doctorLogin);
    if (!doctor) throw fail('NO_DOCTOR');
    if (!SLOT_TIMES.includes(time)) throw fail('BAD_TIME');
    if (!isWeekday(date)) throw fail('NOT_WEEKDAY');
    if (!futureSlot(date,time)) throw fail('PAST');

    if (!await syncAppointmentsFromGitHub()) throw fail('SAVE_FAILED');
    const clash = appointments.find(a => a.doctorLogin === doctorLogin && a.date === date && a.time === time && a.status !== 'cancelled');
    if (clash) throw fail('TAKEN');

    const appt = {
        id: Date.now(),
        doctorLogin,
        doctorName: doctor.name || doctorLogin,
        patientEmail: user.email,
        patientName: user.name || '',
        date, time,
        status: 'booked',
        createdAt: new Date().toISOString(),
        telegramChatId: telegramChatId ? String(telegramChatId) : null
    };
    appointments.push(appt);
    const saved = await saveAppointmentsToGitHub();
    if (!saved) throw fail('SAVE_FAILED');

    // Запам'ятовуємо Telegram пацієнта в медкартці — щоб потім слати сповіщення про зміни.
    if (telegramChatId) {
        try {
            let rec = await getPatientRecord(user.email);
            if (!rec) rec = { email: user.email, fullName: user.name || '', phone: '', birthDate: '', medicalHistory: '', consultations: [] };
            if (rec.telegramChatId !== String(telegramChatId)) { rec.telegramChatId = String(telegramChatId); await savePatientRecord(user.email, rec); }
        } catch (e) {}
    }

    await sendTelegramMessage(`📅 Новий запис на прийом · ${date} ${time}. Деталі в кабінеті.`);
    return appt;
}

const APPT_ERROR_MAP = {
    MISSING: [400, "Заповніть усі поля"],
    NOT_REGISTERED: [403, "Записатися може лише зареєстрований пацієнт"],
    NO_DOCTOR: [400, "Такого лікаря немає"],
    BAD_TIME: [400, "Некоректний час"],
    NOT_WEEKDAY: [400, "Прийом лише у робочі дні (Пн–Пт)"],
    PAST: [400, "Оберіть майбутню дату й час"],
    TAKEN: [409, "Цей час уже зайнятий, оберіть інший"],
    SAVE_FAILED: [500, "Не вдалося зберегти запис"]
};

// Бронювання слоту — лише зареєстрований пацієнт
app.post('/api/appointments/book', authRateLimiter, async (req, res) => {
    const { email, doctorLogin, date, time } = req.body;
    try {
        const appt = await bookAppointmentCore(email, doctorLogin, date, time);
        res.json({ success: true, appointment: appt });
    } catch (e) {
        const [code, message] = APPT_ERROR_MAP[e.code] || [500, "Помилка бронювання"];
        res.status(code).json({ error: message });
    }
});

// Записи конкретного пацієнта
app.post('/api/appointments/my', authRateLimiter, (req, res) => {
    const { email } = req.body;
    if (!email) return res.status(400).json({ error: "Email обов'язковий" });
    const normEmail = String(email).trim().toLowerCase();
    const list = appointments
        .filter(a => (a.patientEmail || '').toLowerCase() === normEmail)
        .sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
    res.json(list);
});

// Скасувати свій запис
app.post('/api/appointments/cancel', authRateLimiter, async (req, res) => {
    const { email, id } = req.body;
    const normEmail = String(email || '').trim().toLowerCase();
    if (!await syncAppointmentsFromGitHub()) return res.status(503).json({error:'Не вдалося оновити розклад.'});
    const appt = appointments.find(a => a.id === id && (a.patientEmail || '').toLowerCase() === normEmail);
    if (!appt) return res.status(404).json({ error: "Запис не знайдено" });
    appt.status = 'cancelled';
    if (!await saveAppointmentsToGitHub()) return res.status(503).json({error:'Запис не скасовано. Спробуйте знову.'});
    res.json({ success: true });
});

// Записи для кабінету лікаря (свої; адмін бачить усі)
app.post('/api/doctor/appointments', authRateLimiter, (req, res) => {
    const { login, password } = req.body;
    const auth = getDoctorAuth(login, password);
    if (!auth) return res.status(403).json({ error: "Невірний логін або пароль" });
    let list = appointments.filter(a => a.status !== 'cancelled');
    if (!auth.isAdmin) list = list.filter(a => a.doctorLogin === auth.login);
    list.sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
    res.json(list);
});

// Надіслати пацієнту повідомлення в Telegram про його запис (якщо знаємо його chatId).
// chatId беремо із запису або з медкартки пацієнта (де він осідає після взаємодії з ботом).
async function notifyPatientTelegram(appt, text) {
    if (!bot) return false;
    let chatId = appt.telegramChatId;
    if (!chatId && appt.patientEmail) {
        try { const rec = await getPatientRecord(appt.patientEmail); if (rec && rec.telegramChatId) chatId = rec.telegramChatId; } catch (e) {}
    }
    if (!chatId) return false;
    try { await bot.sendMessage(String(chatId), text, { parse_mode: 'HTML' }); return true; }
    catch (e) { console.error('❌ Не вдалося сповістити пацієнта:', e.message); return false; }
}

// Надіслати пацієнту лист на email через Resend (окремий від Telegram канал).
// Повертає false, якщо пошта не налаштована, немає адреси або сталася помилка.
async function sendEmail(to, subject, html) {
    if (!mailReady()) { console.warn('✉️ Email не налаштовано (сервер застосунків не готовий слати листи)'); return false; }
    if (!to) return false;
    const text = html.replace(/<br\s*\/?>|<\/(p|div|h\d|li)>/gi, '\n').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&amp;/g, '&').replace(/\n{3,}/g, '\n\n').trim();
    if (!ownMail()) {
        const sent = await relayMail({ to, subject, text: text || subject, html });
        if (!sent) console.error('Не вдалося надіслати лист через сервер застосунків');
        return sent;
    }
    if (scriptMail()) {
        try {
            const r = await axios.post(MAIL_URL, { token: MAIL_TOKEN, to, subject, text: text || subject, html }, { timeout: 25000 });
            if (r.data?.ok === true) return true;
        } catch {}
        console.error('Не вдалося надіслати лист через скрипт');
        return false;
    }
    try {
        await axios.post('https://api.resend.com/emails',
            { from: EMAIL_FROM, to: [to], subject, html },
            { headers: { Authorization: `Bearer ${EMAIL_API_KEY}`, 'Content-Type': 'application/json' } });
        return true;
    } catch (e) {
        console.error('Не вдалося надіслати лист', e.response?.status || 0);
        return false;
    }
}

// Обгортка тексту сповіщення у простий HTML-лист (переносимо \n у <br>).
function appointmentEmailHtml(bodyHtml) {
    return `<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.6;color:#1a1a1a">${bodyHtml.replace(/\n/g, '<br>')}</div>`;
}

// Лікар переносить/редагує СВІЙ запис (адмін — будь-який). Пацієнту йде сповіщення в Telegram + email.
app.post('/api/doctor/appointment/update', authRateLimiter, async (req, res) => {
    const { login, password, id, date, time } = req.body;
    const auth = getDoctorAuth(login, password);
    if (!auth) return res.status(403).json({ error: "Невірний логін або пароль" });
    if (!await syncAppointmentsFromGitHub()) return res.status(503).json({error:'Оновіть розклад і спробуйте ще раз.'});
    const appt = appointments.find(a => a.id === id && a.status !== 'cancelled');
    if (!appt) return res.status(404).json({ error: "Запис не знайдено" });
    if (!auth.isAdmin && appt.doctorLogin !== auth.login) return res.status(403).json({ error: "Це не ваш запис" });
    if (!SLOT_TIMES.includes(time)) return res.status(400).json({ error: "Некоректний час" });
    if (!isWeekday(date)) return res.status(400).json({ error: "Прийом лише у робочі дні (Пн–Пт)" });
    if (!futureSlot(date,time)) return res.status(400).json({ error: "Оберіть майбутню дату й час" });
    const clash = appointments.find(a => a.id !== id && a.doctorLogin === appt.doctorLogin && a.date === date && a.time === time && a.status !== 'cancelled');
    if (clash) return res.status(409).json({ error: "Цей час уже зайнятий, оберіть інший" });

    const oldDate = appt.date, oldTime = appt.time;
    appt.date = date; appt.time = time; appt.updatedAt = new Date().toISOString();
    const saved = await saveAppointmentsToGitHub();
    if (!saved) return res.status(500).json({ error: "Не вдалося зберегти" });

    const msg = `🔔 <b>Зміна запису на прийом — центр «Надія»</b>\n\nЛікар: <b>${appt.doctorName}</b>\nБуло: ${oldDate} о ${oldTime}\n<b>Стало: ${date} о ${time}</b>\n\nЯкщо час не підходить — напишіть нам.`;
    const notified = await notifyPatientTelegram(appt, msg);
    const emailed = await sendEmail(appt.patientEmail, 'Зміна запису на прийом — центр «Надія»', appointmentEmailHtml(msg));
    // Якщо пряме сповіщення пацієнту в Telegram не пройшло (не привʼязаний/заблокував бота) —
    // шлемо копію адміну в бот, щоб він завжди був у курсі (незалежно від того, чи пішов email).
    if (!notified) {
        const emailNote = emailed ? `✉️ Пацієнту надіслано email: ${appt.patientEmail}` : `⚠️ Пацієнта не сповіщено (ні Telegram, ні email) — попередьте вручну.`;
        await sendTelegramMessage(`ℹ️ Перенесено запис (${appt.doctorName}) на ${date} ${time}\nПацієнт: ${appt.patientEmail}\n${emailNote}`);
    }
    res.json({ success: true, notified, emailed });
});

// Лікар скасовує СВІЙ запис. Пацієнту йде сповіщення в Telegram.
app.post('/api/doctor/appointment/cancel', authRateLimiter, async (req, res) => {
    const { login, password, id } = req.body;
    const auth = getDoctorAuth(login, password);
    if (!auth) return res.status(403).json({ error: "Невірний логін або пароль" });
    if (!await syncAppointmentsFromGitHub()) return res.status(503).json({error:'Оновіть розклад і спробуйте ще раз.'});
    const appt = appointments.find(a => a.id === id);
    if (!appt) return res.status(404).json({ error: "Запис не знайдено" });
    if (!auth.isAdmin && appt.doctorLogin !== auth.login) return res.status(403).json({ error: "Це не ваш запис" });
    appt.status = 'cancelled'; appt.updatedAt = new Date().toISOString();
    const saved = await saveAppointmentsToGitHub();
    if (!saved) return res.status(500).json({ error: "Не вдалося зберегти" });

    const msg = `🔕 <b>Ваш запис скасовано — центр «Надія»</b>\n\nЛікар: <b>${appt.doctorName}</b>\nБуло: ${appt.date} о ${appt.time}\n\nЗапишіться на інший зручний час у боті або на сайті.`;
    const notified = await notifyPatientTelegram(appt, msg);
    const emailed = await sendEmail(appt.patientEmail, 'Ваш запис скасовано — центр «Надія»', appointmentEmailHtml(msg));
    if (!notified) {
        const emailNote = emailed ? `✉️ Пацієнту надіслано email: ${appt.patientEmail}` : `⚠️ Пацієнта не сповіщено (ні Telegram, ні email).`;
        await sendTelegramMessage(`ℹ️ Скасовано запис (${appt.doctorName}) ${appt.date} ${appt.time}\nПацієнт: ${appt.patientEmail}\n${emailNote}`);
    }
    res.json({ success: true, notified, emailed });
});

// ==========================================
// КАБІНЕТ ЛІКАРЯ (доступ мають усі лікарі — спільний пароль, як і для блогу)
// ==========================================
app.post('/api/doctor/patients', authRateLimiter, async (req, res) => {
    const { login, password } = req.body;
    const auth = getDoctorAuth(login,password);
    if (!auth) return res.status(403).json({error:'Увійдіть до кабінету'});
    const scope = patientScope(auth,req);
    if (scope && !scope.size) return res.json([]);
    const summaries = await listPatientSummaries(scope);
    res.json(summaries);
});

app.post('/api/doctor/patient', authRateLimiter, async (req, res) => {
    const { login, password, email } = req.body;
    const auth = getDoctorAuth(login,password);
    if (!auth) return res.status(403).json({ error: "Невірний логін або пароль" });
    if (!email) return res.status(400).json({ error: "Email обов'язковий" });

    if (!auth.isAdmin && !patientScope(auth,req).has(patientFileKey(email))) return res.status(403).json({error:'Картка доступна фахівцю, до якого записано пацієнта.'});
    const record = await getPatientRecord(email);
    if (!record) return res.status(404).json({ error: "Пацієнта не знайдено" });
    res.json(sanitizePatientRecord(record));
});

app.post('/api/doctor/patient/note', authRateLimiter, async (req, res) => {
    const { login, password, email, consultationId, doctorName, notes, prescription } = req.body;
    const noteAuth = getDoctorAuth(login, password);
    if (!noteAuth) return res.status(403).json({ error: "Невірний логін або пароль" });
    if (!email) return res.status(400).json({ error: "Email обов'язковий" });

    if (!noteAuth.isAdmin && !patientScope(noteAuth,req).has(patientFileKey(email))) return res.status(403).json({error:'Картка доступна фахівцю, до якого записано пацієнта.'});
    const record = await getPatientRecord(email);
    if (!record) return res.status(404).json({ error: "Пацієнта не знайдено" });
    if (!record.consultations) record.consultations = [];

    let consultation = record.consultations.find(c => c.id === consultationId);
    if (consultation && !noteAuth.isAdmin && (consultation.doctorLogin ? consultation.doctorLogin !== noteAuth.login : consultation.doctorName && consultation.doctorName !== noteAuth.name)) return res.status(403).json({error:'Висновок іншого фахівця доступний лише для читання.'});
    if (!consultation) {
        // Дозволяємо лікарю додати нотатку навіть без окремої оплаченої консультації
        // (наприклад, після очного прийому) — створюємо запис вручну.
        consultation = { id: Date.now(), createdAt: new Date().toISOString(), status: 'completed', amount: 0, paidAt: null };
        record.consultations.push(consultation);
    }
    // Підпис — ім'я лікаря, під яким виконано вхід (адмін може вказати ім'я вручну).
    if (!noteAuth.isAdmin) consultation.doctorLogin = noteAuth.login;
    consultation.doctorName = ((noteAuth.isAdmin && doctorName) ? doctorName : noteAuth.name).slice(0, 200);
    consultation.notes = (notes || '').slice(0, 5000);
    consultation.prescription = (prescription || '').slice(0, 5000);
    if (consultation.status === 'paid') consultation.status = 'completed';

    const saved = await savePatientRecord(email, record);
    if (!saved) return res.status(500).json({ error: "Не вдалося зберегти" });
    res.json({ success: true });
});

// Адміністратор повністю видаляє пацієнта: приватна медкартка + акаунт + його записи.
// Доступ лише для адміністратора (isAdmin), бо дія незворотна.
app.post('/api/doctor/patient/delete', authRateLimiter, async (req, res) => {
    const { login, password, email } = req.body;
    const auth = getDoctorAuth(login, password);
    if (!auth) return res.status(403).json({ error: "Невірний логін або пароль" });
    if (!auth.isAdmin) return res.status(403).json({ error: "Видаляти пацієнта може лише адміністратор" });
    if (!email) return res.status(400).json({ error: "Email обов'язковий" });

    const removed = { record: false, account: false, appointments: 0 };
    const emailLc = String(email).trim().toLowerCase();

    // 1) Приватна медична картка (PATIENTS_REPO/patients/<key>.json)
    if (GITHUB_TOKEN && PATIENTS_REPO) {
        try {
            const key = patientFileKey(email);
            const url = `https://api.github.com/repos/${PATIENTS_REPO}/contents/patients/${key}.json`;
            const getRes = await axios.get(url, { headers: { 'Authorization': `token ${GITHUB_TOKEN}` } });
            await axios.delete(url, {
                headers: { 'Authorization': `token ${GITHUB_TOKEN}` },
                data: { message: `Видалення картки пацієнта (адмін)`, sha: getRes.data.sha }
            });
            removed.record = true;
        } catch (e) { /* картки могло не бути */ }
    }

    // 2) Акаунт у публічному users.json
    try {
        await syncUsersFromGitHub();
        const before = usersDB.length;
        usersDB = usersDB.filter(u => (u.email || '').toLowerCase() !== emailLc);
        if (usersDB.length !== before) { await saveUsersToGitHub(); removed.account = true; }
    } catch (e) {}

    // 3) Його записи на прийом
    try {
        if (!await syncAppointmentsFromGitHub()) throw new Error('calendar');
        const before = appointments.length;
        appointments = appointments.filter(a => (a.patientEmail || '').toLowerCase() !== emailLc);
        removed.appointments = before - appointments.length;
        if (removed.appointments > 0) await saveAppointmentsToGitHub();
    } catch (e) {}

    res.json({ success: true, removed });
});

app.post('/api/doctor/reviews', authRateLimiter, async (req, res) => {
    const { login, password } = req.body;
    if (!getDoctorAuth(login, password)) return res.status(403).json({ error: "Невірний логін або пароль" });
    res.json(siteReviews);
});

app.post('/api/doctor/reviews/moderate', authRateLimiter, async (req, res) => {
    const { login, password, id, action } = req.body;
    if (!getDoctorAuth(login, password)) return res.status(403).json({ error: "Невірний логін або пароль" });

    const review = siteReviews.find(r => r.id === id);
    if (!review) return res.status(404).json({ error: "Відгук не знайдено" });

    if (action === 'approve') review.status = 'approved';
    else if (action === 'reject') review.status = 'rejected';
    else return res.status(400).json({ error: "Невідома дія" });

    await saveReviewsToGitHub();
    res.json({ success: true });
});

app.post('/api/doctor/verify', authRateLimiter, (req, res) => {
    const { login, password } = req.body;
    const auth = getDoctorAuth(login, password);
    if (!auth) return res.status(403).json({ error: "Невірний логін або пароль" });
    res.json({ success: true, doctorName: auth.name, isAdmin: !!auth.isAdmin, staffToken: signStaff(login.trim()) });
});

// Редагування блогу / медхабу — доступне КОЖНОМУ лікарю (getDoctorAuth); публікація
// підписується його іменем. Категорії: rehab_wife (порада медхабу) або блог news/psychology/rehab.
app.post('/api/wife-blog/verify', authRateLimiter, (req, res) => {
    const { login, password } = req.body;
    const auth = getDoctorAuth(login, password);
    if (auth) return res.json({ success: true, doctorName: auth.name, staffToken: signStaff(login) });
    res.status(403).json({ error: "Невірний логін або пароль" });
});

app.post('/api/staff/app-login', authRateLimiter, async (req, res) => {
    const { login, password } = req.body || {};
    if (!getDoctorAuth(login, password)) return res.status(403).json({ error: "Сесія закінчилась — увійдіть знову" });
    try {
        const r = await axios.post('https://family-radar-server.onrender.com/nadiya/api/login', { login, password }, { timeout: 60000, validateStatus: () => true });
        res.status(r.status).json(r.data);
    } catch (e) { res.status(502).json({ error: "Застосунок недоступний" }); }
});

app.post('/api/wife-blog', authRateLimiter, async (req, res) => {
    const { login, password, title, content, category } = req.body;
    const auth = getDoctorAuth(login, password);
    if (!auth) return res.status(403).json({ error: "Доступ лише для лікаря або адміністратора" });
    if (!title || !title.trim() || !content || !content.trim()) {
        return res.status(400).json({ error: "Заголовок і текст обов'язкові" });
    }
    const cat = ['rehab_wife', 'news', 'psychology', 'rehab'].includes(category) ? category : 'rehab_wife';
    // Порада терапевта (rehab_wife) — свій банер медхабу; решта — через pickBanner
    // (стаття про рак → банер «Голос проти раку», інакше — банер категорії «Надія»).
    const bannerUrl = cat === 'rehab_wife'
        ? 'banner_medhub_1.svg'
        : pickBanner(cat, title, content);
    const article = {
        id: Date.now(),
        isWifeTip: cat === 'rehab_wife',
        category: cat,
        title: String(title).trim().slice(0, 300),
        content: String(content).trim().slice(0, 20000),
        author: auth.name,
        date: new Date().toLocaleDateString('uk-UA'),
        imageUrl: bannerUrl
    };
    aiBlogPosts.unshift(article);
    await saveBlogToGitHub();
    res.json({ success: true });
});

// Кабінет власника: згенерувати новини зараз (не чекаючи 08:00/20:00)
let blogGenRunning = false;
app.post('/api/admin/blog/generate', authRateLimiter, (req, res) => {
    const { login, password } = req.body || {};
    if (!isValidWifeAuth(login, password)) return res.status(403).json({ error: "Доступ лише для адміністратора" });
    if (blogGenRunning) return res.json({ success: true, running: true });
    blogGenRunning = true;
    Promise.resolve().then(fetchAndRewriteBlog).catch(e => console.error('Генерація з кабінету:', e.message)).finally(() => { blogGenRunning = false; });
    res.json({ success: true, started: true });
});

app.post('/api/wife-blog/delete', authRateLimiter, async (req, res) => {
    const { login, password, id } = req.body;
    if (!getDoctorAuth(login, password)) {
        return res.status(403).json({ error: "Доступ лише для лікаря або адміністратора" });
    }
    aiBlogPosts = aiBlogPosts.filter(p => p.id !== id);
    await saveBlogToGitHub();
    res.json({ success: true });
});

// ==========================================
// 7. ЗАПУСК СЕРВЕРА
// ==========================================

let visits = { days: {}, recent: [] }, visitsSha = '', visitsDirty = false;
const visitSeen = new Map();
async function loadVisits() {
    if (!GITHUB_TOKEN || !PATIENTS_REPO) return;
    try {
        const r = await axios.get(`https://api.github.com/repos/${PATIENTS_REPO}/contents/visits.json`, { headers: { 'Authorization': `token ${GITHUB_TOKEN}` } });
        const v = JSON.parse(Buffer.from(r.data.content, 'base64').toString('utf8'));
        visitsSha = r.data.sha;
        visits.days = Object.assign(v.days || {}, visits.days);
        visits.recent = (visits.recent || []).concat(v.recent || []).slice(0, 300);
    } catch (e) {}
}
async function saveVisits() {
    if (!visitsDirty || !GITHUB_TOKEN || !PATIENTS_REPO) return;
    visitsDirty = false;
    const url = `https://api.github.com/repos/${PATIENTS_REPO}/contents/visits.json`, h = { headers: { 'Authorization': `token ${GITHUB_TOKEN}` } };
    const content = Buffer.from(JSON.stringify(visits), 'utf8').toString('base64');
    for (let i = 0; i < 2; i++) {
        try {
            if (!visitsSha || i) { try { visitsSha = (await axios.get(url, h)).data.sha; } catch (e) { visitsSha = ''; } }
            const r = await axios.put(url, { message: 'Відвідування сайту', content, sha: visitsSha || undefined }, h);
            visitsSha = r.data.content.sha; return;
        } catch (e) {}
    }
    visitsDirty = true;
}
function kyivDay(d) { return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Kyiv' }).format(d); }
function kyivHour(d) { return +new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Kyiv', hour: '2-digit', hour12: false }).format(d) % 24; }
function uaInfo(ua) {
    const dev = /iPad|Tablet|SM-T|Tab(?!le)/i.test(ua) ? 'Планшет' : /Mobi|Android|iPhone/i.test(ua) ? 'Телефон' : 'Комп\u2019ютер';
    const os = /Windows/i.test(ua) ? 'Windows' : /iPhone|iPad|iOS/i.test(ua) ? 'iPhone / iPad' : /Android/i.test(ua) ? 'Android' : /Mac OS/i.test(ua) ? 'Mac' : /Linux/i.test(ua) ? 'Linux' : 'Інше';
    const br = /Viber/i.test(ua) ? 'Вайбер' : /Telegram/i.test(ua) ? 'Телеграм' : /FBAN|FBAV|Instagram/i.test(ua) ? 'Фейсбук / Інстаграм' : /Edg\//i.test(ua) ? 'Edge' : /OPR\//i.test(ua) ? 'Opera' : /SamsungBrowser/i.test(ua) ? 'Samsung' : /Firefox/i.test(ua) ? 'Firefox' : /Chrome/i.test(ua) ? 'Chrome' : /Safari/i.test(ua) ? 'Safari' : 'Інший';
    return { dev, os, br };
}
function visitSource(ref, utm) {
    const s = String(utm || '').toLowerCase() + ' ' + String(ref || '').toLowerCase();
    if (!s.trim()) return 'Прямий захід';
    const m = [['google', 'Google'], ['facebook', 'Фейсбук'], ['fb.', 'Фейсбук'], ['instagram', 'Інстаграм'], ['t.me', 'Телеграм'], ['telegram', 'Телеграм'], ['tiktok', 'ТікТок'], ['youtube', 'Ютуб'], ['viber', 'Вайбер'], ['bing', 'Bing'], ['duckduckgo', 'DuckDuckGo'], ['ukr.net', 'Ukr.net'], ['meta.ua', 'Meta.ua'], ['nadiya-apps', 'Застосунки'], ['radar', 'Застосунки']];
    for (const [k, n] of m) if (s.includes(k)) return n;
    try { return new URL(String(ref)).hostname.replace(/^www\./, '').slice(0, 40); } catch (e) { return String(utm).slice(0, 40) || 'Інше'; }
}
const TZ_PLACE = { 'Europe/Kiev': 'Україна', 'Europe/Kyiv': 'Україна', 'Europe/Uzhgorod': 'Україна', 'Europe/Zaporozhye': 'Україна', 'Europe/Simferopol': 'Україна', 'Europe/Warsaw': 'Польща', 'Europe/Berlin': 'Німеччина', 'Europe/Prague': 'Чехія', 'Europe/London': 'Велика Британія', 'Europe/Rome': 'Італія', 'Europe/Madrid': 'Іспанія', 'Europe/Paris': 'Франція', 'Europe/Vienna': 'Австрія', 'Europe/Bratislava': 'Словаччина', 'Europe/Budapest': 'Угорщина', 'Europe/Bucharest': 'Румунія', 'Europe/Chisinau': 'Молдова', 'Europe/Vilnius': 'Литва', 'Europe/Riga': 'Латвія', 'Europe/Tallinn': 'Естонія', 'Europe/Amsterdam': 'Нідерланди', 'Europe/Brussels': 'Бельгія', 'Europe/Dublin': 'Ірландія', 'Europe/Lisbon': 'Португалія', 'Europe/Stockholm': 'Швеція', 'Europe/Oslo': 'Норвегія', 'Europe/Helsinki': 'Фінляндія', 'Europe/Copenhagen': 'Данія', 'Europe/Zurich': 'Швейцарія', 'Europe/Istanbul': 'Туреччина', 'Asia/Jerusalem': 'Ізраїль', 'America/New_York': 'США', 'America/Chicago': 'США', 'America/Los_Angeles': 'США', 'America/Denver': 'США', 'America/Toronto': 'Канада', 'Europe/Moscow': 'росія' };
const COUNTRY_UA = { UA: 'Україна', PL: 'Польща', DE: 'Німеччина', CZ: 'Чехія', GB: 'Велика Британія', IT: 'Італія', ES: 'Іспанія', FR: 'Франція', AT: 'Австрія', SK: 'Словаччина', HU: 'Угорщина', RO: 'Румунія', MD: 'Молдова', LT: 'Литва', LV: 'Латвія', EE: 'Естонія', NL: 'Нідерланди', BE: 'Бельгія', IE: 'Ірландія', PT: 'Португалія', SE: 'Швеція', NO: 'Норвегія', FI: 'Фінляндія', DK: 'Данія', CH: 'Швейцарія', TR: 'Туреччина', IL: 'Ізраїль', US: 'США', CA: 'Канада', RU: 'росія', BY: 'Білорусь' };
const BOT_RE = /bot|crawl|spider|slurp|headless|lighthouse|preview|python|curl|wget|axios|node-fetch|monitor|uptime/i;
const visitLimiter = rateLimit({ windowMs: 60 * 1000, max: 60, standardHeaders: true, legacyHeaders: false });
app.post('/api/hit', visitLimiter, express.text({ type: '*/*', limit: '4kb' }), (req, res) => {
    res.status(204).end();
    const ua = String(req.headers['user-agent'] || '');
    if (!ua || BOT_RE.test(ua)) return;
    let b = {}; try { b = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {}); } catch (e) { return; }
    if (b?.consent !== true || !['/','/contacts','/blog','/medical_hub','/apps','/music','/music-new','/privacy_policy','/public_offer'].includes(b.p)) return;
    let path = String(b.p || '/').split(/[?#]/)[0].slice(0, 120).replace(/\/index\.html$/, '/').replace(/\.html$/, '');
    if (!path.startsWith('/') || /18gv1fo83aca9rlf7jz7rvqu/.test(path)) return;
    const now = new Date(), day = kyivDay(now);
    const ip = req.ip || '';
    const vid = crypto.createHmac('sha256', SESS_KEY).update('v|' + day + '|' + ip + '|' + ua).digest('base64').slice(0, 10);
    const pv = vid + '|' + path;
    if (visitSeen.get(pv) > Date.now() - 30 * 60000) return;
    visitSeen.set(pv, Date.now());
    if (visitSeen.size > 20000) visitSeen.clear();
    const cc = String(req.headers['cf-ipcountry'] || '').toUpperCase();
    const place = COUNTRY_UA[cc] || TZ_PLACE[String(b.tz || '')] || (cc && cc !== 'XX' ? cc : (b.tz ? String(b.tz).split('/')[0] === 'Europe' ? 'Європа (інше)' : 'Інше' : 'Невідомо'));
    const { dev, os, br } = uaInfo(ua);
    const src = b.int ? null : visitSource(b.r, b.u);
    const d = visits.days[day] || (visits.days[day] = { v: 0, u: [], n: 0, pages: {}, src: {}, dev: {}, os: {}, br: {}, geo: {}, h: new Array(24).fill(0) });
    d.v++; d.h[kyivHour(now)]++;
    d.pages[path] = (d.pages[path] || 0) + 1;
    const first = !d.u.includes(vid);
    if (first) {
        d.u.push(vid);
        if (b.n) d.n++;
        d.dev[dev] = (d.dev[dev] || 0) + 1; d.os[os] = (d.os[os] || 0) + 1; d.br[br] = (d.br[br] || 0) + 1; d.geo[place] = (d.geo[place] || 0) + 1;
    }
    if (src && first) d.src[src] = (d.src[src] || 0) + 1;
    visits.recent.unshift({ t: now.toISOString(), id: vid, p: path, s: src || '', d: dev, o: os, b: br, g: place, w: String(b.w || '').slice(0, 12) });
    visits.recent = visits.recent.slice(0, 300);
    const keys = Object.keys(visits.days).sort();
    while (keys.length > 120) delete visits.days[keys.shift()];
    visitsDirty = true;
});
app.post('/api/admin/visits', authRateLimiter, (req, res) => {
    const { login, password } = req.body || {};
    if (!isValidWifeAuth(login, password)) return res.status(403).json({ error: "Доступ лише для адміністратора" });
    const days = {};
    for (const [k, d] of Object.entries(visits.days)) days[k] = Object.assign({}, d, { u: d.u.length });
    res.json({ days, recent: visits.recent.slice(0, 200), today: kyivDay(new Date()) });
});
setInterval(saveVisits, 5 * 60 * 1000);
process.on('SIGTERM', () => { saveVisits().finally(() => process.exit(0)); setTimeout(() => process.exit(0), 8000); });
loadVisits();

app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    const status = err.status === 413 || err.code === 'LIMIT_FILE_SIZE' ? 413 : err instanceof multer.MulterError || err.status === 400 ? 400 : 500;
    res.status(status).json({error:status === 413 ? 'Дані завеликі' : status === 400 ? 'Перевірте формат даних' : 'Помилка сервера'});
});

const PORT = process.env.PORT || 10000;

Promise.all([syncBlogFromGitHub(), fetchMusicFromDrive(), syncUsersFromGitHub(), syncReviewsFromGitHub(), syncSiteContentFromGitHub(), syncAppointmentsFromGitHub(), syncDoctorsFromGitHub()]).then(() => {
    migrateCategoryBanners().catch(e => console.error('Помилка міграції банерів:', e.message));
    checkRelay();
    app.listen(PORT, '0.0.0.0', () => {
        console.log(`🚀 Сервер успішно запущено на порту ${PORT}`);

        setTimeout(() => fetchAndRewriteBlog(true), 30000);
        // перевірка ключа Groq при старті (видно в журналі Рендера)
        if (GROQ_API_KEY) axios.get('https://api.groq.com/openai/v1/models', { headers: { 'Authorization': `Bearer ${GROQ_API_KEY}` }, timeout: 15000 })
            .then(r => console.log(`🤖 Ключ Groq працює (моделей доступно: ${(r.data.data || []).length})`))
            .catch(e => console.error(`❌ Ключ Groq не працює: ${e.response ? e.response.status + ' ' + JSON.stringify(e.response.data).slice(0, 150) : e.message}`));

        function scheduleChecks() {
            const now = new Date();
            const kyivTime = new Date(now.toLocaleString("en-US", { timeZone: "Europe/Kiev" }));
            const currentHour = kyivTime.getHours();
            const currentMinutes = kyivTime.getMinutes();

            if ((currentHour === 8 && currentMinutes < 5) || (currentHour === 20 && currentMinutes < 5)) {
                console.log(`🕒 Запуск генерації блогу о ${currentHour}:00 (Київ)`);
                fetchAndRewriteBlog();
            }
        }
        setInterval(scheduleChecks, 5 * 60 * 1000);
        console.log("⏰ Налаштовано перевірку щодня о 08:00 та 20:00 (Київський час)");
    });
});
