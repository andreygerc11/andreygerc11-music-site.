(function () {
    if (window.__hzCms) return;
    window.__hzCms = 1;
    const API = 'https://andreygerc11-music-site.onrender.com';
    const KEY = 'nadiya_admin_creds';

    let creds = null;
    try { creds = JSON.parse(sessionStorage.getItem(KEY)); if (!creds || !creds.staffToken) creds = null; } catch (e) {}
    if (creds && !window.hzIdle) { const s = document.createElement('script'); s.src = '/idle.js'; document.head.appendChild(s); }
    const wantEdit = !!creds && /#edit\b/.test(location.hash);
    const isP = /\/p(\.html)?$/.test(location.pathname);
    const slug = (new URLSearchParams(location.search).get('s') || '').replace(/[^a-z0-9_-]/gi, '').slice(0, 40);
    const page = isP ? 'pg_' + slug : ((location.pathname.replace(/\/+$/, '/index').replace(/\.html$/, '').replace(/^\//, '') || 'index').replace(/[^a-zA-Z0-9_-]/g, '_'));
    const SKIP = /^(SCRIPT|STYLE|NOSCRIPT|TEXTAREA|INPUT|SELECT|OPTION|SVG|PATH|CODE|PRE|IFRAME|VIDEO|AUDIO|CANVAS|TEMPLATE|HEAD|TITLE|META|LINK)$/;
    const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const safeUrl = value => {
        let raw = String(value || '').trim();
        if (!raw || /[\x00-\x1f\\]/.test(raw)) return '';
        if (/^[\w.-]+\.[a-z]{2,}(?:\/|$)/i.test(raw) && !/\.html?$/i.test(raw)) raw = 'https://' + raw;
        try {
            const u = new URL(raw,location.href);
            return ['http:','https:','tel:','mailto:'].includes(u.protocol) && !u.username && !u.password ? raw : '';
        } catch { return ''; }
    };

    function hash(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0).toString(16); }
    function domPath(el) {
        const parts = [];
        while (el && el !== document.body && el.nodeType === 1) {
            if (el.id) { parts.unshift('#' + el.id); break; }
            let i = 1, s = el;
            while ((s = s.previousElementSibling)) if (s.tagName === el.tagName) i++;
            parts.unshift(el.tagName.toLowerCase() + i);
            el = el.parentElement;
        }
        return parts.join('>');
    }
    const ownTexts = el => [...el.childNodes].filter(n => n.nodeType === 3 && n.nodeValue.trim());
    const ownText = el => ownTexts(el).map(n => n.nodeValue).join(' ').replace(/\s+/g, ' ').trim();
    function setOwnText(el, v) {
        const t = ownTexts(el);
        if (!t.length) { el.appendChild(document.createTextNode(v)); return; }
        const lead = (t[0].nodeValue.match(/^\s*/) || [''])[0], tail = (t[t.length - 1].nodeValue.match(/\s*$/) || [''])[0];
        t[0].nodeValue = lead + v + tail;
        for (let i = 1; i < t.length; i++) t[i].nodeValue = ' ';
    }
    function setSegs(el, arr) {
        ownTexts(el).forEach((n, i) => {
            if (arr[i] == null) return;
            const lead = (n.nodeValue.match(/^\s*/) || [''])[0], tail = (n.nodeValue.match(/\s*$/) || [''])[0];
            n.nodeValue = lead + arr[i] + tail;
        });
    }
    const unpack = v => { if (typeof v !== 'string' || v[0] !== '{') return { v: v }; try { const o = JSON.parse(v); return o && typeof o === 'object' ? o : { v: v }; } catch (e) { return { v: v }; } };
    const orig = {}, origSrc = {};
    const origH = el => hash((orig[el.dataset.hzT] || []).join('\n'));
    const srcH = el => hash(origSrc[el.dataset.hzI || el.dataset.hzG] || '');
    const blocked = el => !!el.closest('#hzCmsBar,#hzCmsDlg,.hz-tools,[data-no-cms],.hz-shape,#hzProps,#hzBox,#hzSel,#hzGhost');

    function tagAll() {
        document.body.querySelectorAll('*').forEach(el => {
            if (SKIP.test(el.tagName) || blocked(el) || el.closest('.hz-block')) return;
            yk(el);
            if (el.children.length && ownTexts(el).length) { el.__hzHtml = el.innerHTML; el.__hzRich = richOk(el); }
            if (el.hasAttribute('data-cms') || ownTexts(el).length) {
                el.dataset.hzT = el.getAttribute('data-cms') || 'a:' + page + ':' + hash(domPath(el));
                if (!el.hasAttribute('data-cms')) orig[el.dataset.hzT] = ownTexts(el).map(n => n.nodeValue.replace(/\s+/g, ' ').trim());
            }
            if (el.tagName === 'IMG') { el.dataset.hzI = el.getAttribute('data-cms-img') || 'i:' + page + ':' + hash(domPath(el)); origSrc[el.dataset.hzI] = el.getAttribute('src') || ''; }
            if (el.tagName === 'VIDEO') { el.dataset.hzI = 'i:' + page + ':' + hash(domPath(el)); origSrc[el.dataset.hzI] = el.getAttribute('src') || ''; }
            if (el.tagName === 'A') el.dataset.hzH = 'h:' + page + ':' + hash(domPath(el));
            const st = el.getAttribute('style') || '';
            if (/background(-image)?\s*:[^;]*url\(/i.test(st) || (el.tagName !== 'BODY' && /url\(/.test(getComputedStyle(el).backgroundImage) && el.offsetWidth > 60)) {
                el.dataset.hzG = 'g:' + page + ':' + hash(domPath(el));
                origSrc[el.dataset.hzG] = getComputedStyle(el).backgroundImage;
            }
        });
        topSections().forEach(el => { if (!el.dataset.hzSec) el.dataset.hzSec = el.id ? 'id_' + el.id : 's' + hash(domPath(el)); });
    }
    let fbHost;
    function topSections() {
        const list = [...document.querySelectorAll('section,header,footer,.hz-block')]
            .filter(el => !blocked(el) && !(el.parentElement && el.parentElement.closest('section,header,footer,.hz-block')));
        if (fbHost === undefined) {
            fbHost = null;
            const mains = [...document.querySelectorAll('main,article')].filter(m => !blocked(m) && !m.closest('section,header,footer') && !m.querySelector('section'));
            if (mains.length) {
                const m = mains.filter(x => x.id !== 'hzPage').sort((a, b) => b.textContent.length - a.textContent.length)[0];
                let c = m; while (c && c.children.length === 1 && c.firstElementChild.children.length > 1) c = c.firstElementChild;
                if (c && c.children.length >= 2) fbHost = c;
            }
        }
        if (fbHost === null && !list.some(el => !el.classList.contains('hz-block'))) {
            let best = 0;
            document.querySelectorAll('body>div,body>div>div').forEach(c => {
                if (blocked(c) || c.closest('nav') || c.id === 'hzPage') return;
                const n = [...c.children].filter(k => !SKIP.test(k.tagName) && k.textContent.trim()).length;
                if (n > best && n >= 2) { best = n; fbHost = c; }
            });
        }
        if (!fbHost) return list;
        const own = [...fbHost.children].filter(k => !SKIP.test(k.tagName) && !blocked(k) && !k.classList.contains('hz-block') && k.tagName !== 'NAV' && (k.textContent.trim() || k.querySelector('img')));
        return own.concat(list);
    }

    let content = {};
    const J = (k, d) => { try { return content[k] ? JSON.parse(content[k]) : d; } catch (e) { return d; } };
    let blocks = [];
    const pv = {};

    // ---- блоки ----
    function ytId(u) { const m = String(u || '').match(/(?:youtu\.be\/|v=|embed\/|shorts\/)([\w-]{11})/); return m ? m[1] : null; }
    function inline(t) {
        return esc(t).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/(^|[\s(])\*(?!\s)(.+?)\*(?=[\s).,!?:;]|$)/g, '$1<i>$2</i>')
            .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (m, a, u) => '<a href="' + esc(safeUrl(u.replace(/&amp;/g, '&'))) + '">' + a + '</a>');
    }
    function fmt(t) {
        return String(t || '').replace(/\r/g, '').split(/\n\s*\n/).map(p => {
            const lines = p.split('\n');
            if (lines.every(l => /^\s*[-•]\s+/.test(l))) return '<ul>' + lines.map(l => '<li>' + inline(l.replace(/^\s*[-•]\s+/, '')) + '</li>').join('') + '</ul>';
            if (lines.every(l => /^\s*\d+[.)]\s+/.test(l))) return '<ol>' + lines.map(l => '<li>' + inline(l.replace(/^\s*\d+[.)]\s+/, '')) + '</li>').join('') + '</ol>';
            return '<p>' + lines.map(inline).join('<br>') + '</p>';
        }).join('');
    }
    const img = (u, cls) => u ? '<img class="' + cls + '" src="' + esc(pv[u] || u) + '" alt="" loading="lazy">' : '';
    const btn = (t, u) => t && u ? '<a class="hz-bb" href="' + esc(safeUrl(u)) + '">' + esc(t) + '</a>' : '';
    function renderBlock(b) {
        const s = document.createElement('section');
        s.className = 'hz-block hz-t-' + (b.type || 'any') + ' hz-p-' + (b.pad || 'm');
        s.dataset.hzBlock = b.id; s.dataset.hzSec = 'blk_' + b.id;
        if (b.bg) s.style.background = b.bg;
        if (b.color) s.style.color = b.color;
        const al = b.align === 'center' ? 'center' : b.align === 'right' ? 'right' : 'left';
        const head = (b.title ? '<h2>' + esc(b.title) + '</h2>' : '');
        const body = (b.text ? '<div class="hz-bt">' + fmt(b.text) + '</div>' : '');
        const v = ytId(b.video), vid = v ? '<div class="hz-vid"><iframe src="https://www.youtube.com/embed/' + v + '" allowfullscreen loading="lazy"></iframe></div>' : '';
        let h;
        if (b.type === 'space') h = '<div style="height:' + ({ s: 24, m: 56, l: 110 }[b.pad] || 56) + 'px"></div>' + (b.line === 'yes' ? '<hr class="hz-hr">' : '');
        else if (b.type === 'quote') h = '<blockquote class="hz-q">' + fmt(b.text) + (b.title ? '<cite>— ' + esc(b.title) + '</cite>' : '') + '</blockquote>';
        else if (b.type === 'cards') {
            const items = Array.isArray(b.items) ? b.items : [];
            h = head + body + '<div class="hz-cards" style="--cols:' + (+b.cols || 3) + '">' + items.map(it => '<div class="hz-card">' + img(it.img, 'hz-ci') +
                (it.title ? '<h3>' + esc(it.title) + '</h3>' : '') + (it.text ? '<div class="hz-bt">' + fmt(it.text) + '</div>' : '') + btn(it.btn, it.url) + '</div>').join('') + '</div>' + btn(b.btn, b.url);
        } else if (b.img && (b.imgPos === 'left' || b.imgPos === 'right')) {
            h = '<div class="hz-split' + (b.imgPos === 'right' ? ' rev' : '') + '"><div>' + img(b.img, 'hz-im') + '</div><div>' + head + body + vid + btn(b.btn, b.url) + '</div></div>';
        } else h = img(b.img, 'hz-im') + head + body + vid + btn(b.btn, b.url);
        s.innerHTML = '<div class="hz-bw" style="text-align:' + al + '">' + h + '</div>';
        return s;
    }
    function placeBlock(el, after) {
        const ref = after && document.querySelector('[data-hz-sec="' + after + '"]');
        if (ref) { ref.after(el); return; }
        const host = document.getElementById('hzPage');
        if (host) { host.appendChild(el); return; }
        topSections(); if (fbHost) { fbHost.appendChild(el); return; }
        const foot = [...document.querySelectorAll('footer')].pop();
        if (foot) foot.before(el); else document.body.appendChild(el);
    }
    function blockCss() {
        const s = document.createElement('style');
        s.textContent = '.hz-block{position:relative;box-sizing:border-box}.hz-p-s{padding:24px 20px}.hz-p-m{padding:56px 20px}.hz-p-l{padding:100px 20px}.hz-t-space{padding:0 20px}' +
            '.hz-bw{max-width:1000px;margin:0 auto}.hz-block img{max-width:100%;border-radius:16px;display:inline-block}.hz-im{margin:0 0 18px}' +
            '.hz-block h2{font-size:clamp(1.6rem,4vw,2.4rem);margin:0 0 14px;line-height:1.2}.hz-block h3{font-size:1.2rem;margin:10px 0 8px}' +
            '.hz-bt{line-height:1.75;opacity:.92}.hz-bt p{margin:0 0 12px}.hz-bt ul,.hz-bt ol{margin:0 0 12px;padding-left:22px;text-align:left;display:inline-block}.hz-bt a{color:var(--accent,#20c997)}' +
            '.hz-vid{position:relative;padding-top:56.25%;margin:18px 0}.hz-vid iframe{position:absolute;inset:0;width:100%;height:100%;border:0;border-radius:14px}' +
            '.hz-bb{display:inline-block;margin-top:16px;padding:14px 28px;border-radius:60px;background:var(--accent,#20c997);color:#04140f!important;font-weight:800;text-decoration:none}' +
            '.hz-split{display:grid;grid-template-columns:1fr 1fr;gap:36px;align-items:center}.hz-split.rev>div:first-child{order:2}.hz-split .hz-im{margin:0}' +
            '.hz-cards{display:grid;grid-template-columns:repeat(var(--cols),1fr);gap:20px;margin-top:20px}.hz-card{background:rgba(127,127,127,.09);border:1px solid rgba(127,127,127,.2);border-radius:18px;padding:20px}.hz-ci{width:100%;aspect-ratio:16/10;object-fit:cover;margin-bottom:8px}' +
            '.hz-q{margin:0 auto;max-width:760px;font-size:1.3rem;font-style:italic;line-height:1.6;border-left:4px solid var(--accent,#20c997);padding:6px 0 6px 22px;text-align:left}.hz-q cite{display:block;margin-top:10px;font-size:1rem;opacity:.75;font-style:normal}' +
            '.hz-hr{border:0;border-top:1px solid rgba(127,127,127,.35);margin:0}' +
            '@media(max-width:760px){.hz-split{grid-template-columns:1fr}.hz-split.rev>div:first-child{order:0}.hz-cards{grid-template-columns:1fr}}';
        document.head.appendChild(s);
    }

    function applyTheme(t) {
        if (!t) return;
        const fonts = [t.font, t.head].filter(Boolean);
        if (fonts.length) {
            const l = document.createElement('link'); l.rel = 'stylesheet';
            l.href = 'https://fonts.googleapis.com/css2?' + fonts.map(f => 'family=' + encodeURIComponent(f).replace(/%20/g, '+') + ':wght@400;600;700;800;900').join('&') + '&display=swap';
            document.head.appendChild(l);
        }
        let css = '';
        if (t.accent) css += ':root{--accent:' + t.accent + ';--accent-dark:' + t.accent + '}';
        if (t.bg) css += 'body{background:' + t.bg + '!important}';
        if (t.text) css += 'body{color:' + t.text + '}';
        if (t.font) css += 'body,p,li,a,button,span,div,label,input,textarea{font-family:"' + t.font + '",system-ui,sans-serif}';
        if (t.head) css += 'h1,h2,h3,h4,.display-text,.logo{font-family:"' + t.head + '",serif!important}';
        if (t.size) css += 'html{font-size:' + (+t.size || 100) + '%}';
        if (t.css) css += t.css;
        const s = document.createElement('style'); s.id = 'hzTheme'; s.textContent = css; document.head.appendChild(s);
    }
    function applyMeta() {
        const t = content['m:' + page + ':t'], d = content['m:' + page + ':d'];
        if (t) document.title = t;
        if (d) { let m = document.querySelector('meta[name="description"]'); if (!m) { m = document.createElement('meta'); m.name = 'description'; document.head.appendChild(m); } m.content = d; }
    }

    // ---- застосувати збережене ----
    const moved = [];
    function findEl(k, attr, o, hf) {
        let el = document.querySelector('[' + attr + '="' + k + '"]');
        if (!o || (el && hf(el) === o)) return el;
        const c = [...document.querySelectorAll('[' + attr + '^="' + k.split(':').slice(0, 2).join(':') + ':"]')].filter(x => hf(x) === o && !(x.getAttribute(attr) in content));
        if (c.length === 1) { moved.push([k, c[0].getAttribute(attr)]); return c[0]; }
        return null;
    }
    function applyTextVal(el, p) {
        if (p.md != null) { setMd(el, p.md); el.dataset.hzEmpty = el.textContent.trim() ? '' : '1'; return; }
        if (Array.isArray(p.seg)) setSegs(el, p.seg); else setOwnText(el, String(p.v == null ? '' : p.v));
        el.dataset.hzEmpty = ownText(el) ? '' : '1';
    }
    function applyImgVal(im, p) {
        if ((p.v || p.u) && im.tagName === 'VIDEO') { im.src = p.u || p.v; }
        else if (p.v || p.u) { im.src = p.u || p.v; im.removeAttribute('srcset'); const pic = im.closest('picture'); if (pic) pic.querySelectorAll('source').forEach(s => s.remove()); }
        if (p.alt != null) im.alt = p.alt;
        im.dataset.hzOff = p.hide ? '1' : '';
    }
    function applyAll() {
        const pre = ':' + page + ':';
        Object.keys(content).forEach(k => {
            const p = unpack(content[k]);
            if (k.indexOf('a' + pre) === 0) { const el = findEl(k, 'data-hz-t', p.o, origH); if (el && !el.hasAttribute('data-cms')) applyTextVal(el, p); }
            else if (k.indexOf('i' + pre) === 0) { const el = findEl(k, 'data-hz-i', p.o, srcH); if (el) applyImgVal(el, p); }
            else if (k.indexOf('g' + pre) === 0) { const el = findEl(k, 'data-hz-g', p.o, srcH); if (el && p.u) el.style.backgroundImage = 'url("' + (p.u).replace(/"/g, '%22') + '")'; }
            else if (k.indexOf('h' + pre) === 0 && content[k]) { const a = document.querySelector('[data-hz-h="' + k + '"]'); if (a) a.setAttribute('href', safeUrl(content[k])); }
        });
        document.querySelectorAll('[data-cms]').forEach(el => {
            const v = content[el.getAttribute('data-cms')];
            if (typeof v === 'string') { el.textContent = v; el.dataset.hzEmpty = v ? '' : '1'; }
        });
        document.querySelectorAll('[data-cms-img]').forEach(el => {
            const u = content[el.getAttribute('data-cms-img')];
            if (u && safeUrl(u)) el.src = u;
        });
        blocks = J('b:' + page, []);
        if (!Array.isArray(blocks)) blocks = [];
        blocks.forEach(b => placeBlock(renderBlock(b), b.after));
        const order = J('o:' + page, null);
        if (Array.isArray(order) && order.length) {
            const groups = new Map();
            topSections().forEach(el => { const p = el.parentElement; if (!groups.has(p)) groups.set(p, []); groups.get(p).push(el); });
            groups.forEach(kids => {
                const idx = el => { const i = order.indexOf(el.dataset.hzSec); return i < 0 ? 1e6 + kids.indexOf(el) : i; };
                const sorted = [...kids].sort((a, b) => idx(a) - idx(b));
                const marks = kids.map(k => { const c = document.createComment('hz'); k.before(c); return c; });
                marks.forEach((m, i) => { m.replaceWith(sorted[i]); });
            });
        }
        applyStyles(); loadShapes(); drawShapes(); playBtns();
        hiddenApply();
    }
    const secState = el => content['x:' + page + ':' + el.dataset.hzSec] || '';
    function hiddenApply() {
        topSections().forEach(el => {
            const st = secState(el);
            el.classList.toggle('hz-hidden', st === '1');
            if (st === '1' || st === '2') { if (!editing || st === '2') { el.style.display = 'none'; el.dataset.hzOurHide = '1'; } }
            else if (el.dataset.hzOurHide) { el.style.display = ''; delete el.dataset.hzOurHide; }
        });
        document.querySelectorAll('[data-hz-empty="1"],img[data-hz-off="1"]').forEach(el => { if (!editing) el.style.display = 'none'; });
        const r = document.getElementById('hzRestore'); if (r) { const n = topSections().filter(el => secState(el) === '2').length; r.style.display = n ? '' : 'none'; r.textContent = '♻ Видалені (' + n + ')'; }
    }

    // ================= редагування =================
    let editing = false, preview = false;
    const changed = Object.create(null);
    let baseline = {};
    const draftKey = 'hz_draft_2:' + page;
    function remember() {
        const keys = Object.keys(changed);
        const b = document.getElementById('hzSave');
        if (b) {
            b.textContent = 'Зберегти (' + keys.length + ')';
            b.classList.toggle('dirty', !!keys.length);
        }
        try {
            if (!keys.length) sessionStorage.removeItem(draftKey);
            else sessionStorage.setItem(draftKey, JSON.stringify({ changed, expected: Object.fromEntries(keys.map(k => [k, baseline[k] ?? null])) }));
        } catch { msg('Тимчасову копію зберегти не вдалося. Завантажте чернетку.'); }
    }
    function backup() {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(new Blob([JSON.stringify(changed,null,2)],{type:'application/json'}));
        a.download = page + '-draft.json';
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href),1000);
    }
    function mark(k, v) {
        changed[k] = v; if (v === null) delete content[k]; else content[k] = v;
        if ((baseline[k] ?? null) === v) delete changed[k];
        msg(Object.keys(changed).length ? 'Є незбережені зміни' : 'Немає змін');
        remember();
    }
    function msg(t) { const m = document.getElementById('hzMsg'); if (m) m.textContent = t; }
    function editCss() {
        const s = document.createElement('style');
        s.textContent = `
        body.hz-edit:not(.hz-view) [data-hz-t]:hover,body.hz-edit:not(.hz-view) [data-hz-h]:hover{outline:2px dashed #20c997;outline-offset:2px;cursor:text}
        body.hz-edit:not(.hz-view) img[data-hz-i]:hover,body.hz-edit:not(.hz-view) [data-team-avatar]:hover,body.hz-edit:not(.hz-view) [data-hz-g]:hover{outline:3px solid #20c997;cursor:pointer}
        body.hz-edit:not(.hz-view) .hz-block:hover{outline:3px dashed #20c997;outline-offset:-3px;cursor:pointer}
        body.hz-edit .hz-hidden{opacity:.35;outline:2px dashed #f59e0b}
        body.hz-edit [data-hz-empty="1"],body.hz-edit img[data-hz-off="1"]{opacity:.3;outline:1px dashed #f59e0b}
        body.hz-edit [data-hz-empty="1"]:empty::before{content:'(порожньо)';font-size:12px}
        body.hz-edit section,body.hz-edit header,body.hz-edit footer,body.hz-edit .hz-block,body.hz-edit .hz-fb{position:relative}
        .hz-fb>.hz-tools{display:none;top:-6px!important}.hz-fb:hover>.hz-tools{display:flex}body.hz-edit .hz-fb:hover{outline:1px dashed #20c99788}
        body.hz-view .hz-tools,body.hz-view #hzBox,body.hz-view #hzProps{display:none}
        body.hz-edit .hz-del{opacity:.3!important;outline:2px dashed #ef4444!important}
        body.hz-edit .hz-shape{outline:1px dashed #3b82f688;cursor:move;touch-action:none}
        body.hz-draw,body.hz-draw *{cursor:crosshair!important}body.hz-draw{touch-action:none}
        #hzGhost{position:fixed;border:2px dashed #3b82f6;background:#3b82f622;z-index:2147482600;pointer-events:none}
        #hzSel{position:fixed;pointer-events:none;border:2px solid #3b82f6;z-index:2147482500;box-sizing:border-box;display:none}
        #hzSel i{position:absolute;pointer-events:auto;touch-action:none;width:26px;height:26px;background:#3b82f6;color:#fff;font:700 15px/26px system-ui,sans-serif;text-align:center;border-radius:6px;cursor:move;font-style:normal}
        #hzSel .mv{left:-14px;top:-14px}#hzSel .rs{right:-14px;bottom:-14px;cursor:nwse-resize}
        #hzSel .rd{width:16px;height:16px;box-sizing:border-box;border:2px solid #0c1512;border-radius:50%;background:#facc15;cursor:pointer;display:none}#hzSel .rd::before{content:'';position:absolute;inset:-12px}
        #hzSel .rd[data-v]::after{content:attr(data-v);position:absolute;left:50%;bottom:20px;transform:translateX(-50%);padding:0 8px;border-radius:6px;background:#0c1512;color:#facc15}
        #hzBox{position:fixed;left:6px;top:50%;transform:translateY(-50%);z-index:2147483000;display:flex;flex-direction:column;gap:3px;background:#0c1512;border:1px solid #20c99766;border-radius:12px;padding:4px}
        #hzBox button{width:40px;height:40px;border:0;border-radius:8px;background:transparent;color:#e8fff7;font:700 18px system-ui,sans-serif;cursor:pointer;padding:0}
        #hzBox button.on,#hzBox button:hover{background:#20c99744}
        #hzProps{position:fixed;top:0;left:0;right:0;z-index:2147483000;background:#0c1512;border-bottom:2px solid #3b82f6;color:#e8fff7;font:600 13px system-ui,sans-serif;display:flex;flex-wrap:wrap;gap:4px;padding:5px 8px;align-items:center;max-height:42vh;overflow:auto}
        #hzProps .g{display:inline-flex;align-items:center;gap:3px;padding:2px 6px;border-right:1px solid #ffffff22;flex-wrap:wrap}
        #hzProps small{opacity:.6;font-weight:500;margin-right:2px}#hzProps b{color:#93c5fd;margin-right:4px}
        #hzProps button{border:0;background:#ffffff14;color:#e8fff7;font:700 13px system-ui,sans-serif;padding:6px 8px;border-radius:6px;cursor:pointer;min-width:30px}
        #hzProps button:hover{background:#3b82f655}#hzProps button.on{background:#3b82f6}#hzProps button.red{color:#fca5a5}#hzProps button.x{background:transparent;opacity:.6;min-width:20px;padding:4px}
        #hzProps input[type=number]{width:58px;background:#08100d;color:#fff;border:1px solid #ffffff33;border-radius:6px;padding:5px}
        #hzProps input[type=color]{width:34px;height:28px;padding:0;border:1px solid #ffffff33;border-radius:6px;background:none;cursor:pointer}
        #hzProps input[type=range]{width:90px}
        #hzProps .k{display:inline-block;width:12px;height:12px;border:0 solid currentColor;vertical-align:-2px}
        #hzProps .k0{border-width:3px 0 0 3px;border-top-left-radius:10px}#hzProps .k1{border-width:3px 3px 0 0;border-top-right-radius:10px}#hzProps .k2{border-width:0 3px 3px 0;border-bottom-right-radius:10px}#hzProps .k3{border-width:0 0 3px 3px;border-bottom-left-radius:10px}
        #hzProps select,#hzProps textarea{background:#08100d;color:#fff;border:1px solid #ffffff33;border-radius:6px;padding:4px;font:13px system-ui,sans-serif}
        #hzProps textarea{width:220px;height:32px;resize:vertical}
        .hz-tools{position:absolute;top:8px;right:8px;z-index:2147482000;display:flex;flex-wrap:wrap;gap:2px;background:rgba(12,21,18,.94);border:1px solid #20c99766;border-radius:10px;padding:3px;max-width:calc(100% - 16px)}
        .hz-tools button{border:0;background:transparent;color:#e8fff7;font:600 13px system-ui,sans-serif;padding:6px 8px;border-radius:7px;cursor:pointer}
        .hz-tools button:hover{background:#20c99733}.hz-tools button.del{color:#fca5a5}
        #hzCmsBar{position:fixed;left:0;right:0;bottom:0;z-index:2147483000;background:#0c1512;border-top:2px solid #20c997;color:#e8fff7;
          font:600 14px/1.3 system-ui,-apple-system,Segoe UI,sans-serif;display:flex;gap:8px;align-items:center;padding:8px 12px;flex-wrap:wrap}
        #hzCmsBar{max-height:38dvh;overflow:auto}
        #hzCmsBar b{color:#20c997}#hzCmsBar .sp{flex:1}#hzMsg{font-weight:500;opacity:.9;min-width:200px;flex:1}
        #hzCmsBar button{font:inherit;border:0;border-radius:8px;padding:8px 12px;cursor:pointer}
        #hzCmsBar .pri{background:#20c997;color:#04140f}#hzCmsBar .pri.dirty{background:#f59e0b}#hzCmsBar .gh{background:transparent;color:#8fe6cb;border:1px solid #20c99755}#hzCmsBar .gh.on{background:#20c99733}
        #hzCmsDlg{position:fixed;inset:0;z-index:2147483001;background:rgba(0,0,0,.6);display:flex;align-items:center;justify-content:center;padding:12px}
        #hzCmsDlg .box{background:#111a17;color:#e8fff7;border:1px solid #20c99766;border-radius:14px;padding:18px;width:min(680px,100%);max-height:94vh;overflow:auto;font:15px/1.4 system-ui,sans-serif;text-align:left}
        #hzCmsDlg .ttl{font-size:17px;font-weight:800;color:#20c997}
        #hzCmsDlg label{display:block;font-size:13px;opacity:.8;margin-top:10px}
        #hzCmsDlg .hint{font-size:12px;opacity:.6;margin:2px 0 4px}
        #hzCmsDlg textarea,#hzCmsDlg input:not([type=checkbox]):not([type=color]),#hzCmsDlg select{width:100%;box-sizing:border-box;margin:4px 0 6px;background:#08100d;color:#fff;border:1px solid #20c99755;border-radius:10px;padding:10px;font:15px/1.4 system-ui,sans-serif}
        #hzCmsDlg input[type=color]{width:56px;height:38px;border:1px solid #20c99755;border-radius:8px;background:#08100d;padding:2px;vertical-align:middle}
        #hzCmsDlg textarea{min-height:110px;resize:vertical}
        #hzCmsDlg .row{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
        #hzCmsDlg .pvw{max-width:120px;max-height:80px;border-radius:8px;display:block;margin:4px 0}
        #hzCmsDlg .item{border:1px solid #20c99744;border-radius:12px;padding:10px 12px;margin:10px 0;background:#0b1411}
        #hzCmsDlg .types{display:grid;grid-template-columns:repeat(auto-fill,minmax(180px,1fr));gap:10px;margin-top:12px}
        #hzCmsDlg .types button{text-align:left;background:#08100d;border:1px solid #20c99755;color:#e8fff7;border-radius:12px;padding:12px;cursor:pointer;font:600 14px system-ui}
        #hzCmsDlg .types button small{display:block;font-weight:400;opacity:.65;margin-top:4px}
        #hzCmsDlg .types button:hover{border-color:#20c997;background:#20c99722}
        #hzCmsDlg button.s{font:600 13px system-ui;border-radius:8px;padding:7px 11px;cursor:pointer;background:transparent;color:#8fe6cb;border:1px solid #20c99755}
        #hzCmsDlg .act{margin-top:14px;position:sticky;bottom:-18px;background:#111a17;padding:10px 0 4px}#hzCmsDlg .act button{font:600 14px system-ui,sans-serif;border:0;border-radius:8px;padding:9px 14px;margin:0 8px 6px 0;cursor:pointer}
        #hzCmsDlg .pri{background:#20c997;color:#04140f}#hzCmsDlg .gh{background:transparent;color:#8fe6cb;border:1px solid #20c99755!important}
        #hzCmsDlg .red{background:transparent;color:#fca5a5;border:1px solid #ef444466!important}`;
        document.head.appendChild(s);
    }

    function fieldEl(f, val) {
        const w = document.createElement('div');
        w.innerHTML = '<label>' + esc(f.label) + '</label>' + (f.hint ? '<div class="hint">' + esc(f.hint) + '</div>' : '');
        let inp;
        if (f.type === 'area') { inp = document.createElement('textarea'); inp.value = val == null ? '' : val; w.appendChild(inp); }
        else if (f.type === 'select') {
            inp = document.createElement('select');
            inp.innerHTML = f.opts.map(o => '<option value="' + esc(o[0]) + '">' + esc(o[1]) + '</option>').join('');
            inp.value = val == null || val === '' ? f.opts[0][0] : val; w.appendChild(inp);
        } else if (f.type === 'color') {
            const r = document.createElement('div'); r.className = 'row';
            const c = document.createElement('input'); c.type = 'color'; c.value = /^#[0-9a-f]{6}$/i.test(val || '') ? val : (f.def || '#141416');
            const on = document.createElement('input'); on.type = 'checkbox'; on.checked = !!val;
            const l = document.createElement('span'); l.textContent = 'використати цей колір';
            c.oninput = () => { on.checked = true; };
            r.append(c, on, l); w.appendChild(r);
            inp = { get value() { return on.checked ? c.value : ''; } };
        } else if (f.type === 'img') {
            const t = document.createElement('input'); t.value = val || ''; t.placeholder = 'адреса фото або кнопка нижче';
            const p = document.createElement('img'); p.className = 'pvw';
            const show = () => { p.src = pv[t.value] || t.value; p.style.display = t.value ? '' : 'none'; };
            const r = document.createElement('div'); r.className = 'row';
            const up = document.createElement('button'); up.type = 'button'; up.className = 's'; up.textContent = '📷 Завантажити фото';
            const cl = document.createElement('button'); cl.type = 'button'; cl.className = 's'; cl.textContent = '✕ Без фото';
            up.onclick = () => uploadFile('image/*', url => { t.value = url; show(); }, 'blk_' + page);
            cl.onclick = () => { t.value = ''; show(); };
            t.oninput = show; show();
            r.append(up, cl); w.append(t, p, r);
            inp = t;
        } else if (f.type === 'items') {
            const list = document.createElement('div'); const items = (Array.isArray(val) ? val : []).map(x => Object.assign({}, x));
            const getters = [];
            const draw = () => {
                list.innerHTML = ''; getters.length = 0;
                items.forEach((it, i) => {
                    const box = document.createElement('div'); box.className = 'item';
                    box.innerHTML = '<div class="row"><b style="flex:1">' + esc(f.itemName || 'Елемент') + ' ' + (i + 1) + '</b></div>';
                    const ctr = box.firstChild;
                    [['↑', -1], ['↓', 1]].forEach(([t, d]) => { const b = document.createElement('button'); b.type = 'button'; b.className = 's'; b.textContent = t; b.onclick = () => { sync(); const j = i + d; if (j < 0 || j >= items.length) return; [items[i], items[j]] = [items[j], items[i]]; draw(); }; ctr.appendChild(b); });
                    const del = document.createElement('button'); del.type = 'button'; del.className = 's'; del.textContent = '🗑'; del.onclick = () => { sync(); items.splice(i, 1); draw(); }; ctr.appendChild(del);
                    const gs = {};
                    f.sub.forEach(sf => { const e = fieldEl(sf, it[sf.k]); box.appendChild(e.w); gs[sf.k] = e.inp; });
                    getters.push(gs); list.appendChild(box);
                });
            };
            const sync = () => getters.forEach((gs, i) => Object.keys(gs).forEach(k => { items[i][k] = gs[k].value; }));
            const add = document.createElement('button'); add.type = 'button'; add.className = 's'; add.textContent = '➕ Додати ' + (f.itemName || 'елемент').toLowerCase();
            add.onclick = () => { sync(); items.push({}); draw(); };
            draw(); w.append(list, add);
            inp = { get value() { sync(); return items.filter(x => Object.values(x).some(v => String(v || '').trim())); } };
        } else { inp = document.createElement('input'); inp.value = val == null ? '' : val; if (f.ph) inp.placeholder = f.ph; w.appendChild(inp); }
        return { w, inp };
    }
    function dialog(title, fields, onOk, extras) {
        const d = document.createElement('div'); d.id = 'hzCmsDlg';
        const box = document.createElement('div'); box.className = 'box';
        box.innerHTML = '<div class="ttl">' + esc(title) + '</div>';
        const ins = {};
        fields.forEach(f => { const e = fieldEl(f, f.v); box.appendChild(e.w); ins[f.k] = e.inp; });
        const act = document.createElement('div'); act.className = 'act';
        act.innerHTML = '<button class="pri">✔ Готово</button><button class="gh">Скасувати</button>';
        (extras || []).filter(Boolean).forEach(x => { const b = document.createElement('button'); b.className = x.red ? 'red' : 'gh'; b.textContent = x.label; b.onclick = () => { close(); x.run(); }; act.appendChild(b); });
        box.appendChild(act); d.appendChild(box); document.body.appendChild(d);
        const close = () => { d.remove(); document.removeEventListener('keydown', key, true); };
        const ok = () => { const out = {}; Object.keys(ins).forEach(k => { out[k] = ins[k].value; }); close(); onOk(out); };
        const key = e => { if (e.key === 'Escape') { e.preventDefault(); close(); } else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); ok(); } };
        document.addEventListener('keydown', key, true);
        act.querySelector('.gh').onclick = close;
        act.querySelector('.pri').onclick = ok;
        const first = box.querySelector('textarea,input:not([type=checkbox]):not([type=color]),select'); if (first) first.focus();
        return d;
    }
    function uploadFile(accept, done, keyHint) {
        const inp = document.createElement('input'); inp.type = 'file'; inp.accept = accept;
        inp.onchange = async () => {
            const f = inp.files[0]; if (!f) return;
            const mx = /^video\//.test(f.type) ? 35 : 5;
            if (f.size > mx * 1024 * 1024) { msg('Файл завеликий (до ' + mx + ' МБ)'); alert('Файл завеликий — до ' + mx + ' МБ. Стисніть відео або вкоротіть його.'); return; }
            msg(mx > 5 ? 'Завантажую відео… це може тривати хвилину, не закривайте сторінку' : 'Завантажую файл…');
            try {
                const dataUrl = await new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = no; r.readAsDataURL(f); });
                const r = await fetch(API + '/api/admin/upload', { method: 'POST', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ staffToken: creds.staffToken, dataUrl, key: (keyHint || 'img').replace(/[^a-zA-Z0-9_.-]/g, '_').slice(0, 30) }) });
                const j = await r.json().catch(() => ({}));
                if (r.ok && j.url) { pv[j.url] = dataUrl; done(j.url, dataUrl); msg('Файл завантажено — не забудьте «Зберегти»'); } else { msg(j.error || 'Не вдалося завантажити'); alert(j.error || 'Не вдалося завантажити файл'); }
            } catch (e) { msg('Немає зв’язку із сервером'); }
        };
        inp.click();
    }

    // ---- тексти, фото, посилання, фони ----
    function editText(el) {
        if (el.parentElement && INL.test(el.tagName) && isRich(el.parentElement)) el = el.parentElement;
        const rich = isRich(el);
        const k = el.dataset.hzT, a = el.closest('a[data-hz-h]'), g = el.closest('[data-hz-g]');
        const isCms = el.hasAttribute('data-cms'), nodes = isCms || rich ? [] : ownTexts(el), multi = nodes.length > 1;
        const segs = nodes.map(n => n.nodeValue.replace(/\s+/g, ' ').trim());
        const cur = rich ? toMd(el) : isCms ? el.textContent.replace(/\s+/g, ' ').trim() : ownText(el);
        const near = n => { let s = n.nextSibling; while (s && !(s.nodeType === 1 && s.textContent.trim())) s = s.nextSibling; return s ? s.textContent.replace(/\s+/g, ' ').trim().slice(0, 30) : ''; };
        const fields = multi ? segs.map((s, i) => ({ k: 's' + i, label: 'Частина ' + (i + 1) + ' з ' + segs.length + (near(nodes[i]) ? ' (перед «' + near(nodes[i]) + '»)' : ''), type: 'area', v: s }))
            : [{ k: 't', label: 'Текст', hint: rich ? 'Жирний — **так**, курсив — *так*, посилання — [текст](адреса). Порожньо — рядок зникне.' : 'Порожньо — текст зникне з сайту', type: 'area', v: cur }];
        if (a) fields.push({ k: 'h', label: 'Куди веде посилання / кнопка', v: a.getAttribute('href') || '', ph: 'https://… або /contacts.html або tel:+380…' });
        if (g) fields.push({ k: 'g', label: 'Фонове фото цього блоку', type: 'img', v: (unpack(content[g.dataset.hzG]).u) || '' });
        const o0 = orig[k], canReset = !isCms && o0 && (k in content);
        dialog('✏️ Змінити текст', fields, o => {
            if (rich) {
                const v = o.t.replace(/[ \t\r]*\n[ \t\r\n]*/g, '\n').replace(/[ \t]+/g, ' ').trim();
                if (v !== cur) {
                    const kids = [...el.querySelectorAll('[data-hz-t]')].map(x => x.dataset.hzT);
                    setMd(el, v); kids.forEach(c => { if (c in content) mark(c, null); });
                    mark(k, JSON.stringify({ md: v, o: origH(el) })); el.dataset.hzEmpty = el.textContent.trim() ? '' : '1';
                }
            } else if (multi) {
                const arr = segs.map((s, i) => o['s' + i].replace(/\s+/g, ' ').trim());
                if (arr.join('\n') !== segs.join('\n')) { setSegs(el, arr); el.dataset.hzEmpty = arr.some(Boolean) ? '' : '1'; mark(k, JSON.stringify({ seg: arr, o: origH(el) })); }
            } else {
                const v = o.t.replace(/\s+/g, ' ').trim();
                if (v !== cur) {
                    if (isCms) { el.textContent = v; mark(k, v); } else { setOwnText(el, v); mark(k, JSON.stringify({ v: v, o: origH(el) })); }
                    el.dataset.hzEmpty = v ? '' : '1';
                }
            }
            if (a && o.h.trim() !== (a.getAttribute('href') || '')) { const url = safeUrl(o.h); if (!url && o.h.trim()) return msg('Перевірте адресу посилання'); a.setAttribute('href', url); mark(a.dataset.hzH, url); }
            if (g) setBg(g, o.g);
        }, [canReset && { label: '↩ Повернути як було', run: () => {
            if (rich && el.__hzHtml != null) el.innerHTML = el.__hzHtml;
            else if (ownTexts(el).length === o0.length) setSegs(el, o0);
            else { [...el.childNodes].filter(n => n.nodeType === 3).forEach(n => { n.nodeValue = ' '; }); setOwnText(el, o0.join(' ')); }
            el.dataset.hzEmpty = ''; el.style.display = '';
            mark(k, null);
        } }, { label: '🗑 Прибрати цей елемент повністю', red: true, run: () => delEl(el, true) },
        el.parentElement && el.parentElement !== document.body && !topSections().includes(el) && { label: '🗑 Прибрати разом з блоком навколо', red: true, run: () => delEl(el.parentElement, true) }]);
    }
    function setBg(g, u) {
        const k = g.dataset.hzG, old = unpack(content[k]).u || '';
        if ((u || '') === old) return;
        if (u) { g.style.backgroundImage = 'url("' + (pv[u] || u).replace(/"/g, '%22') + '")'; mark(k, JSON.stringify({ u: u, o: srcH(g) })); }
        else { g.style.backgroundImage = ''; mark(k, null); }
    }
    function editLinkOnly(a) {
        const g = a.closest('[data-hz-g]');
        const f = [{ k: 'h', label: 'Куди веде (адреса)', v: a.getAttribute('href') || '' }];
        if (g) f.push({ k: 'g', label: 'Фонове фото', type: 'img', v: unpack(content[g.dataset.hzG]).u || '' });
        dialog('🔗 Посилання', f, o => { if (o.h.trim() !== (a.getAttribute('href') || '')) { const url = safeUrl(o.h); if (!url && o.h.trim()) return msg('Перевірте адресу посилання'); a.setAttribute('href', url); mark(a.dataset.hzH, url); } if (g) setBg(g, o.g); });
    }
    function editImg(im) {
        const k = im.dataset.hzI, isCms = im.hasAttribute('data-cms-img'), p = isCms ? { u: content[k] } : unpack(content[k]);
        const fields = [{ k: 'u', label: 'Фото', type: 'img', v: p.u || p.v || '' }];
        if (!isCms) {
            fields.push({ k: 'alt', label: 'Опис фото (для Гугла й незрячих)', v: p.alt != null ? p.alt : im.alt });
            fields.push({ k: 'hide', label: 'Показувати на сайті?', type: 'select', v: p.hide ? '1' : '', opts: [['', 'Так, показувати'], ['1', 'Ні, сховати фото']] });
        }
        dialog('🖼 Фото', fields, o => {
            const u = o.u.trim();
            if (isCms) { if (u && u !== (content[k] || '')) { im.src = pv[u] || u; im.removeAttribute('srcset'); mark(k, u); } return; }
            const n = { o: srcH(im) };
            if (u && u !== origSrc[k]) n.u = u;
            if (o.alt !== im.getAttribute('alt')) n.alt = o.alt;
            if (o.hide) n.hide = 1;
            im.src = n.u ? (pv[n.u] || n.u) : origSrc[k]; if (n.u) im.removeAttribute('srcset');
            if (n.alt != null) im.alt = n.alt;
            im.dataset.hzOff = n.hide ? '1' : '';
            const same = JSON.stringify(n) === JSON.stringify(Object.assign({ o: n.o }, p.u ? { u: p.u } : {}, p.alt != null ? { alt: p.alt } : {}, p.hide ? { hide: 1 } : {}));
            if (!same) mark(k, Object.keys(n).length > 1 ? JSON.stringify(n) : null);
        }, [!isCms && (k in content) && { label: '↩ Повернути як було', run: () => { im.src = origSrc[k]; im.dataset.hzOff = ''; mark(k, null); } }]);
    }
    function editSeo() {
        dialog('🔎 Як сторінку бачить Гугл', [
            { k: 't', label: 'Заголовок сторінки (вкладка браузера й Гугл), до 60 знаків', v: content['m:' + page + ':t'] || document.title },
            { k: 'd', label: 'Опис для Гугла, 120–160 знаків', type: 'area', v: content['m:' + page + ':d'] || ((document.querySelector('meta[name="description"]') || {}).content || '') }
        ], o => {
            const t = o.t.trim(), d = o.d.replace(/\s+/g, ' ').trim();
            if (t !== (content['m:' + page + ':t'] || document.title)) { mark('m:' + page + ':t', t || null); if (t) document.title = t; }
            const cd = content['m:' + page + ':d'] || ((document.querySelector('meta[name="description"]') || {}).content || '');
            if (d !== cd) { mark('m:' + page + ':d', d || null); applyMeta(); }
        });
    }

    // ---- блоки ----
    const PAD = { k: 'pad', label: 'Відступи зверху й знизу', type: 'select', opts: [['m', 'Звичайні'], ['s', 'Малі'], ['l', 'Великі']] };
    const ALIGN = { k: 'align', label: 'Вирівнювання', type: 'select', opts: [['left', 'Ліворуч'], ['center', 'По центру'], ['right', 'Праворуч']] };
    const BG = { k: 'bg', label: 'Колір фону блоку', type: 'color', def: '#141416' };
    const COLOR = { k: 'color', label: 'Колір тексту', type: 'color', def: '#ffffff' };
    const TEXT_HINT = '**жирний**, *курсив*, [текст](адреса) — посилання; порожній рядок — новий абзац; рядки з «- » — список';
    const TYPES = {
        text: ['📝 Текст', 'Заголовок і текст', [{ k: 'title', label: 'Заголовок' }, { k: 'text', label: 'Текст', hint: TEXT_HINT, type: 'area' }, { k: 'btn', label: 'Текст кнопки (необов’язково)' }, { k: 'url', label: 'Куди веде кнопка', ph: 'https://… або /contacts.html' }, ALIGN, BG, COLOR, PAD]],
        media: ['🖼 Фото + текст', 'Фото зверху, ліворуч чи праворуч', [{ k: 'img', label: 'Фото', type: 'img' }, { k: 'imgPos', label: 'Де фото', type: 'select', opts: [['left', 'Ліворуч від тексту'], ['right', 'Праворуч від тексту'], ['top', 'Над текстом']] }, { k: 'title', label: 'Заголовок' }, { k: 'text', label: 'Текст', hint: TEXT_HINT, type: 'area' }, { k: 'btn', label: 'Текст кнопки' }, { k: 'url', label: 'Куди веде кнопка' }, ALIGN, BG, COLOR, PAD]],
        cards: ['🗂 Картки', 'Послуги, ціни, переваги — у 2–4 колонки', [{ k: 'title', label: 'Заголовок розділу' }, { k: 'text', label: 'Вступний текст', hint: TEXT_HINT, type: 'area' }, { k: 'cols', label: 'Колонок', type: 'select', opts: [['3', '3'], ['2', '2'], ['4', '4']] }, { k: 'items', label: 'Картки', type: 'items', itemName: 'Картку', sub: [{ k: 'img', label: 'Фото', type: 'img' }, { k: 'title', label: 'Заголовок' }, { k: 'text', label: 'Текст', type: 'area' }, { k: 'btn', label: 'Текст кнопки' }, { k: 'url', label: 'Куди веде кнопка' }] }, ALIGN, BG, COLOR, PAD]],
        quote: ['💬 Цитата / відгук', 'Виділений текст з автором', [{ k: 'text', label: 'Текст цитати', type: 'area' }, { k: 'title', label: 'Автор' }, BG, COLOR, PAD]],
        video: ['▶️ Відео з Ютуба', 'Вставити ролик', [{ k: 'title', label: 'Заголовок' }, { k: 'video', label: 'Посилання на відео', ph: 'https://youtu.be/…' }, { k: 'text', label: 'Текст під відео', type: 'area', hint: TEXT_HINT }, ALIGN, BG, COLOR, PAD]],
        button: ['🔘 Кнопка', 'Одна велика кнопка', [{ k: 'btn', label: 'Текст кнопки' }, { k: 'url', label: 'Куди веде', ph: 'https://… або tel:+380…' }, Object.assign({}, ALIGN, { opts: [['center', 'По центру'], ['left', 'Ліворуч'], ['right', 'Праворуч']] }), BG, PAD]],
        space: ['↕ Відступ / лінія', 'Порожнє місце між блоками', [{ k: 'pad', label: 'Висота', type: 'select', opts: [['m', 'Середня'], ['s', 'Мала'], ['l', 'Велика']] }, { k: 'line', label: 'Лінія посередині', type: 'select', opts: [['', 'Без лінії'], ['yes', 'З лінією']] }, BG]]
    };
    const typeOf = b => b.type && TYPES[b.type] ? b.type : (b.img ? 'media' : 'text');
    function blockFields(b) {
        const t = typeOf(b), fs = TYPES[t][2].map(f => Object.assign({}, f, { v: b[f.k] }));
        if (t === 'media' && !b.type && b.img) fs.find(f => f.k === 'imgPos').v = 'top';
        if (!b.type && b.video && t !== 'video') fs.push({ k: 'video', label: 'Відео з Ютуба', v: b.video });
        return fs;
    }
    function saveBlocks() { mark('b:' + page, JSON.stringify(blocks)); }
    function addBlock(afterKey) {
        const d = document.createElement('div'); d.id = 'hzCmsDlg';
        d.innerHTML = '<div class="box"><div class="ttl">➕ Який блок додати?</div><div class="types">' +
            Object.keys(TYPES).map(t => '<button data-t="' + t + '">' + TYPES[t][0] + '<small>' + TYPES[t][1] + '</small></button>').join('') +
            '</div><div class="act"><button class="gh">Скасувати</button></div></div>';
        document.body.appendChild(d);
        const esc2 = e => { if (e.key === 'Escape') { d.remove(); document.removeEventListener('keydown', esc2, true); } };
        document.addEventListener('keydown', esc2, true);
        d.querySelector('.gh').onclick = () => { d.remove(); document.removeEventListener('keydown', esc2, true); };
        d.querySelectorAll('[data-t]').forEach(x => x.onclick = () => {
            d.remove(); document.removeEventListener('keydown', esc2, true);
            const type = x.dataset.t, draft = { type: type };
            if (type === 'cards') draft.items = [{}, {}, {}];
            if (type === 'button') draft.align = 'center';
            dialog(TYPES[type][0] + ' — новий блок', blockFields(draft), o => {
                const b = Object.assign({ id: Date.now().toString(36), after: afterKey || '', type: type }, o);
                if (!['space'].includes(type) && !b.title && !b.text && !b.img && !b.video && !b.btn && !(b.items && b.items.length)) { msg('Порожній блок не додано'); return; }
                blocks.push(b);
                const el = renderBlock(b); placeBlock(el, b.after); decorate(el); saveBlocks(); saveOrder();
                el.scrollIntoView({ block: 'center', behavior: 'smooth' });
            });
        });
    }
    function editBlock(el) {
        const b = blocks.find(x => x.id === el.dataset.hzBlock); if (!b) return;
        dialog(TYPES[typeOf(b)][0] + ' — змінити', blockFields(b), o => {
            Object.assign(b, o); if (!b.type) b.type = typeOf(b);
            const n = renderBlock(b); el.replaceWith(n); decorate(n); saveBlocks();
        }, [{ label: '⧉ Копія', run: () => dupBlock(el) }, { label: '🗑 Видалити блок', red: true, run: () => delSection(el) }]);
    }
    function dupBlock(el) {
        const b = blocks.find(x => x.id === el.dataset.hzBlock); if (!b) return;
        const c = JSON.parse(JSON.stringify(b)); c.id = Date.now().toString(36); c.after = el.dataset.hzSec;
        blocks.push(c); const n = renderBlock(c); el.after(n); decorate(n); saveBlocks(); saveOrder();
    }
    function delSection(el) {
        if (el.dataset.hzBlock) {
            if (!confirm('Видалити цей блок назавжди?')) return;
            blocks = blocks.filter(x => x.id !== el.dataset.hzBlock);
            blocks.forEach(x => { if (x.after === el.dataset.hzSec) x.after = ''; });
            el.remove(); saveBlocks(); saveOrder(); return;
        }
        if (!confirm('Видалити цей розділ із сторінки?\n(Його можна буде повернути кнопкою «♻ Видалені» внизу.)')) return;
        el.classList.remove('hz-hidden'); el.style.display = 'none'; el.dataset.hzOurHide = '1';
        mark('x:' + page + ':' + el.dataset.hzSec, '2'); hiddenApply();
    }
    function restoreDialog() {
        const del = topSections().filter(el => secState(el) === '2');
        if (!del.length) return;
        const d = document.createElement('div'); d.id = 'hzCmsDlg';
        d.innerHTML = '<div class="box"><div class="ttl">♻ Видалені розділи</div>' + del.map((el, i) => '<div class="item row"><span style="flex:1">' +
            esc((el.querySelector('h1,h2,h3') || el).textContent.replace(/\s+/g, ' ').trim().slice(0, 90) || 'Розділ ' + (i + 1)) +
            '</span><button class="s" data-r="' + i + '">Повернути</button></div>').join('') + '<div class="act"><button class="gh">Закрити</button></div></div>';
        document.body.appendChild(d);
        d.querySelector('.act .gh').onclick = () => d.remove();
        d.querySelectorAll('[data-r]').forEach(b => b.onclick = () => {
            const el = del[+b.dataset.r]; mark('x:' + page + ':' + el.dataset.hzSec, null);
            el.style.display = ''; delete el.dataset.hzOurHide; decorate(el); b.closest('.item').remove(); hiddenApply();
            el.scrollIntoView({ block: 'center', behavior: 'smooth' });
            if (!d.querySelector('[data-r]')) d.remove();
        });
    }
    function saveOrder() { mark('o:' + page, JSON.stringify(topSections().map(e => e.dataset.hzSec))); }
    function move(el, dir) {
        const sibs = topSections().filter(x => x.parentElement === el.parentElement && secState(x) !== '2');
        const i = sibs.indexOf(el), j = i + dir;
        if (j < 0 || j >= sibs.length) { msg(dir < 0 ? 'Це вже найвищий блок' : 'Це вже найнижчий блок'); return; }
        if (dir < 0) sibs[j].before(el); else sibs[j].after(el);
        el.scrollIntoView({ block: 'center', behavior: 'smooth' });
        saveOrder();
    }
    function toggleHide(el) {
        const hid = !el.classList.contains('hz-hidden');
        el.classList.toggle('hz-hidden', hid);
        mark('x:' + page + ':' + el.dataset.hzSec, hid ? '1' : null);
        decorate(el);
        msg(hid ? 'Розділ прихований для відвідувачів (ви його бачите блідим). Не забудьте «Зберегти».' : 'Розділ знову видно. Не забудьте «Зберегти».');
    }
    function decorate(el) {
        let t = el.querySelector(':scope > .hz-tools'); if (t) t.remove();
        if (!/^(SECTION|HEADER|FOOTER)$/.test(el.tagName) && !el.dataset.hzBlock) el.classList.add('hz-fb');
        t = document.createElement('div'); t.className = 'hz-tools';
        const isB = !!el.dataset.hzBlock, hid = el.classList.contains('hz-hidden');
        t.innerHTML = (isB ? '<button data-a="edit">✏️ Змінити</button><button data-a="dup" title="Копія блоку">⧉</button>' : '') +
            '<button data-a="up" title="Вище">↑</button><button data-a="down" title="Нижче">↓</button>' +
            '<button data-a="hide" title="' + (hid ? 'Показати відвідувачам' : 'Сховати від відвідувачів') + '">' + (hid ? '👁 Показати' : '🙈') + '</button>' +
            '<button data-a="del" class="del" title="Видалити">🗑</button><button data-a="add" title="Новий блок нижче">➕ Блок</button>';
        t.onclick = e => {
            const b = e.target.closest('button[data-a]'); if (!b) return;
            e.preventDefault(); e.stopPropagation();
            ({ edit: () => editBlock(el), dup: () => dupBlock(el), up: () => move(el, -1), down: () => move(el, 1), hide: () => toggleHide(el), del: () => delSection(el), add: () => addBlock(el.dataset.hzSec) })[b.dataset.a]();
        };
        el.appendChild(t);
        const nav = [...document.querySelectorAll('nav,.navbar,#navbar,.nav')].find(n => /fixed|sticky/.test(getComputedStyle(n).position));
        const nb = nav ? nav.getBoundingClientRect().bottom : 0;
        if (nb > 0 && el.getBoundingClientRect().top + scrollY < nb + 10) t.style.top = (nb + 8) + 'px';
    }

    const INL = /^(B|STRONG|EM|I|U|SPAN|BR|SMALL|MARK)$/;
    const isIcon = n => n.nodeType === 1 && /(^|\s)fa[a-z-]*/.test(n.getAttribute('class') || '') && !n.textContent.trim();
    function richOk(el) {
        if (el.hasAttribute('data-cms') || !ownTexts(el).length) return false;
        const kids = [...el.children];
        return kids.some(k => !isIcon(k)) && kids.every(k => isIcon(k) || (INL.test(k.tagName) && !k.children.length && !(k.getAttribute('class') || '').trim()));
    }
    const isRich = el => !!el.dataset.hzT && !el.hasAttribute('data-cms') && (el.__hzRich || unpack(content[el.dataset.hzT]).md != null);
    function toMd(el) {
        let s = '';
        el.childNodes.forEach(n => {
            if (n.nodeType === 3) s += n.nodeValue;
            else if (n.nodeType === 1 && !isIcon(n)) {
                const t = n.textContent; if (n.tagName !== 'BR' && !t.trim()) return;
                if (n.tagName === 'BR') s += '\n'; else if (/^(B|STRONG)$/.test(n.tagName)) s += '**' + t + '**'; else if (/^(EM|I)$/.test(n.tagName)) s += '*' + t + '*'; else s += t;
            }
        });
        return s.replace(/[ \t\r\n]*\n[ \t\r\n]*/g, '\n').replace(/[ \t]+/g, ' ').trim();
    }
    function setMd(el, md) {
        [...el.childNodes].forEach(n => { if (!isIcon(n)) n.remove(); });
        const sp = document.createElement('span');
        sp.innerHTML = String(md).split('\n').map(inline).join('<br>');
        [...sp.childNodes].forEach(n => el.appendChild(n));
    }

    const yMap = new Map();
    function yk(el) { if (!el.__hzy) { el.__hzy = 'y:' + page + ':' + hash(domPath(el)); yMap.set(el.__hzy, el); } return el.__hzy; }
    const S = k => { try { const o = content[k] ? JSON.parse(content[k]) : {}; return o && typeof o === 'object' ? o : {}; } catch (e) { return {}; } };
    const rad = s => { const r = (+s.r || 0) + 'px'; return /^[01]{4}$/.test(s.rc || '') ? [...s.rc].map(c => c === '1' ? r : '0').join(' ') : r; };
    const PROPS = {
        ff: v => ['font-family', v], fs: v => ['font-size', v + 'px'], c: v => ['color', v], b: v => ['font-weight', v ? '700' : '400'],
        i: v => ['font-style', v ? 'italic' : 'normal'], u: v => ['text-decoration', v ? 'underline' : 'none'], al: v => ['text-align', v],
        lh: v => ['line-height', String(v)], ls: v => ['letter-spacing', v + 'px'], bg: v => ['background-color', v], op: v => ['opacity', String(v)],
        r: (v, s) => ['border-radius', rad(s)], p: v => ['padding', v + 'px'], bw: (v, s) => ['border', v + 'px solid ' + (s.bc || '#20c997')],
        sh: v => ['box-shadow', v ? '0 12px 32px rgba(0,0,0,.45)' : 'none'], w: v => ['width', v + 'px'], z: v => ['z-index', String(v)]
    };
    function styEl(el, s) {
        const st = el.style, o = el.__hzO || (el.__hzO = {});
        (el.__hzP || []).forEach(p => { st.removeProperty(p); if (o[p]) st.setProperty(p, o[p]); });
        const set = [];
        const put = (p, v) => { if (!(p in o)) o[p] = st.getPropertyValue(p); st.setProperty(p, v, 'important'); set.push(p); };
        Object.keys(PROPS).forEach(k => { if (s[k] != null && s[k] !== '') { const pv2 = PROPS[k](s[k], s); put(pv2[0], pv2[1]); } });
        if (s.w) put('max-width', '100%');
        if (s.x || s.y) put('translate', (s.x || 0) + 'px ' + (s.y || 0) + 'px');
        if (s.z && getComputedStyle(el).position === 'static') put('position', 'relative');
        if (s.del && !editing) put('display', 'none');
        el.__hzP = set;
        el.classList.toggle('hz-del', !!s.del);
    }
    function applyStyles() { yMap.forEach((el, k) => { if (el.__hzP || k in content) styEl(el, S(k)); }); }

    let shapes = [];
    const rnd = v => Math.round(v * 100) / 100;
    const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    function loadShapes() { shapes = J('f:' + page, []); if (!Array.isArray(shapes)) shapes = []; }
    function drawShapes() {
        document.querySelectorAll('.hz-shape').forEach(x => x.remove());
        shapes.forEach(s => {
            const host = document.querySelector('[data-hz-sec="' + s.sec + '"]'); if (!host) return;
            if (getComputedStyle(host).position === 'static') host.style.position = 'relative';
            const d = document.createElement('div'); d.className = 'hz-shape'; d.dataset.id = s.id;
            d.style.cssText = 'position:absolute;box-sizing:border-box;left:' + s.x + '%;top:' + s.y + '%;width:' + s.w + '%;height:' + s.h + '%;z-index:' + (s.z || 5) + ';opacity:' + (s.op == null ? 1 : s.op) + ';transform:rotate(' + (s.rot || 0) + 'deg);pointer-events:' + (editing && !preview ? 'auto' : 'none') + ';' + (s.shd ? 'box-shadow:0 12px 32px rgba(0,0,0,.45);' : '');
            if (s.t === 'vid') { d.style.background = '#000'; d.style.borderRadius = rad(s); d.style.overflow = 'hidden'; if (!editing || preview) d.style.pointerEvents = 'auto'; d.innerHTML = '<video controls playsinline preload="metadata" style="width:100%;height:100%;object-fit:contain;display:block;background:#000' + (editing && !preview ? ';pointer-events:none' : '') + '" src="' + esc(pv[s.vid] || s.vid || '') + '"></video>'; }
            else if (s.t === 'line') d.innerHTML = '<svg viewBox="0 0 100 100" preserveAspectRatio="none" style="width:100%;height:100%;overflow:visible;display:block"><line x1="0" y1="' + (s.up ? 100 : 0) + '" x2="100" y2="' + (s.up ? 0 : 100) + '" stroke="' + esc(s.sc || '#20c997') + '" stroke-width="' + (+s.sw || 3) + '" vector-effect="non-scaling-stroke" stroke-linecap="round"/></svg>';
            else {
                d.style.background = s.fill || 'transparent';
                if (+s.sw) d.style.border = (+s.sw) + 'px solid ' + (s.sc || '#20c997');
                d.style.borderRadius = s.t === 'ell' ? '50%' : rad(s);
                if (s.img) { d.style.backgroundImage = 'url("' + String(pv[s.img] || s.img).replace(/"/g, '%22') + '")'; d.style.backgroundSize = s.fit || 'cover'; d.style.backgroundPosition = 'center'; d.style.backgroundRepeat = 'no-repeat'; }
                if (s.txt) d.innerHTML = '<div style="width:100%;height:100%;display:flex;align-items:center;justify-content:' + ({ left: 'flex-start', right: 'flex-end' }[s.al] || 'center') + ';text-align:' + esc(s.al || 'center') + ';padding:6px;box-sizing:border-box;font-size:' + (+s.fs || 20) + 'px;color:' + esc(s.c || '#ffffff') + ';font-weight:' + (s.b ? 700 : 400) + ';font-style:' + (s.i ? 'italic' : 'normal') + ';font-family:' + esc(s.ff || 'inherit') + ';overflow:hidden;line-height:1.25;overflow-wrap:anywhere">' + String(s.txt).split('\n').map(inline).join('<br>') + '</div>';
            }
            host.appendChild(d);
        });
    }

    function playBtns() {
        if (editing) return;
        if (!document.getElementById('hzPlayCss')) { const st = document.createElement('style'); st.id = 'hzPlayCss'; st.textContent = '.hz-vw{position:relative}.hz-play{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);width:78px;height:78px;border-radius:50%;border:3px solid #fff;background:rgba(32,201,151,.85);color:#fff;cursor:pointer;z-index:3;display:flex;align-items:center;justify-content:center;box-shadow:0 8px 30px rgba(0,0,0,.5);animation:hzPulse 1.8s infinite;padding:0}.hz-play svg{width:34px;height:34px;margin-left:6px;fill:#fff}.hz-play span{position:absolute;top:100%;margin-top:10px;white-space:nowrap;font:700 14px system-ui,sans-serif;background:rgba(0,0,0,.65);padding:4px 10px;border-radius:12px}@keyframes hzPulse{0%{box-shadow:0 0 0 0 rgba(32,201,151,.7)}70%{box-shadow:0 0 0 18px rgba(32,201,151,0)}100%{box-shadow:0 0 0 0 rgba(32,201,151,0)}}'; document.head.appendChild(st); }
        document.querySelectorAll('video[controls]:not([autoplay])').forEach(v => {
            if (v.__hzPb || !v.parentElement) return; v.__hzPb = 1;
            const host = v.parentElement; if (getComputedStyle(host).position === 'static') host.classList.add('hz-vw');
            const b = document.createElement('button'); b.type = 'button'; b.className = 'hz-play'; b.setAttribute('aria-label', 'Дивитись відео');
            b.innerHTML = '<svg viewBox="0 0 24 24"><path d="M5 3l16 9-16 9z"/></svg><span>Дивитись відео</span>';
            const pos = () => { b.style.left = (v.offsetLeft + v.offsetWidth / 2) + 'px'; b.style.top = (v.offsetTop + v.offsetHeight / 2) + 'px'; };
            pos(); if (window.ResizeObserver) new ResizeObserver(pos).observe(v); v.addEventListener('loadedmetadata', pos);
            b.onclick = e => { e.preventDefault(); e.stopPropagation(); v.play().catch(() => {}); };
            v.addEventListener('play', () => b.style.display = 'none');
            v.addEventListener('ended', () => b.style.display = '');
            host.appendChild(b);
        });
    }
    let sel = null, selStyle = {}, tool = 'sel', drewAt = 0, openEditor = null;
    const hist = [];
    function snap(k) { hist.push([k, k in content ? content[k] : undefined]); if (hist.length > 200) hist.shift(); }
    function refresh(k) { if (k.indexOf('f:') === 0) { loadShapes(); drawShapes(); } else if (k.indexOf('y:') === 0) { const el = yMap.get(k); if (el) styEl(el, S(k)); } }
    function undo() { const h = hist.pop(); if (!h) { msg('Нема кроків, які можна скасувати'); return; } mark(h[0], h[1] === undefined ? null : h[1]); refresh(h[0]); if (sel && sel.id && !shapes.some(s => s.id === sel.id)) sel = null; props(); msg('↶ Крок скасовано'); }
    const selEl = () => !sel ? null : (sel.el || document.querySelector('.hz-shape[data-id="' + sel.id + '"]'));
    const shp = () => sel && sel.id ? shapes.find(s => s.id === sel.id) : null;
    function select(s) { sel = s; props(); }
    function commitEl(el) { const k = yk(el), c = Object.assign({}, selStyle); snap(k); mark(k, Object.keys(c).length ? JSON.stringify(c) : null); }
    function commitShapes() { const k = 'f:' + page; snap(k); mark(k, shapes.length ? JSON.stringify(shapes) : null); }
    function delEl(el, on) { const k = yk(el), s = S(k); if (on) s.del = 1; else delete s.del; snap(k); mark(k, Object.keys(s).length ? JSON.stringify(s) : null); styEl(el, s); msg(on ? '🗑 Прибрано. Відвідувачі його не побачать після «Зберегти». Повернути — виберіть його й «↩ Повернути».' : '↩ Повернуто'); }
    function delSel() {
        const sh = shp();
        if (sh) { shapes = shapes.filter(x => x !== sh); commitShapes(); drawShapes(); select(null); return; }
        const el = selEl(); if (el) { delEl(el, !S(yk(el)).del); props(); }
    }
    function dupShape() { const s = shp(); if (!s) return; const n = Object.assign({}, s, { id: newId(), x: rnd(s.x + 2), y: rnd(s.y + 2) }); shapes.push(n); commitShapes(); drawShapes(); select({ id: n.id }); }
    function nudge(dx, dy) {
        const sh = shp(), el = selEl(); if (!el) return;
        if (sh) { const hr = el.parentElement.getBoundingClientRect(); sh.x = rnd(sh.x + dx / hr.width * 100); sh.y = rnd(sh.y + dy / hr.height * 100); drawShapes(); commitShapes(); }
        else { selStyle.x = (selStyle.x || 0) + dx; selStyle.y = (selStyle.y || 0) + dy; if (!selStyle.x) delete selStyle.x; if (!selStyle.y) delete selStyle.y; styEl(el, selStyle); commitEl(el); }
    }
    function pickEl(t) {
        if (!t || t.nodeType !== 1 || t === document.body || t === document.documentElement || blocked(t) || t.closest('.hz-block')) return null;
        const svg = t.closest('svg'); if (svg && svg.parentElement) t = svg.parentElement;
        const p = t.parentElement;
        if (p && p !== document.body && (isIcon(t) || (INL.test(t.tagName) && isRich(p)))) return p;
        return t;
    }
    let syncR = null;
    const maxR = el => { const b = el.getBoundingClientRect(); return Math.max(1, Math.round(Math.min(el.offsetWidth || b.width, el.offsetHeight || b.height) / 2)); };
    const roundable = s => !!s && (s.t === 'rect' || s.t === 'img' || s.t === 'vid' || (s.t === 'text' && !!(s.fill || +s.sw)));
    function roundStart(e) {
        const el = selEl(), sh = shp(); if (!el || !roundable(sh)) return;
        e.preventDefault(); e.stopPropagation();
        const dot = e.currentTarget, top = maxR(el), r0 = Math.min(+sh.r || 0, top), a = (+sh.rot || 0) * Math.PI / 180, x0 = e.clientX, y0 = e.clientY;
        let movedAny = false;
        const mv = ev => {
            const dx = ev.clientX - x0, dy = ev.clientY - y0; if (Math.abs(dx) + Math.abs(dy) > 2) movedAny = true; if (!movedAny) return;
            const v = Math.max(0, Math.min(top, Math.round(r0 + ((dy - dx) * Math.cos(a) - (dx + dy) * Math.sin(a)) / 2)));
            if (v) sh.r = v; else delete sh.r;
            dot.dataset.v = v; drawShapes(); if (syncR) syncR(true);
        };
        const up = () => { ['pointermove', 'pointerup', 'pointercancel'].forEach((n, i) => removeEventListener(n, i ? up : mv)); delete dot.dataset.v; drewAt = Date.now(); if (!movedAny) return; if (!sh.r) delete sh.rc; commitShapes(); props(); };
        ['pointermove', 'pointerup', 'pointercancel'].forEach((n, i) => addEventListener(n, i ? up : mv));
    }
    function dragStart(e, mode) {
        const el = selEl(); if (!el) return;
        e.preventDefault(); e.stopPropagation();
        const sh = shp(), x0 = e.clientX, y0 = e.clientY;
        const st = sh ? Object.assign({}, sh) : Object.assign({}, selStyle), hr = sh ? el.parentElement.getBoundingClientRect() : null, w0 = el.getBoundingClientRect().width;
        let movedAny = false;
        const mv = ev => {
            const dx = ev.clientX - x0, dy = ev.clientY - y0; if (Math.abs(dx) + Math.abs(dy) > 2) movedAny = true; if (!movedAny) return;
            if (sh) {
                if (mode === 'mv') { sh.x = rnd(st.x + dx / hr.width * 100); sh.y = rnd(st.y + dy / hr.height * 100); }
                else { sh.w = Math.max(1, rnd(st.w + dx / hr.width * 100)); sh.h = Math.max(0.3, rnd(st.h + dy / hr.height * 100)); }
                drawShapes();
            } else {
                if (mode === 'mv') { selStyle.x = Math.round((st.x || 0) + dx); selStyle.y = Math.round((st.y || 0) + dy); }
                else selStyle.w = Math.max(20, Math.round(w0 + dx));
                styEl(el, selStyle);
            }
        };
        const up = () => { removeEventListener('pointermove', mv); removeEventListener('pointerup', up); if (!movedAny) return; drewAt = Date.now(); if (sh) commitShapes(); else commitEl(el); props(); };
        addEventListener('pointermove', mv); addEventListener('pointerup', up);
    }
    function drawStart(e) {
        const sec = topSections().find(s => s.contains(e.target) && s.style.display !== 'none');
        if (!sec) { msg('Малюйте всередині розділу сторінки (не на панелях).'); return; }
        e.preventDefault(); e.stopPropagation();
        const soft = tool === 'soft', t = soft ? 'rect' : tool, hr = sec.getBoundingClientRect(), x0 = e.clientX, y0 = e.clientY;
        let x1 = x0, y1 = y0;
        const g = document.createElement('div'); g.id = 'hzGhost'; document.body.appendChild(g);
        const mv = ev => { x1 = ev.clientX; y1 = ev.clientY; Object.assign(g.style, { left: Math.min(x0, x1) + 'px', top: Math.min(y0, y1) + 'px', width: Math.abs(x1 - x0) + 'px', height: Math.abs(y1 - y0) + 'px', borderRadius: t === 'ell' ? '50%' : soft ? '24px' : '0' }); };
        const up = () => {
            removeEventListener('pointermove', mv); removeEventListener('pointerup', up); g.remove(); drewAt = Date.now();
            let L = Math.min(x0, x1), T = Math.min(y0, y1), W = Math.abs(x1 - x0), H = Math.abs(y1 - y0);
            if (W < 8 && H < 8) { W = t === 'text' ? 260 : 160; H = t === 'line' ? 2 : (t === 'text' ? 60 : 100); }
            if (t === 'line') { W = Math.max(W, 2); H = Math.max(H, 2); }
            const s = { id: newId(), sec: sec.dataset.hzSec, t: t, x: rnd((L - hr.left) / hr.width * 100), y: rnd((T - hr.top) / hr.height * 100), w: rnd(W / hr.width * 100), h: rnd(H / hr.height * 100), z: 5 };
            if (t === 'rect' || t === 'ell') s.fill = '#20c997';
            if (soft) s.r = 24;
            if (t === 'line') { s.sc = '#20c997'; s.sw = 3; if ((x1 - x0) * (y1 - y0) < 0) s.up = 1; }
            if (t === 'text') { s.txt = 'Ваш текст'; s.fs = 24; s.c = '#ffffff'; }
            const fin = () => { shapes.push(s); commitShapes(); drawShapes(); setTool('sel'); select({ id: s.id }); msg('Намальовано. Тягніть фігуру, щоб посунути; ⤡ — розмір' + (roundable(s) ? '; жовта крапка — заокруглити кути' : '') + '; вгорі — колір, рамка, текст. Не забудьте «Зберегти».'); };
            if (t === 'vid') { if (W < 200) { W = 360; H = 203; s.w = rnd(W / hr.width * 100); s.h = rnd(H / hr.height * 100); } uploadFile('video/mp4,video/webm,video/quicktime', url => { s.vid = url; fin(); }, 'video_' + page); }
            else if (t === 'img') uploadFile('image/*', url => { s.img = url; fin(); }, 'shape_' + page); else fin();
        };
        addEventListener('pointermove', mv); addEventListener('pointerup', up);
    }
    function setTool(t) {
        tool = t;
        document.querySelectorAll('#hzBox button[data-t]').forEach(b => b.classList.toggle('on', b.dataset.t === t));
        document.body.classList.toggle('hz-draw', t !== 'sel');
        if (t !== 'sel') { select(null); msg('Протягніть мишею (або пальцем) у потрібному місці сторінки, щоб намалювати. Esc — скасувати.'); }
    }
    const FONTS = [['', 'Шрифт сайту'], ['Montserrat,sans-serif', 'Montserrat'], ['Arial,sans-serif', 'Arial'], ['"Segoe UI",sans-serif', 'Segoe UI'], ['Georgia,serif', 'Georgia'], ['"Times New Roman",serif', 'Times'], ['"Courier New",monospace', 'Courier'], ['Impact,sans-serif', 'Impact'], ['"Comic Sans MS",cursive', 'Comic Sans']];
    function props() {
        let p = document.getElementById('hzProps');
        const el = selEl();
        if (!sel || !el || !editing) { if (p) p.remove(); sel = el ? sel : null; return; }
        if (!p) { p = document.createElement('div'); p.id = 'hzProps'; document.body.appendChild(p); }
        p.innerHTML = ''; syncR = null;
        const sh = shp();
        if (!sh) selStyle = S(yk(el));
        const o = sh || selStyle;
        const fin = () => { if (sh) commitShapes(); else commitEl(el); };
        const live = () => { if (sh) drawShapes(); else styEl(el, selStyle); };
        const setv = (k, v, final) => { if (v === '' || v == null || v === false) delete o[k]; else o[k] = v; live(); if (final) fin(); };
        const grp = t => { const g = document.createElement('span'); g.className = 'g'; if (t) g.innerHTML = '<small>' + esc(t) + '</small>'; p.appendChild(g); return g; };
        const bt = (g, t, title, fn, cls) => { const b = document.createElement('button'); b.type = 'button'; b.textContent = t; b.title = title; if (cls) b.className = cls; b.onclick = fn; g.appendChild(b); return b; };
        const inp = (g, type, k, title, a) => {
            const i = document.createElement('input'); i.type = type; i.title = title; Object.assign(i, a || {});
            const v = o[k] != null ? o[k] : (a && a.def != null ? a.def : '');
            i.value = type === 'color' ? (/^#[0-9a-f]{6}$/i.test(v) ? v : (a && a.def) || '#ffffff') : v;
            const val = () => type === 'color' ? i.value : (i.value === '' ? '' : +i.value);
            i.oninput = () => setv(k, val(), false); i.onchange = () => setv(k, val(), true);
            g.appendChild(i); return i;
        };
        const col = (g, k, title, def) => { inp(g, 'color', k, title, { def: def }); bt(g, '✕', 'Без кольору', () => { setv(k, '', true); props(); }, 'x'); };
        const tog = (g, k, t, title) => bt(g, t, title, () => { setv(k, o[k] ? '' : 1, true); props(); }, o[k] ? 'on' : '');
        const cs = getComputedStyle(sh ? (el.firstElementChild || el) : el);
        const corners = () => {
            const g = grp('Кути'), top = sh ? maxR(el) : Math.min(200, maxR(el)), own = sh ? '0' : getComputedStyle(el).borderTopLeftRadius, base = /%$/.test(own) ? top : Math.round(parseFloat(own)) || 0;
            const cur = () => o.r != null ? +o.r : base, on = i => cur() > 0 && (o.rc || '1111')[i] === '1';
            const set = (v, final) => { if (v > 0) o.r = Math.min(999, v); else { if (sh) delete o.r; else o.r = 0; if (final) delete o.rc; } live(); if (final) fin(); sync(final); };
            const flip = i => {
                const c = [0, 1, 2, 3].map(n => on(n) !== (n === i));
                if (!c.includes(true)) return set(0, true);
                if (c.includes(false)) o.rc = c.map(Number).join(''); else delete o.rc;
                set(cur() || Math.min(24, top), true);
            };
            const pre = [[0, 'Прямі'], [12, 'Трохи'], [28, 'Більше'], [999, 'Круглі']].map(a => [a[0], bt(g, a[1], 'Усі вибрані кути: ' + a[1].toLowerCase(), () => { set(a[0], true); props(); })]);
            const num = type => { const i = document.createElement('input'); Object.assign(i, { type: type, title: 'Заокруглення кутів (пікселі)', min: 0, max: top }); i.oninput = () => set(+i.value, false); i.onchange = () => set(+i.value, true); g.appendChild(i); return i; };
            const range = num('range'), exact = num('number');
            const one = [[0, 'Лівий верхній'], [1, 'Правий верхній'], [3, 'Лівий нижній'], [2, 'Правий нижній']].map(a => { const b = bt(g, '', a[1] + ' кут: заокруглити або випрямити', () => { flip(a[0]); props(); }); b.setAttribute('aria-label', b.title); b.innerHTML = '<span class="k k' + a[0] + '"></span>'; return [a[0], b]; });
            const sync = all => {
                const v = Math.min(cur(), top);
                [range, exact].forEach(i => { if (all || document.activeElement !== i) i.value = v; });
                pre.forEach(a => a[1].classList.toggle('on', a[0] === 999 ? cur() >= top : a[0] === cur()));
                one.forEach(a => a[1].classList.toggle('on', on(a[0])));
            };
            sync(true); syncR = sync;
        };
        const names = { rect: '▭ Прямокутник', ell: '◯ Еліпс', line: '╱ Лінія', text: 'T Напис', img: '🖼 Фото', vid: '🎬 Відео' };
        const name = sh ? names[sh.t] : (el.tagName === 'VIDEO' ? '🎬 Відео' : el.tagName === 'IMG' ? '🖼 Фото' : /^(A|BUTTON)$/.test(el.tagName) ? '🔗 Кнопка' : /^H\d$/.test(el.tagName) ? '🔠 Заголовок' : ownText(el) ? '📝 Текст' : '▦ Блок');
        const g0 = grp(); g0.insertAdjacentHTML('beforeend', '<b>' + name + '</b>');
        if (!sh && el.matches('[data-hz-t],img[data-hz-i],a[data-hz-h],[data-hz-g],[data-team-avatar],[data-team-diploma]') && openEditor) bt(g0, '✏️ Змінити', 'Змінити текст, фото чи посилання (або двічі клацніть)', () => openEditor(el), 'on');
        if (!sh && el.parentElement && el.parentElement !== document.body && !blocked(el.parentElement)) bt(g0, '⬆ Більший блок', 'Вибрати блок, у якому лежить цей елемент', () => select({ el: el.parentElement }));
        if (sh && sh.t === 'vid') bt(g0, '🎬 Інше відео', 'Замінити файл відео', () => uploadFile('video/mp4,video/webm,video/quicktime', url => { sh.vid = url; drawShapes(); commitShapes(); }, 'video_' + page), 'on');
        if (!sh && el.tagName === 'VIDEO') bt(g0, '🎬 Інше відео', 'Замінити файл відео', () => uploadFile('video/mp4,video/webm,video/quicktime', url => { const k = el.dataset.hzI; snap(k); el.src = pv[url] || url; mark(k, JSON.stringify({ u: url, o: srcH(el) })); }, 'video_' + page), 'on');
        if (sh && sh.t !== 'line' && sh.t !== 'ell') corners();
        const hasText = sh ? (sh.t !== 'line' && sh.t !== 'img' && sh.t !== 'vid') || !!sh.txt : !!el.textContent.trim();
        if (sh && sh.t !== 'line' && sh.t !== 'vid') {
            const g = grp('Текст'); const ta = document.createElement('textarea'); ta.value = sh.txt || ''; ta.placeholder = 'напишіть тут…';
            ta.oninput = () => setv('txt', ta.value, false); ta.onchange = () => { setv('txt', ta.value, true); props(); }; g.appendChild(ta);
        }
        if (hasText) {
            const g = grp('Шрифт');
            const s = document.createElement('select'); s.innerHTML = FONTS.map(f => '<option value="' + esc(f[0]) + '">' + esc(f[1]) + '</option>').join(''); s.value = o.ff || ''; s.onchange = () => setv('ff', s.value, true); g.appendChild(s);
            bt(g, 'A−', 'Менший шрифт', () => { setv('fs', Math.max(6, (o.fs || parseInt(cs.fontSize) || 16) - 2), true); props(); });
            inp(g, 'number', 'fs', 'Розмір шрифту (пікселі)', { min: 6, max: 200, def: o.fs || parseInt(cs.fontSize) || '' });
            bt(g, 'A+', 'Більший шрифт', () => { setv('fs', Math.min(200, (o.fs || parseInt(cs.fontSize) || 16) + 2), true); props(); });
            col(g, 'c', 'Колір тексту', '#ffffff');
            tog(g, 'b', 'Ж', 'Жирний'); tog(g, 'i', 'К', 'Курсив'); if (!sh) tog(g, 'u', 'П', 'Підкреслений');
            [['left', '⯇', 'Ліворуч'], ['center', '≡', 'По центру'], ['right', '⯈', 'Праворуч']].concat(sh ? [] : [['justify', '☰', 'По ширині']]).forEach(a => bt(g, a[1], a[2], () => { setv('al', o.al === a[0] ? '' : a[0], true); props(); }, o.al === a[0] ? 'on' : ''));
        }
        if (!sh || (sh.t !== 'line' && sh.t !== 'vid')) { const g = grp('Заливка'); col(g, sh ? 'fill' : 'bg', 'Колір заливки', '#20c997'); if (sh) bt(g, '🖼', 'Фото всередині фігури', () => uploadFile('image/*', url => { sh.img = url; drawShapes(); commitShapes(); }, 'shape_' + page)); if (sh && sh.img) bt(g, sh.fit === 'contain' ? 'Вмістити' : 'Заповнити', 'Як вписати фото', () => { setv('fit', sh.fit === 'contain' ? '' : 'contain', true); props(); }); if (sh && sh.img) bt(g, '✕🖼', 'Прибрати фото', () => { setv('img', '', true); props(); }, 'x'); }
        { const g = grp(sh && sh.t === 'line' ? 'Лінія' : 'Обведення'); inp(g, 'number', sh ? 'sw' : 'bw', 'Товщина (пікселі)', { min: 0, max: 40, def: 0 }); col(g, sh ? 'sc' : 'bc', 'Колір обведення', '#20c997'); if (sh && sh.t === 'line') bt(g, '⇅', 'Змінити нахил лінії', () => { setv('up', sh.up ? '' : 1, true); props(); }); }
        { const g = grp('Прозорість'); inp(g, 'range', 'op', 'Прозорість', { min: 0.05, max: 1, step: 0.05, def: 1 }); }
        if (!sh) corners();
        if (!sh) { const g = grp('Відступи'); inp(g, 'range', 'p', 'Внутрішні відступи', { min: 0, max: 100, def: 0 }); }
        if (sh) { const g = grp('Поворот'); inp(g, 'range', 'rot', 'Поворот (градуси)', { min: -180, max: 180, def: 0 }); }
        { const g = grp(); tog(g, sh ? 'shd' : 'sh', '◪ Тінь', 'Тінь'); }
        if (!sh) { const g = grp('Ширина'); inp(g, 'number', 'w', 'Ширина (пікселі)', { min: 20, max: 3000, def: '' }); bt(g, 'Авто', 'Ширина як була', () => { setv('w', '', true); props(); }); }
        { const g = grp('Шар'); bt(g, '⤒', 'На передній план', () => { setv('z', (+o.z || (sh ? 5 : 0)) + 1, true); props(); }); bt(g, '⤓', 'Назад', () => { setv('z', (+o.z || (sh ? 5 : 0)) - 1, true); props(); }); }
        const ge = grp();
        if (!sh && (o.x || o.y)) bt(ge, '⌖ На місце', 'Повернути на початкове місце', () => { delete o.x; delete o.y; live(); fin(); props(); });
        if (sh) bt(ge, '⧉ Копія', 'Копія фігури (Ctrl+D)', dupShape);
        if (!sh && Object.keys(o).some(k => k !== 'del')) bt(ge, '♻ Скинути вигляд', 'Прибрати всі зміни вигляду цього елемента', () => { Object.keys(o).forEach(k => { if (k !== 'del') delete o[k]; }); live(); fin(); props(); });
        if (!sh && o.del) bt(ge, '↩ Повернути', 'Знову показати відвідувачам', () => { delEl(el, false); props(); }, 'on');
        else bt(ge, '🗑 Видалити', sh ? 'Видалити фігуру (Delete)' : 'Прибрати цей елемент з сайту повністю (Delete)', delSel, 'red');
        bt(ge, '✕', 'Зняти вибір (Esc)', () => select(null), 'x');
    }
    function roundDot(o, el, b) {
        const d = o.querySelector('.rd'), s = shp(), on = roundable(s); d.style.display = on ? 'block' : 'none'; if (!on) return;
        const w = el.offsetWidth, h = el.offsetHeight, top = maxR(el), m = Math.min(top, Math.max(16, +s.r || 0)), x = w / 2 - m, y = m - h / 2, a = (+s.rot || 0) * Math.PI / 180;
        d.style.left = (b.width / 2 + x * Math.cos(a) - y * Math.sin(a) - 10) + 'px';
        d.style.top = (b.height / 2 + x * Math.sin(a) + y * Math.cos(a) - 10) + 'px';
    }
    function selLoop() {
        const o = document.getElementById('hzSel'); if (!o) return;
        const el = selEl();
        if (!el || preview || !el.isConnected) o.style.display = 'none';
        else { const r = el.getBoundingClientRect(); o.style.cssText = 'display:block;left:' + r.left + 'px;top:' + r.top + 'px;width:' + r.width + 'px;height:' + r.height + 'px'; roundDot(o, el, r); }
        requestAnimationFrame(selLoop);
    }
    function drawTools() {
        const b = document.createElement('div'); b.id = 'hzBox';
        [['sel', '↖', 'Вибір: клік — вибрати, двічі — змінити текст, ✥ — посунути'], ['rect', '▭', 'Прямокутник: протягніть мишею'], ['soft', '▢', 'Прямокутник із заокругленими кутами: протягніть мишею'], ['ell', '◯', 'Еліпс / коло'], ['line', '╱', 'Лінія'], ['text', 'T', 'Напис'], ['img', '🖼', 'Фото'], ['vid', '🎬', 'Відео: протягніть рамку й виберіть файл (до 35 МБ)']].forEach(a => { const x = document.createElement('button'); x.type = 'button'; x.dataset.t = a[0]; x.textContent = a[1]; x.title = a[2]; x.onclick = () => setTool(tool === a[0] ? 'sel' : a[0]); b.appendChild(x); });
        const u = document.createElement('button'); u.type = 'button'; u.textContent = '↶'; u.title = 'Крок назад (Ctrl+Z)'; u.onclick = undo; b.appendChild(u);
        document.body.appendChild(b);
        const o = document.createElement('div'); o.id = 'hzSel'; o.innerHTML = '<i class="mv" title="Тягніть — посунути">✥</i><i class="rs" title="Тягніть — змінити розмір">⤡</i><i class="rd" title="Тягніть до середини — заокруглити кути"></i>'; document.body.appendChild(o);
        o.querySelector('.mv').addEventListener('pointerdown', e => dragStart(e, 'mv'));
        o.querySelector('.rs').addEventListener('pointerdown', e => dragStart(e, 'rs'));
        o.querySelector('.rd').addEventListener('pointerdown', roundStart);
        setTool('sel');
        requestAnimationFrame(selLoop);
        document.addEventListener('pointerdown', e => {
            if (!editing || preview || e.button > 0 || e.target.closest('#hzCmsBar,#hzCmsDlg,#hzProps,#hzBox,#hzSel,.hz-tools')) return;
            if (tool !== 'sel') return drawStart(e);
            const sh = e.target.closest('.hz-shape');
            if (sh) { select({ id: sh.dataset.id }); dragStart(e, 'mv'); }
        }, true);
        document.addEventListener('keydown', e => {
            if (!editing || preview || document.getElementById('hzCmsDlg')) return;
            const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) || e.target.isContentEditable;
            if (typing) return;
            if ((e.ctrlKey || e.metaKey) && /^[zZяЯ]$/.test(e.key)) { e.preventDefault(); undo(); return; }
            if (e.key === 'Escape') { if (tool !== 'sel') setTool('sel'); else select(null); return; }
            if (!sel) return;
            if (e.key === 'Delete') { e.preventDefault(); delSel(); return; }
            if ((e.ctrlKey || e.metaKey) && /^[dDвВ]$/.test(e.key) && shp()) { e.preventDefault(); dupShape(); return; }
            const d = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
            if (d) { e.preventDefault(); const n = e.shiftKey ? 10 : 1; nudge(d[0] * n, d[1] * n); }
        });
    }

    async function save() {
        if (!Object.keys(changed).length) { msg('Немає змін'); return; }
        const sb = document.getElementById('hzSave');
        if (sb.disabled) return;
        sb.disabled = true;
        const changes = {...changed};
        const expected = Object.fromEntries(Object.keys(changes).map(k => [k,baseline[k] ?? null]));
        msg('Зберігаю…');
        try {
            const r = await fetch(API + '/api/admin/site-content', { method:'POST', headers:{'Content-Type':'application/json'},
                body:JSON.stringify({staffToken:creds.staffToken,changes,expected}), signal:AbortSignal.timeout(60000) });
            const j = await r.json().catch(() => ({}));
            if (!r.ok || !j.success) return msg(j.error || 'Чернетку залишено. Повторіть спробу.');
            for (const [key,v] of Object.entries(changes)) {
                if (v === null) delete baseline[key]; else baseline[key] = v;
                if ((content[key] ?? null) === v) delete changed[key]; else changed[key] = content[key] ?? null;
            }
            try { localStorage.removeItem('hz_sc'); } catch {}
            remember();
            msg(Object.keys(changed).length ? 'Перші зміни збережено. Нові ще не опубліковано.' : 'Зміни опубліковано');
        } catch { msg('Збереження не підтверджено. Повторіть спробу.'); }
        finally { sb.disabled = false; }
    }

    function underPoint(e, sel) {
        if (!e.clientX && !e.clientY) return null;
        return document.elementsFromPoint(e.clientX, e.clientY).find(x => x.matches && x.matches(sel) && !blocked(x)) || null;
    }
    function startEdit() {
        editing = true;
        editCss();
        document.body.classList.add('hz-edit');
        const intro = document.getElementById('introOverlay'); if (intro) intro.remove();
        topSections().forEach(el => { if (el.dataset.hzOurHide && secState(el) !== '2') { el.style.display = ''; delete el.dataset.hzOurHide; } if (secState(el) !== '2') decorate(el); });
        document.querySelectorAll('[data-hz-empty="1"],img[data-hz-off="1"]').forEach(el => { el.style.display = ''; });
        const bar = document.createElement('div'); bar.id = 'hzCmsBar';
        bar.setAttribute('aria-label','Панель редагування');
        bar.innerHTML = '<b>✏️ Редагування</b><span role="status" id="hzMsg">Натисніть на текст, фото чи кнопку, щоб змінити. У кутку кожного розділу: ↑ ↓ 🙈 🗑 ➕.</span>' +
            '<button class="gh" id="hzView" title="Натискання працюють як у звичайного відвідувача (меню, вкладки)">👆 Перегляд</button>' +
            '<button class="gh" id="hzSeo">🔎 Гугл</button><button class="gh" id="hzRestore" style="display:none"></button>' +
            '<button class="gh" id="hzAdd">➕ Блок у кінець</button><button class="pri" id="hzSave">💾 Зберегти (0)</button>' +
            '<button class="gh" id="hzBackup">Завантажити чернетку</button><button class="gh" id="hzUndo" title="Відкинути все незбережене">↶ Скасувати</button><button class="gh" id="hzExit">Вийти</button>';
        if (isP) {
            const settings = document.createElement('button');
            settings.className = 'gh';
            settings.textContent = 'Назва й посилання';
            settings.onclick = () => {
                const pages = J('pages',[]);
                const pg = pages.find(p => p.slug === slug);
                if (!pg) return msg('Створіть сторінку в панелі керування.');
                dialog('Налаштування сторінки',[
                    {k:'title',label:'Назва',v:pg.title},
                    {k:'listed',type:'select',label:'Посилання внизу головної',v:pg.listed ? 'yes' : 'no',opts:[['no','Лише за прямим посиланням'],['yes','Показувати на головній']]}
                ],o => {
                    if (!o.title.trim() || o.title.trim().length > 100) return msg('Введіть назву до 100 символів.');
                    pg.title = o.title.trim();
                    pg.listed = o.listed === 'yes';
                    document.getElementById('hzTitle').textContent = pg.title;
                    document.title = pg.title + ' | Надія';
                    mark('pages',JSON.stringify(pages));
                });
            };
            bar.appendChild(settings);
        }
        const back = document.createElement('button');
        back.className = 'gh';
        back.textContent = 'До панелі';
        back.onclick = () => {
            if (document.getElementById('hzSave').disabled) return;
            let owner = null;
            try { if (window.parent !== window && window.parent.location.pathname.replace(/\.html$/, '') !== '/doctor-dashboard') owner = window.parent; } catch (e) {}
            if (!owner) return location.assign('/admin#pages');
            if (!Object.keys(changed).length || confirm('Є незбережені зміни. Вийти без збереження?')) owner.location.hash = '#pages';
        };
        bar.appendChild(back);
        document.body.appendChild(bar);
        document.body.style.paddingBottom = (bar.offsetHeight + 16) + 'px';
        document.getElementById('hzSave').onclick = save;
        document.getElementById('hzBackup').onclick = backup;
        remember();
        document.getElementById('hzAdd').onclick = () => addBlock('');
        document.getElementById('hzSeo').onclick = editSeo;
        document.getElementById('hzRestore').onclick = restoreDialog;
        document.getElementById('hzView').onclick = e => { preview = !preview; e.currentTarget.classList.toggle('on', preview); document.body.classList.toggle('hz-view', preview); drawShapes(); props(); msg(preview ? 'Режим перегляду: меню й кнопки працюють як на сайті. Натисніть «👆 Перегляд» ще раз, щоб редагувати.' : 'Режим редагування.'); };
        document.getElementById('hzUndo').onclick = () => { if (!Object.keys(changed).length) { msg('Немає незбережених змін'); return; } if (!confirm('Відкинути всі незбережені зміни на цій сторінці?')) return; if (document.getElementById("hzSave").disabled) return; Object.keys(changed).forEach(k => delete changed[k]); remember(); location.reload(); };
        document.getElementById('hzExit').onclick = () => { if (Object.keys(changed).length && !confirm('Є незбережені зміни. Вийти без збереження?')) return; if (document.getElementById("hzSave").disabled) return; Object.keys(changed).forEach(k => delete changed[k]); remember(); history.replaceState(null, '', location.pathname + location.search); location.reload(); };
        document.addEventListener('keydown', e => { if ((e.ctrlKey || e.metaKey) && (e.key === 's' || e.key === 'ы' || e.key === 'і') && !document.getElementById('hzCmsDlg')) { e.preventDefault(); save(); } });
        document.addEventListener('click', e => {
            if (blocked(e.target) || preview) return;
            if (tool !== 'sel' || Date.now() - drewAt < 400) { e.preventDefault(); e.stopPropagation(); return; }
            const blk = e.target.closest('.hz-block');
            if (blk) { e.preventDefault(); e.stopPropagation(); editBlock(blk); return; }
            if (e.detail < 2) { const t = pickEl(e.target); if (t) { e.preventDefault(); e.stopPropagation(); select({ el: t }); msg('Вибрано. Вгорі — шрифт, колір, заливка, рамка, тінь, шар, 🗑. ✥ — посунути, ⤡ — ширина. Двічі клацніть — змінити текст.'); return; } }
            legacy(e);
        }, true);
        openEditor = el => legacy({ target: el, clientX: 0, clientY: 0, preventDefault() {}, stopPropagation() {} });
        function legacy(e) {
            const av = e.target.closest('[data-team-avatar]'), dip = e.target.closest('[data-team-diploma]');
            if (av || dip) {
                e.preventDefault(); e.stopPropagation();
                const n = (av || dip).getAttribute(av ? 'data-team-avatar' : 'data-team-diploma');
                const key = av ? 'team' + n + '.photo' : 'team' + n + '.diploma';
                return uploadFile(av ? 'image/*' : 'image/*,application/pdf', (url, p) => {
                    if (av) { av.textContent = ''; av.style.backgroundImage = "url('" + p + "')"; av.style.backgroundSize = 'cover'; av.style.backgroundPosition = 'center'; }
                    else dip.innerHTML = '<a href="' + esc(url) + '" target="_blank" rel="noopener" style="color:#20c997">📎 Диплом / сертифікат</a>';
                    mark(key, url);
                }, key);
            }
            const t = e.target.closest('[data-hz-t]');
            if (t && !t.hasAttribute('data-hz-i')) { e.preventDefault(); e.stopPropagation(); return editText(t); }
            const im = e.target.closest('img[data-hz-i]') || underPoint(e, 'img[data-hz-i]');
            if (im) { e.preventDefault(); e.stopPropagation(); return editImg(im); }
            const a = e.target.closest('a[data-hz-h]');
            if (a) { e.preventDefault(); e.stopPropagation(); return editLinkOnly(a); }
            const g = e.target.closest('[data-hz-g]');
            if (g) { e.preventDefault(); e.stopPropagation(); return dialog('🖼 Фонове фото', [{ k: 'g', label: 'Фото', type: 'img', v: unpack(content[g.dataset.hzG]).u || '' }], o => setBg(g, o.g)); }
            const any = e.target.closest('a,button');
            if (any) { e.preventDefault(); e.stopPropagation(); msg('Цей вміст підтягується автоматично (новини, відгуки, списки) — він змінюється у відповідному розділі кабінету. Щоб натиснути як відвідувач — «👆 Перегляд».'); }
        }
        drawTools(); applyStyles(); drawShapes();
        window.addEventListener('beforeunload', e => { if (Object.keys(changed).length) { e.preventDefault(); e.returnValue = ''; } });
        hiddenApply();
        if (moved.length) { moved.forEach(([from, to]) => { if (content[from] != null) { const v = content[from]; mark(from, null); mark(to, v); } }); msg('Сторінка змінилась після останнього редагування — ваші тексти перенесено на правильні місця. Натисніть «Зберегти».'); }
    }

    function applyEverything() {
        applyTheme(J('theme', null));
        if (isP) {
            const pages = J('pages',[]);
            const pg = Array.isArray(pages) && pages.find(x => x && x.slug === slug);
            const h = document.getElementById('hzTitle');
            if (pg) { document.title = pg.title + ' | Надія'; if (h) h.textContent = pg.title; }
            else if (h && !wantEdit) h.textContent = 'Сторінку не знайдено';
        }
        const links = document.getElementById('siteExtraPages');
        if (links) {
            links.replaceChildren();
            const pages = J('pages',[]);
            if (Array.isArray(pages)) for (const p of pages) {
                if (p?.listed !== true || !/^[a-z0-9_-]{1,40}$/i.test(p.slug) || !p.title) continue;
                const a = document.createElement('a');
                a.href = '/p.html?s=' + p.slug;
                a.textContent = p.title;
                links.appendChild(a);
            }
            links.hidden = !links.childElementCount;
        }
        applyAll();
        applyMeta();
        window.dispatchEvent(new CustomEvent('site-content-ready',{detail:content}));
    }
    async function boot() {
        tagAll();
        blockCss();
        let cached = null;
        if (!wantEdit) try { cached = localStorage.getItem('hz_sc'); if (cached) { content = JSON.parse(cached) || {}; applyEverything(); } } catch (e) { cached = null; }
        let fresh = null;
        try { const r = await fetch(API + '/api/site-content', { cache: 'no-store' }); if (r.ok) fresh = await r.json(); } catch (e) {}
        if (fresh && typeof fresh === 'object' && !Array.isArray(fresh)) {
            const str = JSON.stringify(fresh);
            try { localStorage.setItem('hz_sc', str); } catch (e) {}
            if (str !== cached) { if (cached) document.querySelectorAll('.hz-block').forEach(x => x.remove()); content = fresh; applyEverything(); }
        } else if (!cached) { content = {}; applyEverything(); }
        if (wantEdit) {
            if (!fresh || Array.isArray(fresh) || typeof fresh !== 'object') {
                alert('Дані не завантажено. Оновіть сторінку перед редагуванням.');
                return;
            }
            baseline = {...fresh};
            try {
                const draft = JSON.parse(sessionStorage.getItem(draftKey));
                if (draft?.changed && (draft.created || confirm('Відновити неопубліковану чернетку цієї сторінки?'))) {
                    for (const [k,v] of Object.entries(draft.changed)) {
                        baseline[k] = draft.expected[k];
                        changed[k] = v;
                        if (v === null) delete content[k]; else content[k] = v;
                    }
                    document.querySelectorAll('.hz-block').forEach(x => x.remove());
                    applyEverything();
                }
            } catch {}
            startEdit();
        }
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})();
