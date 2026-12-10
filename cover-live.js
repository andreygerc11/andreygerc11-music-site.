(function () {
    var aux = null, auxFor = '', auxT = [], spT = null, spB = new Uint8Array(64), plv = 0, nv = { f: 0, p: 0.2, s: 0 }, nb = { f: 0, p: 0.2, s: 0 }, img, tim = null, ready = false, srcNow = '', cv, gl, prog, loc = {}, tex = null, texFor = null, S = 0, clock = 0, last = 0, ok = false;

    var VS = 'attribute vec2 a;varying vec2 uv;void main(){uv=a*0.5+0.5;gl_Position=vec4(a,0.0,1.0);}';
    var FS = [
        '#ifdef GL_FRAGMENT_PRECISION_HIGH','precision highp float;','#else','precision mediump float;','#endif',
        'uniform sampler2D tex,bgt,mkt,spt;uniform float t,bass,mid,treb,kick,lvl,m,pl,vo,bs;varying vec2 uv;',
        'float h(float n){return fract(sin(n*91.345)*47453.5453);}',
        'vec3 tx(vec2 q){return texture2D(tex,vec2(q.x,1.0-q.y)).rgb;}',
        'vec3 mk(float k,vec2 p){return texture2D(mkt,vec2((k+clamp(p.x,0.003,0.997))/3.0,p.y)).rgb;}',
        'float sp(float u){return texture2D(spt,vec2(clamp(u,0.01,0.99),0.5)).r;}',
        'mat2 rot(float a){float c=cos(a),s=sin(a);return mat2(c,-s,s,c);}',
        'vec3 hz(){',
        ' vec2 q=vec2(uv.x,1.0-uv.y);float K=kick*pl;float B=bs*pl;float V=vo*pl;',
        ' q+=(vec2(h(floor(t*40.0)),h(floor(t*40.0)+5.0))-0.5)*0.009*B*B*B;',
        ' vec3 o=texture2D(bgt,q).rgb;',
        ' vec2 cs=vec2(0.502,0.432);vec2 dq=q-cs;float r=length(dq);',
        ' float g=mk(2.0,q).r;',
        ' o+=g*vec3(0.3,0.55,1.0)*(0.35*sp(r*1.3)*pl+0.04*(0.5+0.5*sin(t*0.7-r*9.0)));',
        ' vec2 c1=vec2(0.4994,0.4489);float s1=1.0+0.004*sin(t*0.8)+0.05*B;vec2 p1=c1+(q-c1)/s1;',
        ' float g1=atan(q.y-c1.y,q.x-c1.x);float z1=pow(0.5+0.5*cos(g1-t*0.9),14.0)+pow(0.5+0.5*cos(g1-t*0.9+3.1416),14.0);',
        ' o=mix(o,tx(p1)*(1.0+0.8*B+z1*(0.3+1.6*V)),mk(0.0,p1).g);',
        ' vec2 c2=vec2(0.4993,0.4494);float s2=1.0+0.004*sin(t*0.6+1.0)+0.035*B+0.02*V;vec2 p2=c2+(q-c2)/s2;',
        ' float g2=atan(q.y-c2.y,q.x-c2.x);float z2=pow(0.5+0.5*cos(g2+t*0.7),18.0)+pow(0.5+0.5*cos(g2+t*0.7+2.094),18.0)+pow(0.5+0.5*cos(g2+t*0.7+4.189),18.0);',
        ' o=mix(o,tx(p2)*(1.0+0.5*B+z2*(0.25+1.5*V)),mk(0.0,p2).b);',
        ' float lf=step(q.x,0.5);float xq=(floor(q.x*125.0)+0.5)/125.0;',
        ' float u=clamp(lf>0.5?(0.27-xq)/0.27:(xq-0.73)/0.27,0.0,1.0);float fb=lf>0.5?0.34+u*0.2:0.5+u*0.25;',
        ' float A=(sp(fb)*(0.8+2.2*vo)-0.35)*pl+0.07*sin(t*1.4+xq*40.0)*(1.0-0.6*pl);',
        ' float fy=clamp(1.0+A,0.45,2.6);vec2 pw=vec2(q.x,0.452+(q.y-0.452)/fy);',
        ' o=mix(o,tx(pw)*(1.0+max(A,0.0)*0.6),mk(1.0,pw).r);',
        ' float ds=1.0+0.11*B+0.012*sin(t*0.5);vec2 ps=cs+rot(0.035*sin(t*0.25))*(dq/ds);',
        ' vec2 qs=ps-cs;float hs=h(floor(atan(qs.y,qs.x)*6.0)+floor(length(qs)*30.0)*7.0);',
        ' o=mix(o,tx(ps)*(1.0+0.5*treb*pl+0.6*B+0.35*(0.5+0.5*sin(t*(2.0+hs*4.0)+hs*30.0))),mk(1.0,ps).g);',
        ' float ss=1.0+0.012*(0.5+0.5*sin(t*0.9))+0.09*B;float f=clamp(1.0-r/0.29,0.0,1.0);',
        ' float tw=0.045*sin(t*0.3)+f*f*(0.16*sin(t*0.45)+0.3*V);vec2 pS=cs+rot(tw)*(dq/ss);',
        ' vec3 lS=tx(pS);vec2 dS=pS-cs;float gS=atan(dS.y,dS.x);float rS=length(dS);float ob=mk(2.0,pS).g;',
        ' float cm=pow(0.5+0.5*cos(2.0*gS-t*2.2),18.0)+pow(0.5+0.5*cos(3.0*gS+t*1.6+rS*20.0),22.0);',
        ' lS+=lS*ob*(cm*(0.45+2.4*V)+0.5*V+0.4*B);',
        ' lS+=vec3(0.45,0.5,1.0)*exp(-pow(length(q-vec2(0.51,0.44))/0.09,2.0))*(0.08*(0.5+0.5*sin(t*1.1))+0.5*B+0.25*V);',
        ' float lu=dot(lS,vec3(0.3,0.59,0.11));float sw=fract(t*0.16)*1.7-0.35;',
        ' lS+=lS*exp(-pow((pS.x*0.6+pS.y*0.4-sw-0.25)/0.03,2.0))*(1.0-ob)*smoothstep(0.25,0.6,lu)*(0.35+1.3*treb*pl);',
        ' o=mix(o,lS,mk(0.0,pS).r);',
        ' vec2 ct=vec2(0.5,0.80);vec2 pt=ct+(q-ct)/(1.0+0.045*V+0.012*B);float ca=0.006*V;',
        ' vec3 lt=vec3(tx(pt+vec2(ca,0.0)).r,tx(pt).g,tx(pt-vec2(ca,0.0)).b);',
        ' vec3 bl=vec3(0.0);for(int i=0;i<8;i++){float k=float(i)*0.785;bl+=tx(pt+vec2(cos(k),sin(k))*0.009);}bl/=8.0;',
        ' float gw=0.08+0.06*sin(t*2.1)+1.3*V+0.15*B;gw*=step(0.03,h(floor(t*12.0)))*0.9+0.1;',
        ' float tl=dot(lt,vec3(0.3,0.59,0.11));float sh=exp(-pow((pt.x-(fract(t*0.2)*1.8-0.4))/0.035,2.0))*smoothstep(0.55,0.85,tl);',
        ' lt+=bl*vec3(0.6,0.8,1.2)*gw*0.8+lt*smoothstep(0.5,0.9,tl)*gw*0.3+vec3(0.8,0.9,1.0)*sh*0.55;',
        ' float at=mk(1.0,pt).b;o=mix(o,lt,at);',
        ' float L2=dot(o,vec3(0.3,0.59,0.11));vec2 gg=floor(q*180.0);float hh=h(gg.x*13.0+gg.y*7.0);',
        ' o+=o*smoothstep(0.6,0.9,L2)*(1.0-at)*step(0.87,hh)*(0.5+0.5*sin(t*(3.0+hh*6.0)+hh*40.0))*(0.25+1.3*treb*pl);',
        ' return o*(1.0+0.05*B);}',
        'void main(){',
        ' if(m>0.5){gl_FragColor=vec4(hz(),1.0);return;}',
        ' vec2 p=uv;float yt=1.0-p.y;',
        ' float mask=smoothstep(0.06,0.28,yt)*(1.0-smoothstep(0.58,0.78,yt));',
        ' float a=(0.004+0.011*lvl+0.009*mid)*mask;',
        ' p.x+=sin(p.y*7.0+t*1.1)*a+sin(p.y*15.0-t*1.9)*a*0.3*treb;',
        ' p.y+=sin(p.x*6.0+t*0.9)*a*0.8;',
        ' p=(p-0.5)/(1.035+0.045*bass+0.03*kick)+0.5;',
        ' vec3 col=texture2D(tex,p).rgb;',
        ' col*=1.0+0.1*bass+0.1*kick;',
        ' float s=fract(t*0.09)*1.9-0.45;float d=(uv.x*0.7+(1.0-uv.y)*0.3)-s;',
        ' col+=vec3(0.45,0.8,1.0)*exp(-d*d*55.0)*(0.06+0.2*lvl);',
        ' for(int i=0;i<10;i++){float f=float(i);',
        '  vec2 c=vec2(h(f+1.0)+0.03*sin(t*0.4+f),fract(h(f+7.0)-t*(0.012+0.03*h(f+3.0))*(0.5+bass)));',
        '  float r=0.025+0.05*h(f+5.0);float dd=length(uv-c);',
        '  vec3 bc=mix(vec3(0.35,0.85,1.0),vec3(0.6,0.5,1.0),h(f+9.0));',
        '  col+=bc*smoothstep(r,0.0,dd)*(0.1+0.14*bass);}',
        ' gl_FragColor=vec4(col,1.0);}'
    ].join('\n');

    function sh(type, src) { var s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); return gl.getShaderParameter(s, gl.COMPILE_STATUS) ? s : null; }

    function setup() {
        gl = cv.getContext('webgl', { antialias: false, premultipliedAlpha: false });
        if (!gl) return false;
        var v = sh(gl.VERTEX_SHADER, VS), f = sh(gl.FRAGMENT_SHADER, FS);
        if (!v || !f) return false;
        prog = gl.createProgram(); gl.attachShader(prog, v); gl.attachShader(prog, f); gl.linkProgram(prog);
        if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return false;
        gl.useProgram(prog);
        var b = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, b);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
        var a = gl.getAttribLocation(prog, 'a'); gl.enableVertexAttribArray(a); gl.vertexAttribPointer(a, 2, gl.FLOAT, false, 0, 0);
        ['t', 'bass', 'mid', 'treb', 'kick', 'lvl', 'tex', 'm', 'pl', 'vo', 'bs', 'bgt', 'mkt', 'spt'].forEach(function (n) { loc[n] = gl.getUniformLocation(prog, n); });
        return true;
    }

    function loadTex() {
        var s = img.getAttribute('src');
        if (!s || s === srcNow) return;
        srcNow = s; ready = false;
        var im = new Image();
        im.onload = function () { tim = im; ready = true; };
        im.src = img.src;
    }

    function upload() {
        var side = Math.min(tim.naturalWidth, tim.naturalHeight);
        var tc = document.createElement('canvas'); tc.width = tc.height = 1024;
        tc.getContext('2d').drawImage(tim, (tim.naturalWidth - side) / 2, (tim.naturalHeight - side) / 2, side, side, 0, 0, 1024, 1024);
        if (!tex) tex = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, tc);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        texFor = srcNow;
    }

    function mkTex(src, flip) {
        var t = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, t);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, flip);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, src);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        return t;
    }

    function loadAux() {
        if (auxFor === srcNow) return;
        auxFor = srcNow; aux = null;
        if (!/hertz-andriy\.\w+(\?|$)/.test(srcNow)) return;
        var base = img.src, got = 0, ims = [new Image(), new Image()], want = srcNow;
        ['hertz-andriy-bg.webp', 'hertz-andriy-mk.png'].forEach(function (n, i) {
            ims[i].onload = function () { if (++got === 2 && auxFor === want) aux = ims; };
            ims[i].src = new URL(n, base).href;
        });
    }

    function band(sp, a, b) { var s = 0; for (var i = a; i <= b; i++) s += fin(sp[i]); return s / (b - a + 1); }

    function env(e, v, dt, up, dn) {
        e.f += (v - e.f) * (v < e.f ? Math.min(1, dt * 6) : Math.min(1, dt * 0.25));
        e.p = Math.max(v, e.p - dt * 0.06, e.f + 0.08);
        var n = Math.max(0, Math.min(1, (v - e.f) / (e.p - e.f)));
        n = n * n * (3 - 2 * n);
        e.s += (n - e.s) * Math.min(1, dt * (n > e.s ? up : dn));
        return e.s;
    }

    var fx = null, fxc = null, rings = [], prevB = 0, cool = 0, fxOn = false, flip = 0;

    function hs(a, b) { var x = Math.sin(a * 127.1 + b * 311.7) * 43758.5453; return x - Math.floor(x); }

    var lastKn = 0;
    function fxFrame(dt, B, hz, st) {
        if (!fx) {
            fx = document.createElement('canvas');
            fx.id = 'apRingFx';
            fx.style.cssText = 'position:fixed;left:0;top:0;pointer-events:none;z-index:6;mix-blend-mode:screen';
            document.body.appendChild(fx);
            fxc = fx.getContext('2d');
        }
        var r = cv.getBoundingClientRect(), W = window.innerWidth, H = window.innerHeight;
        var vis = r.width > 20 && r.bottom > -r.height && r.top < H + r.height;
        cool -= dt;
        var kn = st ? st.bn || 0 : 0, hit = kn !== lastKn;
        lastKn = kn;
        if (hz && vis && hit && cool <= 0) {
            cool = 0.15;
            B = Math.max(B, 0.45);
            flip ^= 1;
            var both = B > 0.8;
            if (both || flip) rings.push({ r: 0.316, v: 0.2 + 0.3 * B, a: 0, l: 1.5 + Math.random() * 0.6, c: '120,232,255', s: Math.random() * 99 });
            if (both || !flip) rings.push({ r: 0.3687, v: 0.24 + 0.34 * B, a: 0, l: 1.7 + Math.random() * 0.6, c: '214,120,255', s: Math.random() * 99 });
            if (rings.length > 14) rings.splice(0, rings.length - 14);
        }
        prevB = B;
        if (!rings.length) { if (fxOn) { fxc.clearRect(0, 0, fx.width, fx.height); fxOn = false; } return; }
        fxOn = true;
        var d = Math.min(window.devicePixelRatio || 1, 2), fw = Math.round(W * d), fh = Math.round(H * d);
        if (fx.width !== fw || fx.height !== fh) { fx.width = fw; fx.height = fh; }
        if (fx.style.height !== H + 'px' || fx.style.width !== W + 'px') { fx.style.width = W + 'px'; fx.style.height = H + 'px'; }
        fxc.setTransform(d, 0, 0, d, 0, 0);
        fxc.clearRect(0, 0, W, H);
        var cx = r.left + r.width * 0.4994, cy = r.top + r.height * 0.449, k = r.width / 400, M = 64, cg = !!fxc.createConicGradient;
        fxc.lineCap = 'round';
        for (var i = rings.length - 1; i >= 0; i--) {
            var g = rings[i];
            g.a += dt;
            var p = g.a / g.l;
            if (p >= 1) { rings.splice(i, 1); continue; }
            var rr = (g.r + g.v * g.a * (1 - 0.3 * p)) * r.width, al = Math.pow(1 - p, 1.2), cut = p < 0.3 ? -1 : (p - 0.3) / 0.7 * 1.3 - 0.15;
            var gc = null, gw = null, dust = new Path2D(), sm = function (u) { var x = u * 12, a = Math.floor(x), f = x - a; f = f * f * (3 - 2 * f); return hs(g.s, a % 12) * (1 - f) + hs(g.s, (a + 1) % 12) * f * 0.999 + hs(g.s + 7, Math.floor(u * 40)) * 0.001; };
            if (cg) { gc = fxc.createConicGradient(0, cx, cy); gw = fxc.createConicGradient(0, cx, cy); }
            for (var j = 0; j <= M; j++) {
                var u = j / M, n = sm(u % 1), v = cut < -0.5 ? 1 : Math.max(0, Math.min(1, (n - cut) / 0.18));
                if (cg) { gc.addColorStop(u, 'rgba(' + g.c + ',' + v + ')'); gw.addColorStop(u, 'rgba(255,255,255,' + v + ')'); }
                if (v < 1 && v > 0.02 && j < M && hs(g.s + j, p * 9 | 0) > 0.55) {
                    var an = u * 6.2832, dd = rr + (1 - v) * (14 + 30 * hs(j, g.s)) * k, z = (0.8 + 1.4 * v) * k;
                    dust.moveTo(cx + Math.cos(an) * dd + z, cy + Math.sin(an) * dd);
                    dust.arc(cx + Math.cos(an) * dd, cy + Math.sin(an) * dd, z, 0, 6.2832);
                }
            }
            var col = gc || 'rgba(' + g.c + ',1)';
            fxc.beginPath(); fxc.arc(cx, cy, rr, 0, 6.2832);
            fxc.strokeStyle = col;
            fxc.globalAlpha = 0.12 * al; fxc.lineWidth = (16 * (1 - p) + 6) * k; fxc.stroke();
            fxc.globalAlpha = 0.35 * al; fxc.lineWidth = (6 * (1 - p) + 2.5) * k; fxc.stroke();
            fxc.globalAlpha = 0.95 * al; fxc.lineWidth = (2.4 * (1 - p) + 1) * k; fxc.stroke();
            fxc.strokeStyle = gw || 'rgba(255,255,255,1)';
            fxc.globalAlpha = 0.7 * al * al; fxc.lineWidth = 0.9 * k; fxc.stroke();
            fxc.fillStyle = 'rgba(' + g.c + ',1)'; fxc.globalAlpha = 0.85 * al; fxc.fill(dust);
            fxc.globalAlpha = 1;
        }
    }

    function fin(x) { return isFinite(x) ? x : 0; }

    function frame(now) {
        requestAnimationFrame(frame);
        if (!ok || !img || document.hidden || (gl && gl.isContextLost())) { last = now; return; }
        loadTex();
        if (!ready) { last = now; return; }
        var dt = Math.min(0.05, last ? (now - last) / 1000 : 0.016);
        last = now;
        if (texFor !== srcNow) upload();
        loadAux();
        var hz = !!aux;
        if (hz && !auxT.length) {
            auxT = [mkTex(aux[0], false), mkTex(aux[1], false)];
            spT = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, spT);
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.LUMINANCE, 64, 1, 0, gl.LUMINANCE, gl.UNSIGNED_BYTE, spB);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        }
        var st = window.MusicBG && MusicBG.getState ? MusicBG.getState() : null;
        var playing = !!(st && st.playing);
        clock += dt * (playing ? 1 : 0.35);
        var w = cv.clientWidth || 300, dpr = Math.min(window.devicePixelRatio || 1, 2), size = Math.round(w * dpr);
        if (cv.width !== size) { cv.width = size; cv.height = size; }
        gl.viewport(0, 0, size, size);
        gl.uniform1f(loc.t, clock);
        gl.uniform1f(loc.bass, st ? fin(st.bass) : 0);
        gl.uniform1f(loc.mid, st ? Math.min(1, fin(st.mid) * 1.5) : 0);
        gl.uniform1f(loc.treb, st ? Math.min(1, fin(st.treb) * 2.6) : 0);
        gl.uniform1f(loc.kick, st ? fin(st.kick) : 0);
        gl.uniform1f(loc.lvl, st ? fin(st.lvl) : 0);
        gl.uniform1i(loc.tex, 0);
        plv += ((playing ? 1 : 0) - plv) * Math.min(1, dt * 3);
        gl.uniform1f(loc.m, hz ? 1 : 0);
        gl.uniform1f(loc.pl, plv);
        if (hz) {
            var sp = st && st.sp;
            gl.uniform1f(loc.vo, sp ? env(nv, band(sp, 22, 46), dt, 30, 7) : 0);
            gl.uniform1f(loc.bs, sp ? env(nb, band(sp, 0, 9), dt, 45, 9) : 0);
            for (var i = 0; i < 64; i++) spB[i] = sp ? Math.max(0, Math.min(255, fin(sp[i]) * 220)) : 0;
            gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, auxT[0]);
            gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, auxT[1]);
            gl.activeTexture(gl.TEXTURE3); gl.bindTexture(gl.TEXTURE_2D, spT);
            gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 64, 1, gl.LUMINANCE, gl.UNSIGNED_BYTE, spB);
            gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, tex);
            gl.uniform1i(loc.bgt, 1); gl.uniform1i(loc.mkt, 2); gl.uniform1i(loc.spt, 3);
        }
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        fxFrame(dt, hz ? nb.s * plv : 0, hz && playing, st);
    }

    function init() {
        img = document.getElementById('apCoverImg');
        if (!img) return;
        cv = document.createElement('canvas');
        cv.id = 'apCoverLive';
        img.parentNode.insertBefore(cv, img);
        cv.addEventListener('webglcontextlost', function (e) {
            e.preventDefault(); ok = false; cv.style.display = 'none';
            img.parentNode.classList.remove('live');
        });
        cv.addEventListener('webglcontextrestored', function () {
            tex = null; texFor = null; ready = false; srcNow = ''; auxT = []; auxFor = ''; aux = null;
            ok = setup();
            if (ok) { cv.style.display = ''; img.parentNode.classList.add('live'); }
        });
        ok = setup();
        if (!ok) { cv.remove(); return; }
        img.parentNode.classList.add('live');
        requestAnimationFrame(frame);
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
