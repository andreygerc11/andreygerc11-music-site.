(() => {
    const page = location.pathname.replace(/\.html$/, '').replace(/\/index$/, '/') || '/';
    if (!['/', '/medical_hub', '/blog', '/contacts', '/public_offer', '/privacy_policy', '/music', '/music-new', '/apps'].includes(page) || window.top !== window || location.hash.startsWith('#edit')) return;
    const key = 'nadiya_preferences_1';
    const adsPage = ['/blog','/medical_hub'].includes(page);
    const read = () => {
        try {
            const p = JSON.parse(localStorage.getItem(key));
            return p && p.until > Date.now() ? p : null;
        } catch { return null; }
    };
    const preferences = read();
    const allowStats = () => {
        try { return !localStorage.getItem('nadiya_no_track') && !navigator.globalPrivacyControl && navigator.doNotTrack !== '1'; } catch { return false; }
    };
    function load(src) {
        const script = document.createElement('script');
        script.src = src;
        script.async = true;
        script.crossOrigin = 'anonymous';
        script.referrerPolicy = 'no-referrer';
        document.head.append(script);
    }
    function start(p) {
        if (!p || !allowStats()) return;
        if (p.stats) {
            const url = 'https://andreygerc11-music-site.onrender.com/api/hit';
            fetch(url, {method:'POST', body:JSON.stringify({p:page, consent:true}), credentials:'omit', referrerPolicy:'no-referrer',keepalive:true}).catch(() => {});
            if (page !== '/apps') {
                window.dataLayer = window.dataLayer || [];
                function gtag(){ window.dataLayer.push(arguments); }
                gtag('consent','default',{ad_storage:'denied', ad_user_data:'denied', ad_personalization:'denied', analytics_storage:'granted'});
                gtag('js',new Date());
                gtag('config','G-DHLXH7C8QT',{page_location:location.origin + page,page_referrer:'',allow_google_signals:false,allow_ad_personalization_signals:false});
                load('https://www.googletagmanager.com/gtag/js?id=G-DHLXH7C8QT');
            }
        }
        if (adsPage && p.ads) load('https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=ca-pub-8156708104768404');
    }
    function choose() {
        if (document.getElementById('privacyChoice')) return;
        const panel = document.createElement('section');
        panel.id = 'privacyChoice';
        panel.setAttribute('role','region');
        panel.setAttribute('aria-label','Налаштування приватності');
        panel.style.cssText = 'position:fixed;bottom:12px;left:12px;z-index:100000;width:min(440px,calc(100vw - 24px));box-sizing:border-box;max-height:80dvh;overflow:auto;background:#102521;color:#f7fffd;border:1px solid #577b71;box-shadow:0 12px 44px #0005;border-radius:18px;padding:18px;text-align:left;font:15px/1.45 system-ui';
        panel.innerHTML = '<strong>Налаштування приватності</strong><div style="margin:7px 0">Для входу та налаштувань потрібне сховище браузера. Статистику й рекламу можна вимкнути. <a href="/privacy_policy.html#cookies" style="color:#87efd4;text-decoration:underline">Докладніше</a></div><label><input type="checkbox" id="allowStats"> Статистика сайту та Google Analytics</label><br><label><input type="checkbox" id="allowAds"> Реклама Google у блозі й медичному хабі</label><div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:12px"><button>Лише необхідні</button><button>Зберегти вибір</button></div>';
        const old = read();
        const [stat,ad] = panel.querySelectorAll('input');
        stat.checked = !!old?.stats;
        ad.checked = !!old?.ads;
        for (const input of [stat,ad]) input.style.cssText = 'appearance:auto;width:17px;height:17px;accent-color:#4be0b0;margin:5px 6px 5px 0;vertical-align:middle';
        panel.querySelectorAll('button').forEach((b,i) => {
            b.style.cssText = 'background:#d1f9e9;color:#11332c;font:600 14px system-ui;min-height:42px;padding:10px;border-radius:9px;border:none;cursor:pointer;flex:1';
            b.onclick = () => {
                const choice = {stats:!!i && stat.checked,ads:!!i && ad.checked,until:Date.now()+180*86400000};
                try {
                    localStorage.setItem(key,JSON.stringify(choice));
                    if (!choice.stats) {
                        localStorage.removeItem('nv');
                        for (const c of document.cookie.split(';')) {
                            const k = c.split('=')[0].trim();
                            if (/^_ga($|_)/.test(k)) for (const d of ['','; Domain='+location.hostname]) document.cookie = k+'=; Max-Age=0; Path=/'+d;
                        }
                    }
                } catch { panel.remove(); return; }
                panel.remove();
                if (old) location.reload(); else start(choice);
            };
        });
        document.body.append(panel);
    }
    document.querySelectorAll('[data-privacy-settings]').forEach(b => b.addEventListener('click', choose));
    if (!preferences && page !== '/privacy_policy' && allowStats()) choose();
    else start(preferences);
})();
