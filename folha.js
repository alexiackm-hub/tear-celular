'use strict';

// A Folha: o editor formatado da Escrivaninha.
//
// O texto continua a ser o Markdown do Obsidian. A folha mostra-o formatado
// (negrito, itálico, sublinhado, estilos de parágrafo) e guarda as marcas no
// próprio DOM, escondidas, para que cada posição da folha corresponda a uma
// posição exata do texto. Por isso o elemento #texto-cena continua a ter
// value, selectionStart, selectionEnd e setSelectionRange, como a antiga
// caixa de texto, e os outros módulos (sinônimos, ecos, notas, rodadas,
// ateliê, ouvir) funcionam sem mudar.

(function () {
  const el = document.getElementById('texto-cena');

  /* ---------- análise de um parágrafo ---------- */

  const B = 1, I = 2, S = 4, U = 8, VS = 16, HL = 32, NOTA = 64, TAG = 128;
  const CLASSES = [[B, 'b'], [I, 'i'], [S, 's'], [U, 'u'], [VS, 'vs'], [HL, 'hl'], [NOTA, 'nota'], [TAG, 'tag']];
  const ESTILOS = ['epigrafe', 'carta', 'pensamento', 'memoria', 'fio', 'rito', 'inscricao'];
  const ALINHAMENTOS = ['esquerda', 'centro', 'direita', 'justo'];
  const RECUOS = ['r1', 'r2', 'r3'];
  const QUEBRA = /^\s*((\*\s*){1,3}|-{3,}|[✱⁂❦](\s*[✱⁂❦])*)\s*$/;

  // Marcas que a folha sabe escrever.
  const MARCAS = {
    b: { abre: '**', fecha: '**', bit: B, chave: '**' },
    i: { abre: '*', fecha: '*', bit: I, chave: '*' },
    s: { abre: '~~', fecha: '~~', bit: S, chave: '~~' },
    hl: { abre: '==', fecha: '==', bit: HL, chave: '==' },
    u: { abre: '<u>', fecha: '</u>', bit: U, chave: 'u' },
    vs: { abre: '<span class="vs">', fecha: '</span>', bit: VS, chave: 'span class="vs"' },
  };

  const TAGS = { u: U, ins: U, s: S, del: S, strike: S, b: B, strong: B, i: I, em: I, mark: HL };

  // Lê o miolo de um parágrafo: para cada letra, se é marca (escondida) e que formato tem.
  function inline(s) {
    const n = s.length;
    const mk = new Uint8Array(n);
    const fl = new Uint16Array(n);
    const cor = new Array(n);
    const ext = new Array(n); // classes de cor, marca-texto e sublinhado (cor-sangue, mt-ouro, onda…)
    const livre = new Uint8Array(n); // 1 = ainda pode ter marcas Markdown
    livre.fill(1);
    const pares = [];
    const aplicar = (de, ate, bit, c, x) => {
      for (let k = de; k < ate; k++) {
        fl[k] |= bit;
        if (c) cor[k] = c;
        if (x) ext[k] = ext[k] ? ext[k] + ' ' + x : x;
      }
    };

    // notas do Obsidian %%…%%
    for (const m of s.matchAll(/%%([\s\S]*?)%%/g)) {
      const a = m.index, f = a + m[0].length - 2;
      mk[a] = mk[a + 1] = mk[f] = mk[f + 1] = 1;
      for (let k = a; k < f + 2; k++) livre[k] = 0;
      aplicar(a + 2, f, NOTA);
      pares.push({ chave: '%%', a0: a, a1: a + 2, f0: f, f1: f + 2 });
    }
    // etiquetas HTML
    const pilha = [];
    for (const m of s.matchAll(/<(\/?)([a-zA-Z][\w-]*)((?:\s[^<>]*)?)\/?>/g)) {
      const a = m.index, f = a + m[0].length;
      if (!livre[a]) continue;
      for (let k = a; k < f; k++) livre[k] = 0;
      const nome = m[2].toLowerCase();
      if (nome === 'br') { for (let k = a; k < f; k++) mk[k] = 1; continue; }
      if (!m[1]) {
        if (nome === 'span' || TAGS[nome]) pilha.push({ nome, a0: a, a1: f, attr: m[3].trim() });
        else aplicar(a, f, TAG);
      } else {
        let j = pilha.length - 1;
        while (j >= 0 && pilha[j].nome !== nome) j--;
        if (j < 0) { aplicar(a, f, TAG); continue; }
        const ab = pilha.splice(j, 1)[0];
        for (let k = ab.a0; k < ab.a1; k++) mk[k] = 1;
        for (let k = a; k < f; k++) mk[k] = 1;
        let bit = TAGS[nome] || 0;
        let c = null;
        const mcl = /class="([^"]*)"/.exec(ab.attr);
        let x = mcl ? mcl[1].split(/\s+/).filter((q) => q && q !== 'vs' && /^[\w-]+$/.test(q)).join(' ') : '';
        if (nome === 'span') {
          if (/class="[^"]*\bvs\b/.test(ab.attr)) bit = VS;
          const mc = /color:\s*([^;"]+)/.exec(ab.attr);
          if (mc) c = mc[1].trim();
        }
        aplicar(ab.a1, a, bit, c, x);
        pares.push({ chave: nome + (ab.attr ? ' ' + ab.attr : ''), a0: ab.a0, a1: ab.a1, f0: a, f1: f });
      }
    }
    for (const ab of pilha) aplicar(ab.a0, ab.a1, TAG);

    // delimitadores Markdown: ** * ~~ ==
    const fichas = { '**': [], '*': [], '~~': [], '==': [] };
    const branco = (c) => c === undefined || /\s/.test(c);
    let k = 0;
    while (k < n) {
      const c = s[k];
      if (!livre[k] || (c !== '*' && c !== '~' && c !== '=')) { k++; continue; }
      let j = k;
      while (j < n && s[j] === c && livre[j]) j++;
      const abre = !branco(s[j]);
      const fecha = k > 0 && !branco(s[k - 1]);
      if (c === '*') {
        let p = k;
        let resto = j - k;
        while (resto >= 2) { fichas['**'].push({ o: p, abre, fecha }); p += 2; resto -= 2; }
        if (resto) fichas['*'].push({ o: p, abre, fecha });
      } else if (j - k === 2) {
        fichas[c + c].push({ o: k, abre, fecha });
      }
      k = j;
    }
    const bits = { '**': B, '*': I, '~~': S, '==': HL };
    for (const [d, lista] of Object.entries(fichas)) {
      let aberto = null;
      for (const f of lista) {
        if (aberto && f.fecha) {
          for (let q = 0; q < d.length; q++) { mk[aberto.o + q] = 1; mk[f.o + q] = 1; }
          aplicar(aberto.o + d.length, f.o, bits[d]);
          pares.push({ chave: d, a0: aberto.o, a1: aberto.o + d.length, f0: f.o, f1: f.o + d.length });
          aberto = null;
        } else if (!aberto && f.abre) aberto = f;
      }
    }
    return { mk, fl, cor, ext, pares };
  }

  // Um parágrafo: o que abre (### , > , <p class>), o miolo e o que fecha.
  function bloco(s) {
    let ini = 0, fim = s.length, tipo = 'texto', nivel = 0, classes = [];
    let m;
    if ((m = /^(#{1,6}) /.exec(s))) { tipo = 'titulo'; nivel = m[1].length; ini = m[0].length; }
    else if ((m = /^> ?/.exec(s))) { tipo = 'citacao'; ini = m[0].length; }
    else if ((m = /^<p class="([\w\- ]*)">/.exec(s)) && s.endsWith('</p>') && s.length >= m[0].length + 4) {
      classes = m[1].split(/\s+/).filter(Boolean);
      ini = m[0].length;
      fim = s.length - 4;
    }
    // Espaços digitados no começo do parágrafo ficam guardados mas escondidos:
    // o recuo da primeira linha é automático.
    const ws = /^[ \t 　]+/.exec(s.slice(ini, fim));
    if (ws && ws[0].length < fim - ini) ini += ws[0].length;
    const miolo = s.slice(ini, fim);
    if (tipo === 'texto' && !classes.length && QUEBRA.test(miolo) && miolo.trim()) tipo = 'quebra';
    return { s, ini, fim, tipo, nivel, classes, miolo };
  }

  function estiloDe(b) {
    if (b.tipo === 'titulo') return 'titulo';
    if (b.tipo === 'citacao') return 'citacao';
    const e = b.classes.find((c) => ESTILOS.includes(c));
    if (e) return e;
    if (b.classes.includes('centro')) return 'centro';
    return 'texto';
  }

  function montar(estilo, classes, miolo) {
    if (estilo === 'titulo') return '### ' + miolo;
    if (estilo === 'citacao') return '> ' + miolo;
    const cl = classes.filter(Boolean);
    return cl.length ? `<p class="${cl.join(' ')}">${miolo}</p>` : miolo;
  }

  /* ---------- o texto em parágrafos ---------- */

  let valor = '';
  let blocos = []; // { t, o, sep } sep = quebras de linha ANTES do parágrafo

  function partir(v) {
    const out = [];
    const re = /\n+/g;
    let ult = 0, sep = '', m;
    while ((m = re.exec(v))) {
      out.push({ t: v.slice(ult, m.index), o: ult, sep });
      // Quebras a mais são parágrafos vazios: têm lugar na folha, para o cursor
      // poder ficar neles (é o que acontece ao abrir um parágrafo entre dois outros).
      let p = m.index, resto = m[0].length;
      while (resto >= 3) {
        const n = resto === 3 ? 1 : 2;
        p += n; resto -= n;
        out.push({ t: '', o: p, sep: v.slice(p - n, p) });
      }
      sep = v.slice(p, p + resto);
      ult = p + resto;
    }
    out.push({ t: v.slice(ult), o: ult, sep });
    return out;
  }

  const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

  function desenharBloco(blk) {
    const b = bloco(blk.t);
    blk.info = b;
    const d = document.createElement('div');
    const cls = ['p', b.tipo];
    if (b.tipo === 'titulo') cls.push('h' + b.nivel);
    cls.push(...b.classes);
    if (blk.sep === '\n') cls.push('junto');
    else if (blk.sep.length > 2) cls.push('longe');
    d.className = cls.join(' ');
    let h = '';
    if (b.ini) h += `<span class="m" data-o="0">${esc(blk.t.slice(0, b.ini))}</span>`;
    if (b.tipo === 'quebra') h += `<span data-o="${b.ini}">${esc(b.miolo)}</span>`;
    else if (b.miolo) {
      const r = inline(b.miolo);
      blk.pares = r.pares;
      blk.mk = r.mk;
      blk.fl = r.fl;
      blk.ext = r.ext;
      let k = 0;
      while (k < b.miolo.length) {
        const chave = (x) => (r.mk[x] ? 'm' : r.fl[x] + '|' + (r.cor[x] || '') + '|' + (r.ext[x] || ''));
        const c0 = chave(k);
        let j = k + 1;
        while (j < b.miolo.length && chave(j) === c0) j++;
        const pedaco = esc(b.miolo.slice(k, j));
        if (r.mk[k]) h += `<span class="m" data-o="${b.ini + k}">${pedaco}</span>`;
        else {
          const f = r.fl[k];
          const cl = [...CLASSES.filter(([bit]) => f & bit).map(([, c]) => c), ...(r.ext[k] ? [r.ext[k]] : [])].join(' ');
          const st = r.cor[k] ? ` data-cor="${esc(r.cor[k]).replace(/"/g, '')}"` : '';
          h += `<span data-o="${b.ini + k}"${cl ? ` class="${cl}"` : ''}${st}>${pedaco}</span>`;
        }
        k = j;
      }
    }
    if (b.fim < blk.t.length) h += `<span class="m" data-o="${b.fim}">${esc(blk.t.slice(b.fim))}</span>`;
    if (!b.miolo) h += '<br>';
    d.innerHTML = h;
    for (const c of d.querySelectorAll('[data-cor]')) c.style.color = c.dataset.cor;
    // cada pedaço lembra de que parágrafo veio e o que dizia: se o teclado do
    // celular mexer direto na folha, as marcas escondidas voltam inteiras
    for (const c of d.children) if (c.dataset && c.dataset.o !== undefined) { c.blkRef = blk; c.orig = c.textContent; }
    if (!b.miolo) { blk.pares = []; blk.mk = new Uint8Array(0); blk.fl = new Uint16Array(0); blk.ext = []; }
    if (b.tipo === 'quebra') { blk.pares = []; blk.mk = new Uint8Array(b.miolo.length); blk.fl = new Uint16Array(b.miolo.length); blk.ext = []; }
    d.blk = blk;
    return d;
  }

  function desenharTudo() {
    blocos = partir(valor);
    const frag = document.createDocumentFragment();
    for (const b of blocos) frag.appendChild(desenharBloco(b));
    el.replaceChildren(frag);
    el.classList.toggle('vazio', valor === '');
  }

  // Redesenha só os parágrafos que mudaram.
  function redesenhar(novo) {
    const velhos = blocos;
    const novos = partir(novo);
    let i = 0;
    while (i < velhos.length && i < novos.length && velhos[i].t === novos[i].t && velhos[i].sep === novos[i].sep) i++;
    let fv = velhos.length - 1, fn = novos.length - 1;
    while (fv >= i && fn >= i && velhos[fv].t === novos[fn].t && velhos[fv].sep === novos[fn].sep) { fv--; fn--; }
    const filhos = [...el.children];
    // reaproveita os parágrafos iguais (só muda a posição)
    for (let k = 0; k < i; k++) { novos[k] = Object.assign(velhos[k], { o: novos[k].o }); filhos[k].blk = novos[k]; }
    for (let k = fn + 1, kv = fv + 1; k < novos.length; k++, kv++) { novos[k] = Object.assign(velhos[kv], { o: novos[k].o }); filhos[kv].blk = novos[k]; }
    const antes = filhos[fv + 1] || null;
    for (let k = i; k <= fv; k++) filhos[k].remove();
    const frag = document.createDocumentFragment();
    for (let k = i; k <= fn; k++) frag.appendChild(desenharBloco(novos[k]));
    el.insertBefore(frag, antes);
    blocos = novos;
    valor = novo;
    el.classList.toggle('vazio', valor === '');
  }

  /* ---------- posições: folha ↔ texto ---------- */

  function blocoDe(no) {
    let b = no;
    while (b && b.parentNode !== el) b = b.parentNode;
    return b && b.blk ? b : null;
  }

  function posDeDom(no, off) {
    if (no === el) {
      const filho = el.children[off];
      if (!filho) return valor.length;
      return filho.blk.o + filho.blk.info.ini;
    }
    const d = blocoDe(no);
    if (!d) return null;
    const blk = d.blk;
    if (no === d) {
      const filho = d.childNodes[off];
      if (!filho || !filho.dataset || filho.dataset.o === undefined) return blk.o + blk.info.fim;
      return blk.o + Math.max(blk.info.ini, Math.min(blk.info.fim, +filho.dataset.o));
    }
    const span = no.nodeType === 3 ? no.parentNode : no;
    if (!span.dataset || span.dataset.o === undefined) return blk.o + blk.info.ini;
    const o = +span.dataset.o;
    if (no.nodeType === 3) return blk.o + o + Math.min(off, no.length);
    return blk.o + o + (off > 0 ? span.textContent.length : 0);
  }

  function indiceBloco(p) {
    let lo = 0, hi = blocos.length - 1;
    while (lo < hi) {
      const m = (lo + hi + 1) >> 1;
      if (blocos[m].o <= p) lo = m; else hi = m - 1;
    }
    return lo;
  }

  function domDePos(p) {
    p = Math.max(0, Math.min(valor.length, p));
    const k = indiceBloco(p);
    const blk = blocos[k];
    const d = el.children[k];
    let x = Math.min(p - blk.o, blk.t.length);
    const visiveis = [...d.children].filter((s) => s.dataset && s.dataset.o !== undefined && !s.classList.contains('m'));
    for (const s of visiveis) {
      const o = +s.dataset.o;
      const len = s.textContent.length;
      if (o <= x && x <= o + len) return [s.firstChild, x - o];
    }
    const depois = visiveis.find((s) => +s.dataset.o >= x);
    if (depois) return [depois.firstChild, 0];
    const ultimo = visiveis[visiveis.length - 1];
    if (ultimo) return [ultimo.firstChild, ultimo.textContent.length];
    return [d, d.childNodes.length - 1 >= 0 ? [...d.childNodes].findIndex((c) => c.nodeName === 'BR') : 0];
  }

  /* ---------- seleção ---------- */

  let sel = { a: 0, b: 0 };
  let projecao = null; // a seleção exata pedida por programa e como ela aparece na folha

  function lerDom() {
    const s = window.getSelection();
    if (!s.rangeCount || !el.contains(s.anchorNode)) return null;
    const a = posDeDom(s.anchorNode, s.anchorOffset);
    const f = posDeDom(s.focusNode, s.focusOffset);
    if (a === null || f === null) return null;
    return { a: Math.min(a, f), b: Math.max(a, f) };
  }

  // Duas posições são a mesma na folha quando entre elas só há marcas escondidas.
  function equivale(x, y) {
    if (x === y) return true;
    const lo = Math.min(x, y), hi = Math.max(x, y);
    const k = indiceBloco(lo);
    if (indiceBloco(hi) !== k) return false;
    const blk = blocos[k], inf = blk.info;
    if (!inf) return false;
    for (let p = lo; p < hi; p++) {
      const l = p - blk.o;
      if (l < inf.ini || l >= inf.fim) continue;
      if (!blk.mk[l - inf.ini]) return false;
    }
    return true;
  }

  function atual() {
    const d = lerDom();
    if (!d) return sel;
    if (equivale(d.a, sel.a) && equivale(d.b, sel.b)) return sel;
    projecao = null;
    sel = d;
    return sel;
  }

  function porNaFolha(a, b) {
    const s = window.getSelection();
    const [n1, o1] = domDePos(a);
    const [n2, o2] = a === b ? [n1, o1] : domDePos(b);
    try { s.setBaseAndExtent(n1, o1, n2, o2); } catch { /* fora do documento */ }
  }

  function selecionar(a, b) {
    a = Math.max(0, Math.min(valor.length, a));
    b = Math.max(a, Math.min(valor.length, b));
    sel = { a, b };
    if (document.activeElement === el || el.contains(window.getSelection().anchorNode)) {
      porNaFolha(a, b);
      projecao = lerDom();
    } else projecao = null;
  }

  document.addEventListener('selectionchange', () => {
    if (!el.contains(window.getSelection().anchorNode)) return;
    atual();
    pendente = null;
    agendarBolha();
  });

  /* ---------- desfazer ---------- */

  let historia = [];
  let futuro = [];
  let ultimaJunta = 0;

  function guardarHistoria(tipo) {
    const agora = Date.now();
    const topo = historia[historia.length - 1];
    if (tipo === 'digitar' && topo && topo.tipo === 'digitar' && agora - ultimaJunta < 1200) { ultimaJunta = agora; return; }
    historia.push({ valor, a: sel.a, b: sel.b, tipo });
    if (historia.length > 800) historia.shift();
    futuro = [];
    ultimaJunta = agora;
  }

  function desfazer() {
    const h = historia.pop();
    if (!h) return;
    futuro.push({ valor, a: sel.a, b: sel.b });
    mudar(h.valor, h.a, h.b, null);
  }
  function refazer() {
    const h = futuro.pop();
    if (!h) return;
    historia.push({ valor, a: sel.a, b: sel.b, tipo: 'refazer' });
    mudar(h.valor, h.a, h.b, null);
  }

  // Toda a mudança passa por aqui: história, desenho, cursor e o aviso 'input'.
  function mudar(novo, a, b = a, tipo = 'outro') {
    if (tipo) guardarHistoria(tipo);
    if (novo !== valor) redesenhar(novo);
    selecionar(a, b);
    revelarCursor();
    el.dispatchEvent(new Event('input', { bubbles: true }));
  }

  /* ---------- operações sobre o texto ---------- */

  // Tira marcas vazias (**​** , <u></u>) e junta marcas iguais encostadas (**a****b**).
  function limpar(t, cursor) {
    for (let volta = 0; volta < 8; volta++) {
      const b = bloco(t);
      if (b.tipo === 'quebra' || !b.miolo) break;
      const r = inline(b.miolo);
      const temLetra = (de, ate) => { for (let k = de; k < ate; k++) if (!r.mk[k]) return true; return false; };
      let corte = null;
      for (const p of r.pares) if (!temLetra(p.a1, p.f0) && p.chave !== '%%') { corte = [[p.f0, p.f1], [p.a0, p.a1]]; break; }
      if (!corte) {
        const ord = [...r.pares].sort((x, y) => x.a0 - y.a0);
        outer: for (const p of ord) for (const q of ord) if (p !== q && p.chave === q.chave && p.chave !== '%%' && p.f1 === q.a0) { corte = [[q.a0, q.a1], [p.f0, p.f1]]; break outer; }
      }
      if (!corte) break;
      for (const [x, y] of corte.sort((u, v) => v[0] - u[0])) {
        const X = b.ini + x, Y = b.ini + y;
        t = t.slice(0, X) + t.slice(Y);
        if (cursor > X) cursor -= Math.min(cursor, Y) - X;
      }
    }
    return { t, cursor };
  }

  /* ---------- a cor (e os outros formatos) que passa de um parágrafo ao outro ---------- */

  // Notas e sugestões do Claude não passam para o texto novo.
  const passaAdiante = (chave) => chave !== '%%' && !/^(del|ins)\b/.test(chave);

  // As marcas abertas num ponto do miolo, de fora para dentro.
  function abertosEm(blk, x) {
    return (blk.pares || []).filter((p) => p.a1 <= x && p.f0 >= x && p.chave !== '%%').sort((p, q) => p.a0 - q.a0);
  }
  const abreDe = (blk, pares) => pares.map((p) => blk.info.miolo.slice(p.a0, p.a1));
  const fecharTodas = (abre) => [...abre].reverse().map((m) => (m[0] === '<' ? fechaDe(m) : m)).join('');

  // As marcas que um parágrafo vazio dá ao que se escrever nele: as que trouxe ao
  // nascer ou, se não se sabe, as do fim do último parágrafo com texto.
  function herancaDe(blk) {
    if (blk.heranca) return blk.heranca;
    for (let k = blocos.indexOf(blk) - 1; k >= 0; k--) {
      const ant = blocos[k];
      if (ant.heranca) return ant.heranca;
      if (!ant.info || !ant.info.miolo) continue;
      if (ant.info.tipo === 'quebra') return [];
      let x = ant.info.miolo.length;
      while (x > 0 && ant.mk[x - 1]) x--;
      return abreDe(ant, abertosEm(ant, x).filter((p) => passaAdiante(p.chave)));
    }
    return [];
  }
  function deixarHeranca(k, abre) {
    const blk = blocos[k];
    if (blk && blk.info && !blk.info.miolo) blk.heranca = abre;
  }

  // O que se escreve entra com o formato da letra anterior (no começo do
  // parágrafo, com o da seguinte), nunca do lado de fora da cor.
  function pontoDeEscrita(p) {
    const blk = blocos[indiceBloco(p)];
    const inf = blk.info;
    if (!inf || !inf.miolo || inf.tipo === 'quebra') return p;
    const x0 = Math.max(0, Math.min(inf.miolo.length, p - blk.o - inf.ini));
    let x = x0, m;
    while ((m = blk.pares.find((q) => q.f1 === x && passaAdiante(q.chave)))) x = m.f0;
    if (x === 0 || blk.mk.slice(0, x).every(Boolean)) while ((m = blk.pares.find((q) => q.a0 === x && passaAdiante(q.chave)))) x = m.a1;
    return x === x0 ? p : blk.o + inf.ini + x;
  }

  // Troca o intervalo [a, b] pelo texto, como a pessoa espera: apagar leva as
  // letras e deixa as marcas; parágrafos que se juntam ficam com o estilo do primeiro.
  function trocarInteligente(a, b, texto, tipo) {
    if (a !== b && texto.includes('\n')) { trocarInteligente(a, b, '', tipo); a = b = sel.a; }
    if (a === b && texto) a = b = pontoDeEscrita(a);
    const k1 = indiceBloco(a);
    const k2 = indiceBloco(b);
    const b1 = blocos[k1], b2 = blocos[k2];
    const i1 = b1.info || bloco(b1.t), i2 = b2.info || bloco(b2.t);
    const la = Math.max(i1.ini, Math.min(i1.fim, a - b1.o));
    const lb = Math.max(i2.ini, Math.min(i2.fim, b - b2.o));
    let marcas = '';
    for (let k = k1; k <= k2; k++) {
      const blk = blocos[k];
      const inf = blk.info || bloco(blk.t);
      const de = k === k1 ? la : inf.ini;
      const ate = k === k2 ? lb : inf.fim;
      const mk = blk.mk || new Uint8Array(0);
      for (let x = de; x < ate; x++) if (mk[x - inf.ini]) marcas += blk.t[x];
    }
    const antes = b1.t.slice(0, la);
    const depois = b2.t.slice(lb, i2.fim);
    const fecho = b1.t.slice(i1.fim);
    const vazio = !i1.miolo;
    const pares = vazio ? [] : abertosEm(b1, la - i1.ini);
    const abre = vazio ? herancaDe(b1) : abreDe(b1, pares);
    const heranca = vazio ? abre : abreDe(b1, pares.filter((p) => passaAdiante(p.chave)));
    let fim = '';
    // colar vários parágrafos: cada um fecha e reabre a cor de onde caiu
    if (abre.length && texto && !(vazio && /<\w/.test(texto))) {
      const fe = fecharTodas(abre), ab = abre.join('');
      texto = texto.replace(/\n+/g, (q) => fe + q + ab);
      if (vazio) { texto = ab + texto; fim = fe; }
    }
    let novoBloco = antes + texto + fim + marcas + depois + fecho;
    const cursorLocal = antes.length + texto.length;
    const lim = limpar(novoBloco, cursorLocal);
    novoBloco = lim.t;
    const fimB2 = b2.o + b2.t.length;
    const novo = valor.slice(0, b1.o) + novoBloco + valor.slice(fimB2);
    const c = b1.o + lim.cursor;
    mudar(novo, c, c, tipo);
    deixarHeranca(indiceBloco(c), heranca);
  }

  // Troca exata, letra a letra (para os outros módulos: sinônimos, rodadas, notas).
  function trocarExato(a, b, texto) {
    const novo = valor.slice(0, a) + texto + valor.slice(b);
    const c = a + texto.length;
    mudar(novo, c, c, 'outro');
  }

  // Formatos abertos numa posição do parágrafo, para fechar e reabrir ao partir.
  function partirParagrafo(a, b, quebra) {
    if (a !== b) { trocarInteligente(a, b, '', 'apagar'); a = b = sel.a; }
    const k = indiceBloco(a);
    const blk = blocos[k];
    const inf = blk.info || bloco(blk.t);
    const x = Math.max(inf.ini, Math.min(inf.fim, a - blk.o)) - inf.ini;
    const miolo = inf.miolo;
    let esq = miolo.slice(0, x);
    let dir = miolo.slice(x);
    const abertos = abertosEm(blk, x);
    // no fim (ou no começo) do parágrafo, o cursor pode estar do lado de fora da cor
    const y = pontoDeEscrita(a) - blk.o - inf.ini;
    const heranca = miolo ? abreDe(blk, abertosEm(blk, y).filter((p) => passaAdiante(p.chave))) : herancaDe(blk);
    for (const p of [...abertos].reverse()) esq += miolo.slice(p.f0, p.f1);
    dir = abertos.map((p) => miolo.slice(p.a0, p.a1)).join('') + dir;
    const estilo = estiloDe(inf);
    let estiloNovo = estilo;
    let classesNovas = inf.classes;
    if (quebra === '\n\n' && (estilo === 'titulo' || estilo === 'epigrafe' || estilo === 'inscricao' || inf.tipo === 'quebra')) { estiloNovo = 'texto'; classesNovas = []; }
    const esqBloco = limpar(inf.tipo === 'quebra' ? esq : montar(estilo, inf.classes, esq), 0).t;
    const prefixoDir = montar(estiloNovo, classesNovas, '');
    const dirCompleto = montar(estiloNovo, classesNovas, dir);
    const offDir = bloco(dirCompleto).ini;
    const lim = limpar(dirCompleto, offDir + abertos.reduce((s, p) => s + (p.a1 - p.a0), 0));
    const novoBloco = esqBloco + quebra + lim.t;
    const novo = valor.slice(0, blk.o) + novoBloco + valor.slice(blk.o + blk.t.length);
    void prefixoDir;
    const c = blk.o + esqBloco.length + quebra.length + lim.cursor;
    mudar(novo, c, c, 'partir');
    const kc = indiceBloco(c);
    deixarHeranca(kc, heranca);
    deixarHeranca(kc - 1, heranca);
  }

  // Posição da letra visível anterior/seguinte (salta marcas escondidas).
  function letraAntes(p) {
    const k = indiceBloco(p);
    const blk = blocos[k];
    const inf = blk.info;
    let x = p - blk.o;
    if (x > inf.fim) x = inf.fim;
    let q = x - 1;
    while (q >= inf.ini && blk.mk[q - inf.ini]) q--;
    if (q >= inf.ini) {
      if (q > 0 && /[\uDC00-\uDFFF]/.test(blk.t[q])) q--;
      return { a: blk.o + q, b: blk.o + q + (/[\uD800-\uDBFF]/.test(blk.t[q]) ? 2 : 1), mesmo: true };
    }
    if (k === 0) return null;
    const ant = blocos[k - 1];
    return { a: ant.o + ant.info.fim, b: blk.o + inf.ini, mesmo: false, k };
  }
  function letraDepois(p) {
    const k = indiceBloco(p);
    const blk = blocos[k];
    const inf = blk.info;
    let x = Math.max(inf.ini, p - blk.o);
    while (x < inf.fim && blk.mk[x - inf.ini]) x++;
    if (x < inf.fim) return { a: blk.o + x, b: blk.o + x + (/[\uD800-\uDBFF]/.test(blk.t[x]) ? 2 : 1), mesmo: true };
    if (k === blocos.length - 1) return null;
    const seg = blocos[k + 1];
    return { a: blk.o + inf.fim, b: seg.o + seg.info.ini, mesmo: false };
  }

  function apagar(dir, alvo) {
    const { a, b } = atual();
    if (a !== b) return trocarInteligente(a, b, '', 'apagar');
    if (alvo && alvo[1] > alvo[0] && (alvo[1] - alvo[0] > 1 || !dir)) return trocarInteligente(alvo[0], alvo[1], '', 'apagar');
    if (dir < 0) {
      const k = indiceBloco(a);
      const blk = blocos[k];
      // no começo de um parágrafo com estilo: primeiro tira o estilo
      if (a - blk.o <= blk.info.ini && (blk.info.ini > 0 || blk.info.fim < blk.t.length)) return definirEstilo('texto', [k, k], true);
      const l = letraAntes(a);
      if (l) trocarInteligente(l.a, l.b, '', l.mesmo ? 'apagar' : 'juntar');
    } else {
      const l = letraDepois(a);
      if (l) trocarInteligente(l.a, l.b, '', l.mesmo ? 'apagar' : 'juntar');
    }
  }

  /* ---------- trocas automáticas ao escrever ---------- */

  let trocas = true;
  function escrever(texto) {
    const { a, b } = atual();
    let t = texto;
    let de = a;
    if (trocas && a === b && t.length === 1) {
      const ant = valor.slice(Math.max(0, a - 2), a);
      if (t === '-' && ant.endsWith('-')) { t = '—'; de = a - 1; }
      else if (t === '.' && ant === '..') { t = '…'; de = a - 2; }
      else if (t === '"') t = /(^|[\s(\[{—–\n])$/.test(ant.slice(-1) || '\n') ? '“' : '”';
      else if (t === "'") t = /(^|[\s(\[{—–\n])$/.test(ant.slice(-1) || '\n') ? '‘' : '’';
    }
    if (pendente && a === b) {
      const dono = blocos[indiceBloco(a)];
      const her = dono.info && !dono.info.miolo ? herancaDe(dono) : [];
      const ab = her.join('') + pendente.map((m) => MARCAS[m].abre).join('');
      const fe = [...pendente].reverse().map((m) => MARCAS[m].fecha).join('') + fecharTodas(her);
      pendente = null;
      const novo = valor.slice(0, de) + ab + t + fe + valor.slice(b);
      const c = de + ab.length + t.length;
      return mudar(novo, c, c, 'outro');
    }
    if (de !== a) return trocarExato(de, b, t);
    trocarInteligente(a, b, t, 'digitar');
  }

  /* ---------- formatos de letra ---------- */

  let pendente = null; // formato escolhido com o cursor parado, para o que vier a seguir

  function formatoEm(blk, x) {
    return blk.fl && blk.fl[x - blk.info.ini] ? blk.fl[x - blk.info.ini] : 0;
  }

  function alternar(nome) {
    const m = MARCAS[nome];
    const { a, b } = atual();
    // o sublinhado tem variantes (<u class="onda">…): passa pelo pincel, que as conhece
    if (nome === 'u' && a !== b) return pintar('sub', 'reto', { alternar: true });
    if (a === b) {
      pendente = pendente && pendente.includes(nome) ? pendente.filter((x) => x !== nome) : [...(pendente || []), nome];
      if (!pendente.length) pendente = null;
      mostrarEstado();
      return;
    }
    const k1 = indiceBloco(a), k2 = indiceBloco(b);
    // Todos os pedaços visíveis do trecho já têm o formato?
    let todos = true, algum = false;
    for (let k = k1; k <= k2; k++) {
      const blk = blocos[k], inf = blk.info;
      if (inf.tipo === 'quebra') continue;
      const de = Math.max(inf.ini, (k === k1 ? a : blk.o) - blk.o);
      const ate = Math.min(inf.fim, (k === k2 ? b : blk.o + blk.t.length) - blk.o);
      for (let x = de; x < ate; x++) {
        if (blk.mk[x - inf.ini] || /\s/.test(blk.t[x])) continue;
        algum = true;
        if (!(formatoEm(blk, x) & m.bit)) todos = false;
      }
    }
    if (!algum) return;
    const tirar = todos;
    let novo = valor;
    // de trás para a frente, para as posições continuarem certas
    for (let k = k2; k >= k1; k--) {
      const blk = blocos[k], inf = blk.info;
      if (inf.tipo === 'quebra') continue;
      const de = Math.max(inf.ini, (k === k1 ? a : blk.o) - blk.o);
      const ate = Math.min(inf.fim, (k === k2 ? b : blk.o + blk.t.length) - blk.o);
      // pedaços seguidos de letras (sem marcas no meio) com/sem o formato
      const pedacos = [];
      let x = de;
      while (x < ate) {
        if (blk.mk[x - inf.ini]) { x++; continue; }
        const tem = !!(formatoEm(blk, x) & m.bit);
        let y = x;
        while (y < ate && !blk.mk[y - inf.ini] && !!(formatoEm(blk, y) & m.bit) === tem) y++;
        if (tem === tirar) pedacos.push([x, y]);
        x = y;
      }
      let t = blk.t;
      for (const [p0, p1] of pedacos.reverse()) {
        let s0 = p0, s1 = p1;
        if (!tirar) {
          while (s0 < s1 && /\s/.test(t[s0])) s0++;
          while (s1 > s0 && /\s/.test(t[s1 - 1])) s1--;
          if (s0 >= s1) continue;
          t = t.slice(0, s0) + m.abre + t.slice(s0, s1) + m.fecha + t.slice(s1);
        } else {
          while (s0 > inf.ini && /\s/.test(t[s0 - 1]) && !blk.mk[s0 - 1 - inf.ini]) s0--;
          while (s1 < inf.fim && /\s/.test(t[s1]) && !blk.mk[s1 - inf.ini]) s1++;
          // marca que abre logo antes ou fecha logo depois do trecho: tira-se, em vez de fechar e reabrir
          const soMarcas = (x, y) => { for (let q = x; q < y; q++) if (!blk.mk[q]) return false; return true; };
          const l0 = s0 - inf.ini, l1 = s1 - inf.ini;
          const pa = (blk.pares || []).find((p) => p.chave === m.chave && p.a1 <= l0 && p.f0 >= l1 && soMarcas(p.a1, l0));
          const pf = pa && pa.f0 >= l1 && soMarcas(l1, pa.f0) ? pa : null;
          const I = inf.ini;
          if (pa && pf) t = t.slice(0, I + pa.a0) + t.slice(I + pa.a1, I + pf.f0) + t.slice(I + pf.f1);
          else if (pa) t = t.slice(0, I + pa.a0) + t.slice(I + pa.a1, s1) + m.abre + t.slice(s1);
          else {
            const pz = (blk.pares || []).find((p) => p.chave === m.chave && p.a1 <= l0 && p.f0 >= l1 && soMarcas(l1, p.f0));
            if (pz) t = t.slice(0, s0) + m.fecha + t.slice(s0, I + pz.f0) + t.slice(I + pz.f1);
            else t = t.slice(0, s0) + m.fecha + t.slice(s0, s1) + m.abre + t.slice(s1);
          }
        }
      }
      t = limpar(t, 0).t;
      novo = novo.slice(0, blk.o) + t + novo.slice(blk.o + blk.t.length);
    }
    // a seleção passa a cobrir o mesmo texto visível
    const visA = visivelAte(valor, a), visB = visivelAte(valor, b);
    guardarHistoria('formato');
    redesenhar(novo);
    mudar(novo, posDoVisivel(visA, false), posDoVisivel(visB, true), null);
  }

  // Contagem de letras visíveis até uma posição (para reencontrar a seleção depois de mexer nas marcas).
  function visivelAte(_, p) {
    let n = 0;
    for (const blk of blocos) {
      if (blk.o > p) break;
      const inf = blk.info;
      const ate = Math.min(p - blk.o, inf.fim);
      for (let x = inf.ini; x < ate; x++) if (!blk.mk[x - inf.ini]) n++;
      n += 1; // a quebra de parágrafo conta como uma
    }
    return n - 1;
  }
  function posDoVisivel(n, fim) {
    let conta = 0;
    for (const blk of blocos) {
      const inf = blk.info;
      for (let x = inf.ini; x < inf.fim; x++) {
        if (blk.mk[x - inf.ini]) continue;
        if (conta === n && !fim) return blk.o + x;
        conta++;
        if (conta === n && fim) return blk.o + x + 1;
      }
      if (conta === n) return blk.o + inf.fim;
      conta++;
    }
    return valor.length;
  }

  /* ---------- cores, marca-texto e sublinhados ---------- */

  // A paleta do livro ("O mundo pelas imagens"): nome da classe, nome, cor.
  const CORES = [
    ['ardosia', 'Azul-ardósia', '#5f7f9f'],
    ['ambar', 'Âmbar de chama', '#d08a2e'],
    ['musgo', 'Verde-musgo', '#6f9150'],
    ['sangue', 'Vermelho-sangue', '#b8322a'],
    ['ouro', 'Ouro da Ordem', '#c9a227'],
    ['prata', 'Prata da lua', '#9fb0c4'],
  ];
  const MARCA_TEXTO = [
    ['ouro', 'Ouro'],
    ['sangue', 'Sangue'],
    ['musgo', 'Musgo'],
    ['ardosia', 'Ardósia'],
    ['lilas', 'Lilás'],
  ];
  const SUBLINHADOS = [
    ['reto', 'Sublinhado', '<u>'],
    ['onda', 'Ondulado · rever', '<u class="onda">'],
    ['ponto', 'Pontilhado · conferir o cânone', '<u class="ponto">'],
  ];

  // De que categoria é cada par de marcas, e que etiqueta abre cada valor.
  const CATEGORIAS = {
    cor: {
      eh: (p) => /^span class="cor[\s"-]/.test(p.chave),
      abre: (v) => {
        if (/^#[0-9a-fA-F]{3,8}$/.test(v)) return `<span class="cor" style="color:${v}">`;
        const c = CORES.find((x) => x[0] === v);
        return c ? `<span class="cor-${c[0]}" style="color:${c[2]}">` : null;
      },
    },
    mt: {
      eh: (p) => p.chave === '==' || /^mark\b/.test(p.chave),
      abre: (v) => (MARCA_TEXTO.some((x) => x[0] === v) ? `<mark class="mt-${v}">` : null),
    },
    sub: {
      eh: (p) => /^u\b/.test(p.chave),
      abre: (v) => (SUBLINHADOS.find((x) => x[0] === v) || [])[2] || null,
    },
  };
  const fechaDe = (abre) => (abre === '==' ? '==' : '</' + /^<(\w+)/.exec(abre)[1] + '>');
  const MD = new Set(['**', '*', '~~', '==']);

  // Pinta o trecho selecionado: cor do texto, marca-texto ou sublinhado.
  // valor null tira; o mesmo valor em todo o trecho também tira (alterna).
  function pintar(tipo, qual, op = {}) {
    const cat = CATEGORIAS[tipo];
    if (!cat) return;
    let { a, b } = atual();
    if (a === b) {
      // sem seleção: a palavra onde está o cursor
      const letra = /[\p{L}\p{N}'’-]/u;
      while (a > 0 && letra.test(valor[a - 1] || '')) a--;
      while (b < valor.length && letra.test(valor[b] || '')) b++;
      if (a === b) return;
    }
    let novoValor = qual ? cat.abre(qual) : null;
    if (qual && !novoValor) return;
    const k1 = indiceBloco(a), k2 = indiceBloco(b);
    // valores atuais, letra a letra
    const mapas = [];
    let todos = true, algum = false;
    for (let k = k1; k <= k2; k++) {
      const blk = blocos[k], inf = blk.info;
      if (inf.tipo === 'quebra' || !inf.miolo) { mapas.push(null); continue; }
      const n = inf.miolo.length;
      const vals = new Array(n).fill(null);
      const remover = new Uint8Array(n);
      const barreira = new Uint8Array(n);
      for (const p of blk.pares || []) {
        if (cat.eh(p)) {
          const abre = p.chave === '==' ? '==' : inf.miolo.slice(p.a0, p.a1);
          for (let q = p.a1; q < p.f0; q++) vals[q] = abre;
          for (let q = p.a0; q < p.a1; q++) remover[q] = 1;
          for (let q = p.f0; q < p.f1; q++) remover[q] = 1;
        } else if (!MD.has(p.chave)) {
          for (let q = p.a0; q < p.a1; q++) barreira[q] = 1;
          for (let q = p.f0; q < p.f1; q++) barreira[q] = 1;
          if (p.chave === '%%') for (let q = p.a1; q < p.f0; q++) barreira[q] = 1;
        }
      }
      for (let q = 0; q < n; q++) if (blk.fl[q] & (TAG | NOTA)) barreira[q] = 1;
      const de = Math.max(0, (k === k1 ? a : blk.o) - blk.o - inf.ini);
      const ate = Math.min(n, (k === k2 ? b : blk.o + blk.t.length) - blk.o - inf.ini);
      for (let q = de; q < ate; q++) {
        if (blk.mk[q] || barreira[q] || /\s/.test(inf.miolo[q])) continue;
        algum = true;
        const v = vals[q];
        const igual = tipo === 'sub' && op.alternar ? !!v : v === novoValor;
        if (!igual) todos = false;
      }
      mapas.push({ k, vals, remover, barreira, de, ate });
    }
    if (!algum) return;
    if (todos) novoValor = null;
    let novo = valor;
    for (let i = mapas.length - 1; i >= 0; i--) {
      const m = mapas[i];
      if (!m) continue;
      const blk = blocos[m.k], inf = blk.info, s = inf.miolo;
      for (let q = m.de; q < m.ate; q++) if (!blk.mk[q] && !m.barreira[q]) m.vals[q] = novoValor;
      // reescreve o miolo: tira as marcas desta categoria e volta a pô-las por trechos
      let out = '', buf = '', aberto = null;
      const fechar = () => { if (aberto) { out += fechaDe(aberto); aberto = null; } };
      for (let q = 0; q < s.length; q++) {
        if (m.remover[q]) continue;
        const c = s[q];
        if (m.barreira[q]) { fechar(); out += buf + c; buf = ''; continue; }
        if (blk.mk[q]) { buf += c; continue; }
        const v = m.vals[q];
        if (/\s/.test(c)) {
          if (aberto && v === aberto) { buf += c; continue; }
          fechar(); out += buf + c; buf = ''; continue;
        }
        if (aberto && v === aberto) { out += buf + c; buf = ''; continue; }
        fechar();
        out += buf; buf = '';
        if (v) { out += v; aberto = v; }
        out += c;
      }
      fechar();
      out += buf;
      let t = blk.t.slice(0, inf.ini) + out + blk.t.slice(inf.fim);
      t = limpar(t, 0).t;
      novo = novo.slice(0, blk.o) + t + novo.slice(blk.o + blk.t.length);
    }
    if (novo === valor) return;
    const visA = visivelAte(valor, a), visB = visivelAte(valor, b);
    guardarHistoria('formato');
    redesenhar(novo);
    mudar(novo, posDoVisivel(visA, false), posDoVisivel(visB, true), null);
  }

  // Marcas de revisão da cena (sublinhados ondulados e pontilhados, marca-texto), para a lista da margem.
  function marcasDeRevisao() {
    const out = [];
    for (const blk of blocos) {
      const inf = blk.info;
      if (!inf || inf.tipo === 'quebra') continue;
      for (const p of blk.pares || []) {
        let tipo = null;
        const abre = inf.miolo.slice(p.a0, p.a1);
        if (CATEGORIAS.sub.eh(p) && /class="onda"/.test(abre)) tipo = 'onda';
        else if (CATEGORIAS.sub.eh(p) && /class="ponto"/.test(abre)) tipo = 'ponto';
        else if (CATEGORIAS.mt.eh(p)) tipo = 'mt-' + ((/mt-(\w+)/.exec(abre) || [])[1] || 'ouro');
        if (!tipo) continue;
        let texto = '';
        for (let q = p.a1; q < p.f0; q++) if (!blk.mk[q]) texto += inf.miolo[q];
        out.push({ tipo, a: blk.o + inf.ini + p.a0, b: blk.o + inf.ini + p.f1, texto });
      }
    }
    return out.sort((x, y) => x.a - y.a);
  }

  /* ---------- estilos de parágrafo ---------- */

  function blocosDaSelecao() {
    const { a, b } = atual();
    return [indiceBloco(a), indiceBloco(b)];
  }

  function reescreverBlocos([k1, k2], fn, tipo = 'estilo') {
    const visA = visivelAte(valor, sel.a), visB = visivelAte(valor, sel.b);
    let novo = valor;
    for (let k = k2; k >= k1; k--) {
      const blk = blocos[k];
      const inf = blk.info;
      const t = fn(inf, blk);
      if (t === null || t === blk.t) continue;
      novo = novo.slice(0, blk.o) + t + novo.slice(blk.o + blk.t.length);
    }
    if (novo === valor) return;
    guardarHistoria(tipo);
    redesenhar(novo);
    mudar(novo, posDoVisivel(visA, false), posDoVisivel(visB, visB !== visA), null);
  }

  function definirEstilo(estilo, faixa, soTirar) {
    reescreverBlocos(faixa || blocosDaSelecao(), (inf) => {
      if (inf.tipo === 'quebra') return null;
      const atualE = estiloDe(inf);
      let alvo = estilo;
      if (!soTirar && atualE === estilo) alvo = 'texto';
      const resto = inf.classes.filter((c) => !ESTILOS.includes(c) && !(c === 'centro' && (alvo === 'centro' || atualE === 'centro')));
      let classes = resto;
      if (ESTILOS.includes(alvo)) classes = [alvo, ...resto.filter((c) => !ALINHAMENTOS.includes(c) || alvo === 'carta')];
      if (alvo === 'centro') classes = ['centro', ...resto.filter((c) => !ALINHAMENTOS.includes(c))];
      if (alvo === 'titulo' || alvo === 'citacao') classes = [];
      if (alvo === 'texto') classes = resto.filter((c) => RECUOS.includes(c));
      return montar(alvo === 'centro' || ESTILOS.includes(alvo) || alvo === 'texto' ? 'texto' : alvo, classes, inf.miolo);
    });
  }

  function alinhar(como) {
    reescreverBlocos(blocosDaSelecao(), (inf) => {
      if (inf.tipo === 'quebra' || inf.tipo === 'titulo' || inf.tipo === 'citacao') return null;
      const padrao = aparencia().justificar ? 'justo' : 'esquerda';
      const resto = inf.classes.filter((c) => !ALINHAMENTOS.includes(c));
      const classes = como === padrao ? resto : [...resto, como];
      return montar('texto', classes, inf.miolo);
    });
  }

  function recuar(delta) {
    reescreverBlocos(blocosDaSelecao(), (inf) => {
      if (inf.tipo !== 'texto') return null;
      const r = RECUOS.findIndex((c) => inf.classes.includes(c)) + 1;
      const n = Math.max(0, Math.min(3, r + delta));
      const resto = inf.classes.filter((c) => !RECUOS.includes(c));
      return montar('texto', n ? [...resto, 'r' + n] : resto, inf.miolo);
    });
  }

  function limparFormato() {
    const { a, b } = atual();
    const faixa = blocosDaSelecao();
    if (a === b) return definirEstilo('texto', faixa, true);
    reescreverBlocos(faixa, (inf, blk) => {
      if (inf.tipo === 'quebra') return null;
      const de = Math.max(inf.ini, (indiceBloco(a) === faixa[0] && blk === blocos[faixa[0]] ? a : blk.o) - blk.o);
      const ate = Math.min(inf.fim, (blk === blocos[faixa[1]] ? b : blk.o + blk.t.length) - blk.o);
      // tira as marcas de formato (não as notas nem as rodadas) dentro do trecho
      let t = blk.t;
      const tira = [];
      for (const p of blk.pares) {
        if (p.chave === '%%' || /^span style/.test(p.chave) || /^(del|ins) class="sug"/.test(p.chave)) continue;
        const a0 = p.a0 + inf.ini, f1 = p.f1 + inf.ini;
        if (a0 >= de - (p.a1 - p.a0) && f1 <= ate + (p.f1 - p.f0)) tira.push([p.f0 + inf.ini, p.f1 + inf.ini], [p.a0 + inf.ini, p.a1 + inf.ini]);
      }
      for (const [x, y] of tira.sort((u, v) => v[0] - u[0])) t = t.slice(0, x) + t.slice(y);
      return t;
    }, 'formato');
  }

  /* ---------- copiar e colar ---------- */

  function trechoMarkdown(a, b) {
    const k1 = indiceBloco(a), k2 = indiceBloco(b);
    const partes = [];
    for (let k = k1; k <= k2; k++) {
      const blk = blocos[k], inf = blk.info;
      const inteiro = (k > k1 || a - blk.o <= inf.ini) && (k < k2 || b - blk.o >= inf.fim);
      if (inteiro) { partes.push((k > k1 ? blk.sep : '') + blk.t); continue; }
      const la = Math.max(inf.ini, (k === k1 ? a : blk.o) - blk.o) - inf.ini;
      const lb = Math.min(inf.fim, (k === k2 ? b : blk.o + blk.t.length) - blk.o) - inf.ini;
      let pre = '', pos = '';
      const pares = [...(blk.pares || [])].sort((p, q) => p.a0 - q.a0);
      for (const p of pares) {
        if (p.a1 <= la && p.f0 >= la) { pre += inf.miolo.slice(p.a0, p.a1); if (p.f0 >= lb) pos = inf.miolo.slice(p.f0, p.f1) + pos; }
        else if (p.a0 >= la && p.a1 <= lb && p.f0 >= lb) pos = inf.miolo.slice(p.f0, p.f1) + pos;
      }
      partes.push((k > k1 ? blk.sep : '') + pre + inf.miolo.slice(la, lb) + pos);
    }
    return partes.join('');
  }

  el.addEventListener('copy', (e) => {
    const { a, b } = atual();
    if (a === b) return;
    e.preventDefault();
    e.clipboardData.setData('text/plain', trechoMarkdown(a, b));
  });
  el.addEventListener('cut', (e) => {
    const { a, b } = atual();
    if (a === b) return;
    e.preventDefault();
    e.clipboardData.setData('text/plain', trechoMarkdown(a, b));
    trocarInteligente(a, b, '', 'outro');
  });
  el.addEventListener('dragstart', (e) => e.preventDefault());
  el.addEventListener('drop', (e) => e.preventDefault());

  /* ---------- teclado e entrada ---------- */

  function intervaloAlvo(e) {
    const r = e.getTargetRanges && e.getTargetRanges()[0];
    if (!r) return null;
    const a = posDeDom(r.startContainer, r.startOffset);
    const b = posDeDom(r.endContainer, r.endOffset);
    if (a === null || b === null) return null;
    return [Math.min(a, b), Math.max(a, b)];
  }

  let compondo = false;

  el.addEventListener('beforeinput', (e) => {
    const t = e.inputType;
    if (compondo || /Composition/.test(t)) return;
    e.preventDefault();
    if (t === 'historyUndo') return desfazer();
    if (t === 'historyRedo') return refazer();
    if (t === 'formatBold') return alternar('b');
    if (t === 'formatItalic') return alternar('i');
    if (t === 'formatUnderline') return alternar('u');
    if (t === 'formatStrikeThrough') return alternar('s');
    if (t === 'insertParagraph') { const { a, b } = atual(); return partirParagrafo(a, b, '\n\n'); }
    if (t === 'insertLineBreak') { const { a, b } = atual(); return partirParagrafo(a, b, '\n'); }
    if (t.startsWith('delete')) {
      const alvo = intervaloAlvo(e);
      if (t === 'deleteContentBackward') return apagar(-1, null);
      if (t === 'deleteContentForward') return apagar(1, null);
      return apagar(/Backward/.test(t) ? -1 : 1, alvo);
    }
    if (t.startsWith('insert')) {
      let texto = e.data;
      if (texto == null && e.dataTransfer) texto = e.dataTransfer.getData('text/plain');
      if (texto == null) return;
      texto = texto.replace(/\r\n?/g, '\n');
      if (t === 'insertReplacementText') {
        const alvo = intervaloAlvo(e);
        if (alvo) { selecionar(alvo[0], alvo[1]); return trocarExato(alvo[0], alvo[1], texto); }
      }
      if (t === 'insertText' && texto.length === 1) return escrever(texto);
      const { a, b } = atual();
      return trocarInteligente(a, b, texto, t === 'insertText' ? 'digitar' : 'colar');
    }
  });

  el.addEventListener('compositionstart', () => { compondo = true; });
  // Quando a própria folha (teclado do celular, acentos compostos, corretor) mexe
  // direto no texto, relê a folha inteira. As marcas escondidas (<span …>, </span>,
  // **, <p class>) nunca vêm do que a folha mostra: vêm do texto guardado, inteiras.
  // Assim o teclado não consegue comer um ">" ou um "</span>" que a pessoa nem vê.
  function lerFolha() {
    const s = window.getSelection();
    const an = s.rangeCount ? s.anchorNode : null, ao = s.anchorOffset;
    let out = '', cursor = null, mexida = null, refazerTudo = false;
    const vistos = new Set();
    let primeiro = true;
    for (const d of [...el.childNodes]) {
      const dono = d.blk || null;
      if (!dono || vistos.has(dono)) refazerTudo = true;
      if (dono) vistos.add(dono);
      const sep = primeiro ? '' : dono && dono.sep ? dono.sep : '\n\n';
      primeiro = false;
      out += sep;
      const inicio = out.length;
      if (d.nodeType === 3) { if (an === d) cursor = out.length + ao; out += d.data.replace(/\n/g, ''); continue; }
      if (d.nodeType !== 1) continue;
      if (an === d) cursor = out.length;
      const filhos = [...d.childNodes];
      filhos.forEach((c, idx) => {
        if (an === d && ao === idx) cursor = out.length;
        if (c.nodeName === 'BR') return;
        const dentro = an && (c === an || c.contains(an));
        if (c.nodeType === 3) { if (dentro) cursor = out.length + ao; out += c.data.replace(/\n/g, ''); return; }
        if (c.nodeType !== 1) return;
        const marca = c.classList.contains('m');
        if (marca) {
          if (!c.blkRef) return; // pedaço copiado pelo navegador: a marca original já está noutro lado
          const inf = c.blkRef.info;
          const o = +c.dataset.o;
          // abertura/fecho de parágrafo (### , <p class>, </p>) de um parágrafo que se juntou a este: sai
          if (c.blkRef !== dono && inf && (o < inf.ini || o >= inf.fim)) return;
          if (c.textContent !== c.orig && mexida === null) mexida = out.length + c.orig.length;
          out += c.orig;
          if (dentro) cursor = out.length;
          return;
        }
        const t = c.textContent.replace(/\n/g, '');
        if (dentro) cursor = out.length + (an.nodeType === 3 ? Math.min(ao, t.length) : ao > 0 ? t.length : 0);
        out += t;
      });
      if (an === d && ao >= filhos.length) cursor = out.length;
      // o teclado escreveu num parágrafo vazio: o texto recebe a cor que o parágrafo herdou
      if (dono && dono.info && !dono.info.miolo && d.textContent.trim() && d.textContent !== dono.t) {
        const her = herancaDe(dono);
        const de = inicio + dono.info.ini;
        const ate = out.length - (dono.t.length - dono.info.fim);
        if (her.length && ate > de) {
          const ab = her.join('');
          out = out.slice(0, de) + ab + out.slice(de, ate) + fecharTodas(her) + out.slice(ate);
          if (cursor !== null && cursor >= de) cursor = Math.min(cursor, ate) + ab.length;
        }
      }
      // o parágrafo mudou na folha: precisa ser redesenhado
      if (dono && d.textContent !== dono.t) dono.t = '\u0000';
    }
    if (!el.childNodes.length) refazerTudo = true;
    return { texto: out, cursor, mexida, refazerTudo };
  }

  // O teclado partiu um parágrafo por conta própria: a cor que ficou aberta no de
  // cima e fechada no de baixo (onde está o cursor) passa a abrir e fechar em cada
  // um. Só mexe nesses dois parágrafos.
  function equilibrar(texto, cursor) {
    if (cursor === null) return { texto, cursor };
    const partes = partir(texto);
    let k = partes.length - 1;
    while (k > 0 && partes[k].o > cursor) k--;
    if (!k) return { texto, cursor };
    const cima = partes[k - 1], baixo = partes[k];
    const abertas = [];
    let soltas = 0;
    const contar = (t, pilha, semPar) => {
      for (const m of t.matchAll(/<(\/?)(span|u|mark)((?:\s[^<>]*)?)>/g)) {
        if (!m[1]) { pilha.push(m[0]); continue; }
        const j = pilha.map((q) => /^<(\w+)/.exec(q)[1]).lastIndexOf(m[2]);
        if (j >= 0) pilha.splice(j, 1); else semPar();
      }
    };
    contar(cima.t, abertas, () => {});
    contar(baixo.t, [], () => { soltas++; });
    const passam = soltas ? abertas.slice(-soltas) : [];
    if (!passam.length) return { texto, cursor };
    const fe = fecharTodas(passam), ab = passam.join('');
    const fimCima = cima.o + cima.t.length;
    return {
      texto: texto.slice(0, fimCima) + fe + texto.slice(fimCima, baixo.o) + ab + texto.slice(baixo.o),
      cursor: cursor + fe.length + ab.length,
    };
  }

  function ressincronizar() {
    const r = lerFolha();
    if (el.children.length > blocos.length) Object.assign(r, equilibrar(r.texto, r.cursor));
    const antes = valor;
    guardarHistoria('digitar');
    if (r.refazerTudo || el.children.length !== blocos.length) { valor = r.texto; desenharTudo(); }
    else redesenhar(r.texto);
    if (r.texto === antes && r.mexida !== null && r.cursor !== null && r.cursor <= r.mexida) {
      // o teclado tentou apagar uma marca escondida: era um "apagar" de verdade,
      // e apaga a letra (ou junta a linha) que a pessoa vê antes do cursor
      if (historia.length && historia[historia.length - 1].valor === antes) historia.pop();
      selecionar(r.mexida, r.mexida);
      apagar(-1, null);
      return;
    }
    const c = r.cursor === null ? sel.a : Math.max(0, Math.min(valor.length, r.cursor));
    selecionar(c, c);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  }
  el.addEventListener('compositionend', () => { compondo = false; ressincronizar(); });
  el.addEventListener('input', (e) => { if (e.isTrusted && !compondo && !e.isComposing) ressincronizar(); });

  el.addEventListener('keydown', (e) => {
    const ctrl = e.ctrlKey || e.metaKey;
    const k = e.key.toLowerCase();
    if (ctrl && !e.shiftKey && k === 'z') { e.preventDefault(); desfazer(); }
    else if (ctrl && (k === 'y' || (e.shiftKey && k === 'z'))) { e.preventDefault(); refazer(); }
    else if (ctrl && e.key === 'Enter') { e.preventDefault(); inserirQuebraDeCena(); }
    else if (e.key === 'Tab') { e.preventDefault(); recuar(e.shiftKey ? -1 : 1); }
  });

  function inserirQuebraDeCena() {
    const { a } = atual();
    const k = indiceBloco(a);
    const blk = blocos[k];
    const fim = blk.o + blk.t.length;
    const novo = valor.slice(0, fim) + '\n\n*\n\n' + valor.slice(fim);
    const c = fim + 5;
    mudar(novo, c, c, 'outro');
  }

  /* ---------- rolar até o cursor ---------- */

  function revelarCursor(centro) {
    const s = window.getSelection();
    if (!s.rangeCount || !el.contains(s.anchorNode)) return;
    const r = s.getRangeAt(0).getBoundingClientRect();
    const caixa = el.getBoundingClientRect();
    if (!r.height && !r.top) return;
    if (centro) { el.scrollTop += r.top - caixa.top - el.clientHeight / 2; return; }
    if (r.bottom > caixa.bottom - 40) el.scrollTop += r.bottom - caixa.bottom + 80;
    else if (r.top < caixa.top + 20) el.scrollTop -= caixa.top - r.top + 60;
  }

  /* ---------- a antiga caixa de texto, por fora ---------- */

  Object.defineProperty(el, 'value', {
    get: () => valor,
    set: (v) => {
      valor = String(v).replace(/\r\n/g, '\n');
      historia = [];
      futuro = [];
      pendente = null;
      desenharTudo();
      sel = { a: 0, b: 0 };
      projecao = null;
    },
  });
  Object.defineProperty(el, 'selectionStart', { get: () => (document.activeElement === el ? atual() : sel).a });
  Object.defineProperty(el, 'selectionEnd', { get: () => (document.activeElement === el ? atual() : sel).b });
  el.setSelectionRange = (a, b) => selecionar(a, b === undefined ? a : b);
  const focoNativo = HTMLElement.prototype.focus;
  el.focus = function (op) {
    focoNativo.call(el, op);
    const s = window.getSelection();
    const d = lerDom();
    if (!d || !s.rangeCount || (d.a !== sel.a || d.b !== sel.b)) { porNaFolha(sel.a, sel.b); projecao = lerDom(); }
  };
  el.revelar = () => revelarCursor(true);

  // execCommand('insertText'/'undo'/'redo') dos outros módulos vem para a folha.
  const execNativo = document.execCommand.bind(document);
  document.execCommand = function (cmd, ui, arg) {
    if (document.activeElement === el) {
      if (cmd === 'insertText') { const { a, b } = atual(); trocarExato(a, b, String(arg)); return true; }
      if (cmd === 'undo') { desfazer(); return true; }
      if (cmd === 'redo') { refazer(); return true; }
    }
    return execNativo(cmd, ui, arg);
  };

  /* ---------- aparência da folha ---------- */

  const FONTES = {
    Spectral: { nome: 'Spectral', css: '"Spectral", Georgia, serif', peso: 300 },
    Garamond: { nome: 'EB Garamond', css: '"EB Garamond", Garamond, serif', peso: 400 },
    Cormorant: { nome: 'Cormorant Garamond', css: '"Cormorant Garamond", Garamond, serif', peso: 400, escala: 1.08 },
    Fell: { nome: 'IM Fell English', css: '"IM Fell English", Georgia, serif', peso: 400 },
    Lora: { nome: 'Lora', css: '"Lora", Georgia, serif', peso: 400, escala: 0.94 },
    Maquina: { nome: 'Máquina de escrever', css: '"IBM Plex Mono", Consolas, monospace', peso: 400, escala: 0.82 },
  };
  const TEMAS = ['noite', 'pergaminho', 'vela', 'papel'];
  const PADRAO = { tema: 'noite', fonte: 'Spectral', tamanho: 20, entrelinha: 1.75, largura: 42, recuo: 1.6, entre: 0.2, justificar: false, hifenizar: false, capitular: false, trocas: true };
  const CHAVE = 'tear.folha';
  let ap = { escrita: { ...PADRAO }, leitura: { ...PADRAO, tema: 'pergaminho', fonte: 'Garamond', tamanho: 21, entrelinha: 1.65, justificar: true, hifenizar: true, capitular: true } };
  try { const g = JSON.parse(localStorage.getItem(CHAVE) || 'null'); if (g) ap = { escrita: { ...PADRAO, ...g.escrita }, leitura: { ...PADRAO, ...g.leitura } }; } catch { /* padrão */ }
  let modo = 'escrita';

  function aparencia() { return ap[modo]; }

  function aplicarAparencia() {
    const a = aparencia();
    const f = FONTES[a.fonte] || FONTES.Spectral;
    const folha = document.getElementById('folha');
    const alvo = folha || document.body;
    alvo.style.setProperty('--folha-fonte', f.css);
    alvo.style.setProperty('--folha-peso', f.peso);
    alvo.style.setProperty('--folha-tamanho', (a.tamanho * (f.escala || 1)).toFixed(1) + 'px');
    alvo.style.setProperty('--folha-entrelinha', a.entrelinha);
    alvo.style.setProperty('--folha-largura', a.largura + 'em');
    alvo.style.setProperty('--folha-recuo', a.recuo + 'em');
    alvo.style.setProperty('--folha-entre', a.entre + 'em');
    if (folha) {
      for (const t of TEMAS) folha.classList.toggle('tema-' + t, a.tema === t);
      folha.classList.toggle('justificar', !!a.justificar);
      folha.classList.toggle('hifenizar', !!a.hifenizar);
      folha.classList.toggle('capitular', !!a.capitular);
    }
    trocas = a.trocas !== false;
    localStorage.setItem(CHAVE, JSON.stringify(ap));
    mostrarEstado();
    window.dispatchEvent(new CustomEvent('folha:aparencia', { detail: { modo, ap: a, fontes: FONTES } }));
  }

  function mudarAparencia(parcial) { Object.assign(ap[modo], parcial); aplicarAparencia(); }

  /* ---------- rodapé da folha: onde está o cursor ---------- */

  const NOMES_ESTILO = { texto: 'Texto', titulo: 'Título', epigrafe: 'Epígrafe', citacao: 'Citação', carta: 'Carta', centro: 'Centrado', pensamento: 'Pensamento', memoria: 'Memória da Diana', fio: 'Pelo fio', rito: 'Canto e rito', inscricao: 'Inscrição' };

  function estadoAtual() {
    const { a, b } = sel;
    const k = blocos.length ? indiceBloco(a) : 0;
    const blk = blocos[k];
    const inf = blk && (blk.info || bloco(blk.t));
    const estilo = inf ? (inf.tipo === 'quebra' ? 'texto' : estiloDe(inf)) : 'texto';
    const alinh = inf ? (inf.classes.find((c) => ALINHAMENTOS.includes(c)) || (['titulo', 'epigrafe', 'centro', 'rito', 'inscricao'].includes(estilo) ? 'centro' : aparencia().justificar ? 'justo' : 'esquerda')) : 'esquerda';
    let f = 0, ext = '';
    if (blk && blk.fl) {
      const x = Math.max(inf.ini, Math.min(inf.fim - 1, (a === b ? a - 1 : a) - blk.o));
      f = formatoEm(blk, x);
      ext = (blk.ext && blk.ext[x - inf.ini]) || '';
    }
    const cor = (/\bcor-(\w+)/.exec(ext) || [])[1] || (/\bcor\b/.test(ext) ? 'livre' : '');
    const mt = (/\bmt-(\w+)/.exec(ext) || [])[1] || (f & HL ? 'ouro' : '');
    const sub = f & U ? ((/\b(onda|ponto)\b/.exec(ext) || [])[1] || 'reto') : '';
    for (const p of pendente || []) f ^= MARCAS[p].bit;
    return { estilo, alinh, b: !!(f & B), i: !!(f & I), u: !!(f & U), s: !!(f & S), vs: !!(f & VS), cor, mt, sub, selecao: a !== b };
  }

  let estadoPendente = null;
  function mostrarEstado() {
    cancelAnimationFrame(estadoPendente);
    estadoPendente = requestAnimationFrame(() => {
      const e = estadoAtual();
      window.dispatchEvent(new CustomEvent('folha:estado', { detail: { ...e, nomeEstilo: NOMES_ESTILO[e.estilo], ap: aparencia(), fontes: FONTES } }));
    });
  }

  /* ---------- a bolha da seleção ---------- */

  let bolhaPendente = null;
  function agendarBolha() {
    mostrarEstado();
    clearTimeout(bolhaPendente);
    bolhaPendente = setTimeout(desenharBolha, 120);
  }
  function desenharBolha() {
    const bolha = document.getElementById('bolha');
    if (!bolha) return;
    const s = window.getSelection();
    if (!s.rangeCount || s.isCollapsed || !el.contains(s.anchorNode) || document.activeElement !== el) { bolha.hidden = true; return; }
    const r = s.getRangeAt(0).getBoundingClientRect();
    const folha = document.getElementById('folha').getBoundingClientRect();
    bolha.hidden = false;
    const w = bolha.offsetWidth;
    let x = r.left + r.width / 2 - folha.left - w / 2;
    x = Math.max(8, Math.min(folha.width - w - 8, x));
    let y = r.top - folha.top - bolha.offsetHeight - 10;
    if (y < 8) y = r.bottom - folha.top + 10;
    bolha.style.left = x + 'px';
    bolha.style.top = y + 'px';
  }
  el.addEventListener('blur', () => setTimeout(() => {
    const bolha = document.getElementById('bolha');
    if (bolha && !bolha.contains(document.activeElement) && document.activeElement !== el) bolha.hidden = true;
  }, 150));
  el.addEventListener('scroll', () => { const b = document.getElementById('bolha'); if (b && !b.hidden) desenharBolha(); });

  /* ---------- para o resto do Tear ---------- */

  window.Folha = {
    alternar,
    estilo: (e) => definirEstilo(e),
    alinhar,
    recuar,
    limparFormato,
    quebraDeCena: inserirQuebraDeCena,
    desfazer,
    refazer,
    aparencia: () => ({ ...aparencia() }),
    mudarAparencia,
    usarModo: (m) => { modo = m === 'leitura' ? 'leitura' : 'escrita'; aplicarAparencia(); },
    modo: () => modo,
    fontes: FONTES,
    padrao: () => { ap[modo] = { ...PADRAO }; aplicarAparencia(); },
    estado: estadoAtual,
    // para os testes
    pintar,
    marcasDeRevisao,
    paleta: { cores: CORES, marcaTexto: MARCA_TEXTO, sublinhados: SUBLINHADOS },
    _inline: inline,
    _bloco: bloco,
  };

  el.contentEditable = 'true';
  el.value = '';
  aplicarAparencia();
})();
