/*
 * DAS DA Suchstandard – gemeinsame Suchsyntax für alle Web-Apps (auth-statusbar).
 *
 *   Wort                 Teilstring, egal wo (Groß/Klein, ä = ae, ö = oe, ü = ue, ß = ss, é = e)
 *   a b | a & b | a + b  UND   (Leerzeichen, &, + oder "UND")
 *   a | b                ODER  (| oder "ODER")
 *   -a | !a              NICHT
 *   "a b"                Wortgruppe
 *   ( … )                Gruppe, auch -( … ) für NICHT
 *   ma*er                * = beliebige Zeichen innerhalb eines Wortes
 *   ^ma                  Wortanfang
 *
 * API (global DaSuche):
 *   DaSuche.kompiliere(q)            -> { leer, fehler, test(text, gefaltet) }
 *   DaSuche.treffer(q, text, gefaltet)
 *   DaSuche.hervorheben(text, q)     -> HTML (maskiert) mit <mark> um die Treffer
 *   DaSuche.fold(s)                  -> normalisierter Text (für vorberechnete Suchtexte)
 *   DaSuche.hilfe()                  -> Hilfedialog (auch F1 im Suchfeld)
 * Zusätzlich global sucheTreffer(q, text) für ältere Aufrufer.
 * Suchfelder (input[type=search]) bekommen automatisch Hinweistext, F1-Hilfe und Fehlerhinweis;
 * mit data-suche="aus" am Feld abschaltbar.
 */
(function (global) {
    'use strict';
    if (global.DaSuche) return;

    var HINWEIS = 'Leerzeichen, & oder + = und, | = oder, -Wort = ausschließen, "Wortgruppe", ( ) gruppieren, ma*er, ^Wortanfang (F1 = Hilfe)';

    function foldZeichen(s) {
        return String(s).toLowerCase()
            .replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss')
            .normalize('NFD').replace(/[̀-ͯ]/g, '');
    }
    function fold(s) { return foldZeichen(s == null ? '' : s); }
    function foldLeer(s) { return fold(s).replace(/\s+/g, ' '); }
    function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
    /* Achtung: Die Datei wird per PHP (preg_replace) in die Seite eingefügt; deshalb keine doppelten Backslashes
       und kein $ vor { oder Ziffern im Quelltext. */
    var BS = String.fromCharCode(92), SONDER = '.*+?^' + String.fromCharCode(36) + '{}()|[]' + BS;
    function reEsc(s) {
        var o = '';
        for (var i = 0; i < s.length; i++) o += (SONDER.indexOf(s.charAt(i)) >= 0 ? BS : '') + s.charAt(i);
        return o;
    }

    /* ------------------------------------------------------------ Zerlegen */
    function zerlegen(q) {
        var t = [], i = 0, n = q.length, c;
        while (i < n) {
            c = q.charAt(i);
            if (/\s/.test(c)) { i++; continue; }
            if (c === '(' || c === ')') { t.push({ k: c }); i++; continue; }
            if (c === '|') { t.push({ k: 'or' }); i++; continue; }
            if (c === '&') { t.push({ k: 'and' }); i++; continue; }
            if (c === '-' || c === '!' || c === '+') {
                var nx = q.charAt(i + 1);
                if (nx && !/[\s)|&]/.test(nx)) { t.push({ k: c === '+' ? 'plus' : 'not' }); i++; continue; }
                if (c === '+') t.push({ k: 'and' });
                i++; continue;
            }
            if (c === '"') {
                var j = q.indexOf('"', i + 1), offen = j < 0;
                if (offen) j = n;
                t.push({ k: 'term', s: q.slice(i + 1, j), phrase: true, offen: offen });
                i = j + 1; continue;
            }
            var m = /^[^\s()|&"]+/.exec(q.slice(i)), w = m[0];
            i += w.length;
            if (w === 'ODER' || w === 'OR') { t.push({ k: 'or' }); continue; }
            if (w === 'UND' || w === 'AND') { t.push({ k: 'and' }); continue; }
            t.push({ k: 'term', s: w, phrase: false });
        }
        return t;
    }

    /* ------------------------------------------------------------ Auswerten (Baum) */
    function termKnoten(tok) {
        var s = tok.s, anfang = false;
        if (!tok.phrase && s.charAt(0) === '^') { anfang = true; s = s.slice(1); }
        s = foldLeer(s).trim();
        if (!tok.phrase) s = s.replace(/^\*+|\*+$/g, '');
        if (!s) return null;
        if (!tok.phrase && (anfang || s.indexOf('*') >= 0)) {
            var q = s.split('*').map(reEsc).join(BS + 'S*');
            if (anfang) q = '(?<![' + BS + 'p{L}' + BS + 'p{N}])' + q;
            return { t: 'r', re: new RegExp(q, 'u'), quelle: q, s: s };
        }
        return { t: 's', s: s };
    }

    function kompilieren(q) {
        var tok = zerlegen(String(q == null ? '' : q)), pos = 0, fehler = '';
        function peek() { return tok[pos]; }
        function paar(art, kids) { kids = kids.filter(Boolean); return !kids.length ? null : kids.length === 1 ? kids[0] : { t: art, k: kids }; }
        function oder() {
            var kids = [und()];
            while (peek() && peek().k === 'or') { pos++; kids.push(und()); }
            return paar('or', kids);
        }
        function und() {
            var kids = [];
            for (;;) {
                var p = peek();
                if (!p || p.k === 'or' || p.k === ')') break;
                if (p.k === 'and') { pos++; continue; }
                kids.push(einheit());
            }
            return paar('and', kids);
        }
        function einheit() {
            var p = tok[pos++];
            if (p.k === 'not') { var x = peek() && peek().k !== 'or' && peek().k !== ')' && peek().k !== 'and' ? einheit() : null; return x ? { t: 'not', k: x } : null; }
            if (p.k === 'plus') { var y = peek() && peek().k !== 'or' && peek().k !== ')' && peek().k !== 'and' ? einheit() : null; return y; }
            if (p.k === '(') {
                var g = oder();
                if (peek() && peek().k === ')') pos++;
                else fehler = fehler || 'Klammer nicht geschlossen';
                return g;
            }
            if (p.k === 'term') {
                if (p.offen) fehler = fehler || 'Anführungszeichen nicht geschlossen';
                return termKnoten(p);
            }
            return null;
        }
        var wurzel = null;
        while (pos < tok.length) {
            var teil = oder();
            wurzel = wurzel ? paar('and', [wurzel, teil]) : teil;
            if (pos < tok.length && tok[pos].k === ')') { fehler = fehler || 'Überzählige Klammer'; pos++; }
        }
        return { wurzel: wurzel, fehler: fehler };
    }

    function pruefen(n, h) {
        switch (n.t) {
            case 's': return h.indexOf(n.s) >= 0;
            case 'r': return n.re.test(h);
            case 'not': return !pruefen(n.k, h);
            case 'and': for (var i = 0; i < n.k.length; i++) if (!pruefen(n.k[i], h)) return false; return true;
            case 'or': for (var j = 0; j < n.k.length; j++) if (pruefen(n.k[j], h)) return true; return false;
        }
        return true;
    }

    /* positive Suchbegriffe (nicht unter NICHT) für die Hervorhebung */
    function positive(n, neg, aus) {
        if (!n) return aus;
        if (n.t === 'not') return positive(n.k, !neg, aus);
        if (n.t === 'and' || n.t === 'or') { n.k.forEach(function (k) { positive(k, neg, aus); }); return aus; }
        if (!neg) aus.push(n);
        return aus;
    }

    var cache = {}, cacheAnzahl = 0;
    function kompiliere(q) {
        q = String(q == null ? '' : q);
        if (cache[q]) return cache[q];
        var k = kompilieren(q), w = k.wurzel;
        var r = {
            leer: !w,
            fehler: k.fehler,
            wurzel: w,
            test: function (text, gefaltet) {
                if (!w) return true;
                return pruefen(w, gefaltet ? String(text == null ? '' : text) : foldLeer(text));
            }
        };
        if (cacheAnzahl > 200) { cache = {}; cacheAnzahl = 0; }
        cache[q] = r; cacheAnzahl++;
        return r;
    }

    function treffer(q, text, gefaltet) { return kompiliere(q).test(text, gefaltet); }

    /* ------------------------------------------------------------ Hervorheben */
    function hervorheben(text, q) {
        text = String(text == null ? '' : text);
        var k = kompiliere(q);
        if (k.leer) return esc(text);
        var terme = positive(k.wurzel, false, []);
        if (!terme.length) return esc(text);
        var f = '', map = [], i, z, ch;
        for (i = 0; i < text.length; i++) {
            ch = foldZeichen(text.charAt(i));
            for (z = 0; z < ch.length; z++) { f += ch.charAt(z); map.push(i); }
        }
        var teile = [];
        terme.forEach(function (n) {
            var re = n.t === 's' ? new RegExp(reEsc(n.s), 'gu') : new RegExp(n.quelle, 'gu'), m;
            while ((m = re.exec(f))) {
                if (!m[0]) { re.lastIndex++; continue; }
                teile.push([map[m.index], map[m.index + m[0].length - 1] + 1]);
            }
        });
        if (!teile.length) return esc(text);
        teile.sort(function (a, b) { return a[0] - b[0] || b[1] - a[1]; });
        var out = '', letzte = 0;
        teile.forEach(function (t) {
            if (t[1] <= letzte) return;
            var von = Math.max(t[0], letzte);
            out += esc(text.slice(letzte, von)) + '<mark>' + esc(text.slice(von, t[1])) + '</mark>';
            letzte = t[1];
        });
        return out + esc(text.slice(letzte));
    }

    /* ------------------------------------------------------------ Hilfe */
    var HILFE = [
        ['anna boss', 'Beide Wörter müssen vorkommen. Auch: anna & boss, anna + boss, anna UND boss'],
        ['anna | otto', 'Eines von beiden. Auch: anna ODER otto'],
        ['anna -boss', 'Anna, aber nicht Boss. Auch: anna !boss'],
        ['"momo kasse"', 'Die Wortgruppe genau so'],
        ['(anna | otto) -boss', 'Klammern gruppieren: Anna oder Otto, jeweils ohne Boss'],
        ['-(anna otto)', 'Ausschließen, wenn beides vorkommt'],
        ['ma*er', 'Platzhalter innerhalb eines Wortes: findet Mayer, Maier, Mauer'],
        ['^ma', 'Wortanfang: findet Maier, aber nicht Amalie']
    ];
    function hilfe() {
        if (!global.document || document.getElementById('daSuchHilfe')) return;
        var o = document.createElement('div');
        o.id = 'daSuchHilfe';
        o.className = 'da-such-hilfe';
        o.setAttribute('role', 'dialog');
        o.setAttribute('aria-modal', 'true');
        o.setAttribute('aria-label', 'Suchhilfe');
        o.innerHTML = '<div class="da-such-karte"><button type="button" class="da-such-zu" aria-label="Schließen">×</button><h2>Suche</h2>' +
            '<table>' + HILFE.map(function (z) { return '<tr><td><code>' + esc(z[0]) + '</code></td><td>' + esc(z[1]) + '</td></tr>'; }).join('') + '</table>' +
            '<p>Groß/Klein, Umlaute und Akzente spielen keine Rolle (ä = ae, ö = oe, ü = ue, ß = ss). Gesucht wird in allen angezeigten Feldern.</p></div>';
        var zu = function () {
            document.removeEventListener('keydown', taste, true);
            o.remove();
            if (vorher && vorher.focus) vorher.focus();
        };
        var vorher = document.activeElement;
        function taste(e) { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); zu(); } }
        o.addEventListener('click', function (e) { if (e.target === o || e.target.closest('.da-such-zu')) zu(); });
        document.addEventListener('keydown', taste, true);
        document.body.appendChild(o);
        o.querySelector('.da-such-zu').focus();
    }

    /* ------------------------------------------------------------ Suchfelder */
    function stil() {
        if (!global.document || document.getElementById('daSuchStil')) return;
        var s = document.createElement('style');
        s.id = 'daSuchStil';
        s.textContent =
            '.da-such-hilfe{position:fixed;inset:0;z-index:100000;display:flex;align-items:center;justify-content:center;padding:16px;background:rgba(0,0,0,.45)}' +
            '.da-such-karte{position:relative;max-width:560px;width:100%;max-height:90vh;overflow:auto;padding:18px 20px;border-radius:10px;background:var(--ds-surface,#fff);color:var(--ds-text,#1d2733);border:1px solid var(--ds-border,#dde3ea);box-shadow:0 10px 30px rgba(0,0,0,.25)}' +
            '.da-such-karte h2{margin:0 0 10px;font-size:1.15em}' +
            '.da-such-karte table{border-collapse:collapse;width:100%;font-size:.92em}' +
            '.da-such-karte td{padding:5px 8px 5px 0;vertical-align:top;border-top:1px solid var(--ds-border,#dde3ea)}' +
            '.da-such-karte td:first-child{white-space:nowrap}' +
            '.da-such-karte code{font-family:ui-monospace,Menlo,Consolas,monospace;background:var(--ds-surface-2,rgba(127,127,127,.15));padding:1px 5px;border-radius:4px}' +
            '.da-such-karte p{margin:10px 0 0;font-size:.88em;color:var(--ds-text-muted,#526173)}' +
            '.da-such-zu{position:absolute;top:6px;right:8px;border:0;background:none;color:inherit;font-size:1.6em;line-height:1;cursor:pointer;padding:2px 8px}' +
            'input.such-fehler{outline:2px solid var(--ds-danger,#c0392b);outline-offset:-1px}';
        document.head.appendChild(s);
    }
    function binden(inp) {
        if (inp.__daSuche || inp.getAttribute('data-suche') === 'aus') return;
        inp.__daSuche = true;
        if (!inp.title) inp.title = HINWEIS;
        var basis = inp.title;
        inp.addEventListener('keydown', function (e) { if (e.key === 'F1') { e.preventDefault(); hilfe(); } });
        inp.addEventListener('input', function () {
            var k = kompiliere(inp.value);
            inp.classList.toggle('such-fehler', !!k.fehler);
            inp.title = k.fehler ? k.fehler + ' – wird trotzdem ausgewertet' : basis;
        });
    }
    function start() {
        stil();
        Array.prototype.forEach.call(document.querySelectorAll('input[type=search]'), binden);
        if (global.MutationObserver) {
            new MutationObserver(function (ms) {
                ms.forEach(function (m) {
                    Array.prototype.forEach.call(m.addedNodes, function (n) {
                        if (n.nodeType !== 1) return;
                        if (n.matches && n.matches('input[type=search]')) binden(n);
                        if (n.querySelectorAll) Array.prototype.forEach.call(n.querySelectorAll('input[type=search]'), binden);
                    });
                });
            }).observe(document.documentElement, { childList: true, subtree: true });
        }
    }
    if (global.document) {
        if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
    }

    global.DaSuche = { kompiliere: kompiliere, treffer: treffer, hervorheben: hervorheben, fold: fold, hilfe: hilfe, HINWEIS: HINWEIS };
    global.sucheTreffer = function (q, text) { return treffer(q, text, false); };
})(typeof window !== 'undefined' ? window : this);
