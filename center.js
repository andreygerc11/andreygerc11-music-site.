const center = (() => {
    const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    })[c]);
    const plain = value => String(value ?? '').replace(/<[^>]*>/g, ' ').trim();
    const url = value => {
        if (typeof value !== 'string' || !value.trim()) return '';
        try {
            const u = new URL(value, location.href);
            if (u.username || u.password || (u.protocol !== 'https:' && !(u.origin === location.origin && u.protocol === 'http:'))) return '';
            return u.href;
        } catch { return ''; }
    };
    const video = value => {
        const src = url(value);
        if (!src) return '';
        const u = new URL(src);
        if (!/^(www\.)?(youtube\.com|youtube-nocookie\.com|youtu\.be)$/.test(u.hostname)) return '';
        const id = u.hostname.endsWith('youtu.be') ? u.pathname.slice(1) : u.searchParams.get('v') || u.pathname.split('/embed/')[1];
        return /^[\w-]{11}$/.test(id || '') ? 'https://www.youtube-nocookie.com/embed/' + id : '';
    };
    const posts = async () => {
        const res = await fetch('https://andreygerc11-music-site.onrender.com/api/blog', { cache: 'no-store', signal: AbortSignal.timeout(30000) });
        if (!res.ok) throw Error();
        const items = await res.json();
        if (!Array.isArray(items)) throw Error();
        return items.filter(p => p && typeof p === 'object').map((p, i) => ({
            id: /^[a-zA-Z0-9_-]{1,64}$/.test(String(p.id ?? '')) ? String(p.id) : 'item-' + i,
            date: plain(p.date),
            title: plain(p.title).replace(/\s+/g, ' '),
            content: plain(p.content || p.text),
            category: p.category || 'news',
            author: plain(p.author),
            imageUrl: url(p.imageUrl),
            videoUrl: video(p.videoUrl)
        }));
    };
    const hub = p => p.category === 'rehab_wife' || (p.category === 'rehab' && !/(^|[^а-яіїєґ’'ʼ])(рак|онко)/iu.test(p.title + ' ' + p.content));
    const formatted = value => escape(value).replace(/\*\*(.*?)\*\*/g, '<b>$1</b>').replace(/\n/g, '<br>');
    function toggle(button) {
        const wrapper = document.getElementById(button.getAttribute('aria-controls'));
        if (!wrapper) return;
        const open = wrapper.classList.toggle('expanded');
        button.setAttribute('aria-expanded', String(open));
        button.textContent = open ? 'Згорнути ↑' : 'Читати повністю ↓';
        if (!open && wrapper.getBoundingClientRect().top < 0) wrapper.closest('article').scrollIntoView();
    }
    function reveal() {
        if (!location.hash.startsWith('#article-')) return;
        const article = document.getElementById(location.hash.slice(1));
        if (!article) return;
        const button = article.querySelector('button[aria-expanded="false"]');
        if (button) toggle(button);
        article.focus({ preventScroll: true });
        article.scrollIntoView({ behavior: 'instant' });
    }
    function init() {
        if (!window.AOS || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
        try {
            window.AOS.init({ duration: 430, once: true, offset: 25 });
            document.documentElement.classList.add('motion-ready');
        } catch {}
    }
    return { escape, plain, url, posts, hub, formatted, toggle, reveal, init };
})();
