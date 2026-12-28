/* global Manuscrito, Cofre, Folha */
'use strict';

// O Tear de bolso: ler e escrever o livro no celular, gravando no mesmo cofre
// (repositório privado do GitHub) que o Tear do computador sincroniza.
//
// Cada edição fica primeiro guardada no próprio celular (funciona sem rede) e
// segue para o cofre uns segundos depois. Se o computador tiver mexido no mesmo
// capítulo entretanto, as duas edições se juntam cena a cena; se foi a mesma
// cena, as duas versões ficam guardadas.

const $ = (id) => document.getElementById(id);
const M = Manuscrito;
const VERSAO = '1.16.0';
const CHAVE_ACESSO = 'tear.bolso.acesso';
const CHAVE_PREF = 'tear.bolso.pref';
const CHAVE_LUGAR = 'tear.bolso.lugar';

/* ---------- guardar no celular (IndexedDB) ---------- */

const Banco = (() => {
  let abrir = null;
  const db = () => abrir || (abrir = new Promise((ok, falha) => {
    const r = indexedDB.open('tear-de-bolso', 1);
    r.onupgradeneeded = () => { for (const s of ['arquivos', 'pendentes', 'meta']) r.result.createObjectStore(s); };
    r.onsuccess = () => ok(r.result);
    r.onerror = () => falha(r.error);
  }));
  const tx = async (loja, modo, fn) => {
    const d = await db();
    return new Promise((ok, falha) => {
      const t = d.transaction(loja, modo);
      const req = fn(t.objectStore(loja));
      t.oncomplete = () => ok(req && req.result);
      t.onerror = () => falha(t.error);
    });
  };
  return {
    get: (loja, k) => tx(loja, 'readonly', (s) => s.get(k)),
    put: (loja, k, v) => tx(loja, 'readwrite', (s) => s.put(v, k)),
    del: (loja, k) => tx(loja, 'readwrite', (s) => s.delete(k)),
    todos: (loja) => tx(loja, 'readonly', (s) => s.getAll()),
    limpar: async () => { for (const l of ['arquivos', 'pendentes', 'meta']) await tx(l, 'readwrite', (s) => s.clear()); },
  };
})();

/* ---------- estado ---------- */

const st = {
  cofre: null,
  arvore: new Map(),   // caminho → sha
  ultimaArvore: null,
  datas: new Map(),    // caminho → { sha, quando }: última edição, só onde há dúvida entre dois arquivos
  aba: 'capitulos',
  abertos: new Set(),  // capítulos com a lista de arquivos aberta
  arq: null,           // { rel, sha, texto, cap }
  cena: 0,
  moldura: null,
  lendo: false,
  lendoTudo: false,
  nota: null,
  pref: lerPref(),
};

function lerPref() {
  const padrao = { editor: 'folha', tema: 'noite', tamanho: 19 };
  try { return { ...padrao, ...JSON.parse(localStorage.getItem(CHAVE_PREF) || '{}') }; } catch { return padrao; }
}
function gravarPref(p) { st.pref = { ...st.pref, ...p }; try { localStorage.setItem(CHAVE_PREF, JSON.stringify(st.pref)); } catch { /* sem guarda */ } }

const semRede = (e) => !navigator.onLine || e instanceof TypeError || /Failed to fetch|NetworkError|Load failed/i.test(String(e && e.message));

/* ---------- textos ---------- */

const ordenar = (a, b) => a.localeCompare(b, 'pt', { numeric: true, sensitivity: 'base' });
const nomeDe = (rel) => rel.split('/').pop().replace(/\.md$/i, '');
function partesDoCapitulo(pasta) {
  const m = /^Cap[íi]tulo\s+([\w-]+)\s*[-–—]\s*(.*)$/i.exec(pasta);
  let titulo = m ? m[2] : pasta;
  const prov = /\((posição provisória|ainda não escritos?)\)/i.exec(titulo);
  if (prov) titulo = titulo.replace(prov[0], '').trim();
  return { num: m ? m[1].replace(/^0(?=\d)/, '') : '·', titulo, prov: prov ? prov[1] : null };
}
const palavras = (n) => n.toLocaleString('pt-BR') + (n === 1 ? ' palavra' : ' palavras');
const limpo = (t) => t.replace(/%%[\s\S]*?%%/g, '').replace(/<[^>]+>/g, '').replace(/[*_=~#>]/g, '').replace(/\s+/g, ' ').trim();

function carimbo() {
  const d = new Date(); const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}h${p(d.getMinutes())}`;
}

/* ---------- o cofre ---------- */

function acesso() { try { return JSON.parse(localStorage.getItem(CHAVE_ACESSO) || 'null'); } catch { return null; } }

async function atualizarArvore() {
  try {
    const a = await st.cofre.arvore();
    st.arvore = a.arquivos;
    st.ultimaArvore = new Date();
    await atualizarDatas();
    await Banco.put('meta', 'arvore', { quando: st.ultimaArvore.toISOString(), itens: [...a.arquivos], datas: [...st.datas] });
    fio('bom', 'atado ao cofre');
    return true;
  } catch (e) {
    const g = await Banco.get('meta', 'arvore');
    if (g && !st.arvore.size) { st.arvore = new Map(g.itens); st.datas = new Map(g.datas || []); st.ultimaArvore = new Date(g.quando); }
    if (semRede(e)) fio('espera', 'sem rede · a ler o que está salvo no celular');
    else fio('ruim', e.message);
    if (e.status === 401) aviso('A chave não abriu o cofre', 'Ela pode ter expirado. Em Ajustes, toque em "Trocar a chave".');
    return false;
  }
}

// Quando a mesma rodada tem dois arquivos (limpo e marcado), pergunta ao cofre
// qual foi editado por último. Só volta a perguntar se o arquivo mudou.
async function atualizarDatas() {
  if (!st.datas.size) { const g = await Banco.get('meta', 'arvore'); if (g && g.datas) st.datas = new Map(g.datas); }
  await Promise.all(capitulos().flatMap((c) => c.empatados).map(async (rel) => {
    const sha = st.arvore.get(rel);
    const d = st.datas.get(rel);
    if (d && d.sha === sha) return;
    try {
      const [h] = await st.cofre.historico(rel, 1);
      if (h && h.quando) st.datas.set(rel, { sha, quando: Date.parse(h.quando) });
    } catch { /* fica a regra do marcado */ }
  }));
}

async function lerArquivo(rel) {
  const pend = await Banco.get('pendentes', rel);
  if (pend) return { rel, texto: pend.texto, sha: pend.baseSha, pendente: true };
  const sha = st.arvore.get(rel);
  const c = await Banco.get('arquivos', rel);
  if (c && (c.sha === sha || !sha)) return c;
  if (!sha) throw new Error('Este arquivo não está no cofre.');
  const texto = await st.cofre.texto(sha);
  const r = { rel, sha, texto };
  await Banco.put('arquivos', rel, r);
  return r;
}

// Em segundo plano, guarda no celular os capítulos que ainda não tem (para ler sem rede).
let trazendo = false;
async function trazerTudo() {
  if (trazendo || !navigator.onLine) return;
  trazendo = true;
  try {
    // Primeiro os textos atuais; as versões anteriores só vêm se ela as abrir.
    const caps = capitulos();
    const anteriores = new Set(caps.flatMap((c) => c.anteriores));
    const atuais = new Set(caps.flatMap((c) => c.textos));
    const fila = [...st.arvore].filter(([rel]) => /\.md$/i.test(rel) && !anteriores.has(rel) && !/\/_/.test(rel))
      .sort((a, b) => atuais.has(b[0]) - atuais.has(a[0]));
    for (const [rel, sha] of fila) {
      const c = await Banco.get('arquivos', rel);
      if (c && c.sha === sha) continue;
      if (await Banco.get('pendentes', rel)) continue;
      try { await Banco.put('arquivos', rel, { rel, sha, texto: await st.cofre.texto(sha) }); } catch (e) { if (semRede(e)) break; }
    }
  } finally { trazendo = false; }
  await lembrarFotos();
  if (!$('tela-livro').hidden) desenharLivro();
}

/* ---------- gravar: primeiro no celular, depois no cofre ---------- */

async function guardarNoCelular(rel, texto) {
  const atual = await Banco.get('pendentes', rel);
  if (atual) { atual.texto = texto; atual.quando = Date.now(); await Banco.put('pendentes', rel, atual); }
  else {
    const base = await Banco.get('arquivos', rel);
    await Banco.put('pendentes', rel, { rel, texto, quando: Date.now(), baseSha: base ? base.sha : null, baseTexto: base ? base.texto : null });
  }
  agendarEnvio();
}

let envioTimer = null, enviando = false, deNovo = false;
function agendarEnvio(ms = 2500) { clearTimeout(envioTimer); envioTimer = setTimeout(enviarPendentes, ms); }

async function enviarPendentes() {
  if (enviando) { deNovo = true; return; }
  enviando = true;
  try {
    const lista = await Banco.todos('pendentes');
    if (!lista.length) { marcar('', 'atado'); return; }
    marcar('sujo', 'atando…');
    for (const p of lista) await enviarUm(p);
    marcar('', 'atado');
    fio('bom', 'atado ao cofre');
  } catch (e) {
    if (semRede(e)) { marcar('longe', 'no celular'); fio('espera', 'sem rede · o texto está salvo no celular e segue quando a rede voltar'); }
    else { marcar('erro', 'o fio partiu'); fio('ruim', e.message); agendarEnvio(30000); }
  } finally {
    enviando = false;
    if (deNovo) { deNovo = false; agendarEnvio(500); }
    desenharMarcasPendentes();
  }
}

function rotulo(rel) {
  const n = nomeDe(rel);
  if (st.arq && st.arq.rel === rel && st.cena >= 0 && st.arq.cap.cenas[st.cena]) return `${n} · ${st.arq.cap.cenas[st.cena].titulo}`;
  return n;
}

async function enviarUm(p) {
  if (p.tipo === 'pacote') return enviarPacote(p);
  const rel = p.rel;
  const msg = `Tear (celular): ${rotulo(rel)}`;
  try {
    const r = await st.cofre.gravarArquivo(rel, p.texto, p.baseSha, msg);
    await concluir(p, r.sha, p.texto);
  } catch (e) {
    if (e.status !== 409 && e.status !== 422) throw e;
    // O cofre mudou desde que o celular leu este arquivo (o computador gravou).
    const remoto = await st.cofre.lerArquivo(rel);
    const junto = p.baseTexto != null ? Cofre.mesclarCenas(M, p.baseTexto, p.texto, remoto.texto) : (remoto.texto === p.texto ? p.texto : null);
    if (junto !== null) {
      const r = await st.cofre.gravarArquivo(rel, junto, remoto.sha, msg + ' (juntado com o computador)');
      await concluir(p, r.sha, junto);
    } else {
      const ext = rel.match(/\.[^.\/]+$/)[0];
      const copia = rel.slice(0, -ext.length) + ` (versão do computador ${carimbo()})` + ext;
      await st.cofre.gravarArquivo(copia, remoto.texto, null, `Tear (celular): guarda a versão do computador de ${nomeDe(rel)}`);
      const r = await st.cofre.gravarArquivo(rel, p.texto, remoto.sha, msg);
      await concluir(p, r.sha, p.texto);
      aviso('Duas versões da mesma cena', `O computador também mexeu nesta cena. O seu texto ficou no capítulo, e o do computador foi salvo ao lado como "${nomeDe(copia)}". Nada se perdeu.`);
    }
  }
}

async function concluir(p, sha, texto) {
  const rel = p.rel;
  await Banco.put('arquivos', rel, { rel, sha, texto });
  st.arvore.set(rel, sha);
  st.datas.set(rel, { sha, quando: p.quando });
  const agora = await Banco.get('pendentes', rel);
  if (agora && agora.quando !== p.quando) {
    // Escreveu-se mais enquanto enviava: a nova edição passa a partir do que foi gravado.
    const novo = texto === p.texto ? agora.texto : (Cofre.mesclarCenas(M, p.texto, agora.texto, texto) ?? agora.texto);
    await Banco.put('pendentes', rel, { ...agora, texto: novo, baseSha: sha, baseTexto: texto });
    if (novo !== agora.texto) recarregarSeAberto(rel, novo);
    agendarEnvio(300);
  } else {
    await Banco.del('pendentes', rel);
    if (texto !== p.texto) recarregarSeAberto(rel, texto);
  }
  if (st.arq && st.arq.rel === rel) st.arq.sha = sha;
}

// Se o texto do arquivo aberto mudou por fora (junção com o computador), redesenha sem perder a cena.
function recarregarSeAberto(rel, texto) {
  if (!st.arq || st.arq.rel !== rel) return;
  st.arq.texto = texto;
  st.arq.cap = M.parse(texto);
  if (!$('tela-cena').hidden) {
    const i = Math.min(st.cena, st.arq.cap.cenas.length - 1);
    const meio = valorEditor();
    const ed = editor();
    const cur = [ed.selectionStart || 0, ed.selectionEnd || 0];
    const rol = rolagens().map((e) => (e ? e.scrollTop : 0));
    abrirCena(i, { manterHistoria: true });
    editor().setSelectionRange(cur[0], cur[1]);
    rolagens().forEach((e, k) => { if (e) e.scrollTop = rol[k]; });
    if (valorEditor() !== meio) aviso('O computador também escreveu', 'Juntei o que o computador escreveu noutras cenas deste capítulo.');
  } else if (!$('tela-arquivo').hidden) desenharArquivo();
}

/* ---------- o fio de estado e os avisos ---------- */

function fio(tipo, texto) {
  for (const id of ['fio-livro', 'fio-arquivo', 'fio-nota']) {
    const e = $(id);
    e.innerHTML = '';
    const s = document.createElement('span');
    s.className = tipo;
    s.textContent = (tipo === 'bom' ? '⟡ ' : tipo === 'espera' ? '◌ ' : '✕ ') + texto;
    e.appendChild(s);
  }
}

function marcar(tipo, texto) {
  $('estado').className = 'estado' + (tipo ? ' ' + tipo : '');
  $('estado-texto').textContent = texto;
}

let avisoTimer = null;
function aviso(titulo, corpo, ms = 7000) {
  const a = $('aviso');
  a.innerHTML = '';
  const b = document.createElement('b'); b.textContent = titulo;
  a.append(b, document.createTextNode(corpo));
  a.hidden = false;
  clearTimeout(avisoTimer);
  avisoTimer = setTimeout(() => { a.hidden = true; }, ms);
  a.onclick = () => { a.hidden = true; };
}

/* ---------- navegação ---------- */

const TELAS = ['tela-entrar', 'tela-livro', 'tela-arquivo', 'tela-cena', 'tela-nota', 'tela-ajustes', 'tela-inspiracao'];
let telaAtual = null;
function mostrar(id, { volta = false } = {}) {
  for (const t of TELAS) $(t).hidden = t !== id;
  $(id).classList.toggle('volta', volta);
  telaAtual = id;
  guardarLugar();
}

/* ---------- onde ela estava ---------- */

// O celular pode fechar o Tear quando a Alexia vai a outro app. Por isso o Tear
// anota sempre onde ela está (capítulo, cena, cursor, rolagem e o texto ainda
// não enviado) e, ao abrir de novo, volta exatamente ali.
const rolagens = () => [$('folha'), $('leitura'), $('texto-cena'), $('texto-simples'), $('arquivo-corpo')];
function guardarLugar() {
  try {
    if (!st.arq || (telaAtual !== 'tela-cena' && telaAtual !== 'tela-arquivo')) { localStorage.removeItem(CHAVE_LUGAR); return; }
    const l = { rel: st.arq.rel, sha: st.arq.sha, anterior: !!st.arq.anterior, cena: null, quando: Date.now(), rolagem: rolagens().map((e) => (e ? e.scrollTop : 0)) };
    if (telaAtual === 'tela-cena' && !st.lendoTudo) {
      if (st.cena !== -1 && !st.arq.cap.cenas[st.cena]) return;
      l.cena = st.cena;
      l.lendo = !!st.lendo;
      l.cursor = [editor().selectionStart || 0, editor().selectionEnd || 0];
      l.texto = M.serialize(st.arq.cap);
    }
    localStorage.setItem(CHAVE_LUGAR, JSON.stringify(l));
  } catch { /* sem guarda: paciência */ }
}

async function voltarAoLugar() {
  let l = null;
  try { l = JSON.parse(localStorage.getItem(CHAVE_LUGAR) || 'null'); } catch { /* nada */ }
  if (!l || !l.rel || Date.now() - (l.quando || 0) > 14 * 864e5) return false;
  // Estava num texto que entretanto ganhou uma rodada nova: volta na nova, na mesma cena.
  if (!l.anterior && !(await Banco.get('pendentes', l.rel))) {
    const nova = versaoAtualDe(l.rel);
    if (nova && nova !== l.rel) {
      if (await abrirArquivo(nova)) { avisarNova(nova); irParaTitulo(tituloGuardado(l)); return true; }
      return false;
    }
  }
  let r;
  try { r = await lerArquivo(l.rel); } catch { return false; }
  let texto = r.texto;
  // o que ela escreveu nos últimos instantes, se o celular fechou antes de guardar
  if (l.texto && l.texto !== r.texto && l.sha === r.sha) { texto = l.texto; await guardarNoCelular(l.rel, texto); }
  st.arq = { rel: l.rel, sha: r.sha, texto, cap: M.parse(texto), anterior: !!l.anterior };
  history.pushState({ id: 'tela-arquivo' }, '');
  desenharArquivo();
  mostrar('tela-arquivo');
  if (l.cena !== null && l.cena !== undefined) {
    const min = temAbertura(st.arq.cap) ? -1 : 0;
    const i = Math.max(min, Math.min(l.cena, st.arq.cap.cenas.length - 1));
    if (i >= -1 && (i === -1 || st.arq.cap.cenas[i])) {
      irCena(i);
      if (l.lendo) usarLeitura(true);
      if (l.cursor) editor().setSelectionRange(l.cursor[0], l.cursor[1]);
    }
  }
  const voltarRolagem = () => rolagens().forEach((e, k) => { if (e && l.rolagem && l.rolagem[k]) e.scrollTop = l.rolagem[k]; });
  voltarRolagem();
  requestAnimationFrame(() => { voltarRolagem(); guardarLugar(); });
  return true;
}
function ir(id, desenhar) {
  history.pushState({ id }, '');
  desenhar();
  mostrar(id);
}
window.addEventListener('popstate', async () => {
  // voltar: da cena para o arquivo, do arquivo/nota/ajustes para o livro
  if (telaAtual === 'tela-cena') { await sairDaCena(); if (st.lendoTudo || !st.arq) { st.lendoTudo = false; } desenharArquivo(); mostrar('tela-arquivo', { volta: true }); }
  else if (telaAtual === 'tela-nota' && st.nota && st.nota.editando) { await gravarNota(); desenharLivro(); mostrar('tela-livro', { volta: true }); }
  else if (telaAtual !== 'tela-livro' && telaAtual !== 'tela-entrar') { desenharLivro(); mostrar('tela-livro', { volta: true }); }
});
document.addEventListener('click', (e) => { if (e.target.closest('[data-voltar]')) history.back(); });

/* ---------- o livro ---------- */

const ABAS = {
  fichas: ['01 - Personagens'],
  mundo: ['02 - Mundo', '03 - Enredo', '04 - Notas de Continuidade', 'Tear'],
  caderno: ['Caderno'],
  rascunhos: ['Rascunhos'],
};

function el(tag, props = {}, ...filhos) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') n.className = v; else if (k.startsWith('on')) n[k] = v; else n.setAttribute(k, v);
  }
  for (const f of filhos.flat()) if (f !== null && f !== undefined && f !== false) n.append(f.nodeType ? f : document.createTextNode(String(f)));
  return n;
}
const SETA = () => { const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('class', 'seta'); s.innerHTML = '<path d="M9 5l7 7-7 7"/>'; return s; };
const NO = () => { const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); s.setAttribute('viewBox', '0 0 20 28'); s.setAttribute('class', 'no'); s.innerHTML = '<path d="M10 14 C 16 10, 16 3, 10 3 C 4 3, 4 10, 10 14 C 16 18, 16 25, 10 25 C 4 25, 4 18, 10 14"/>'; return s; };

let pendentesCache = new Set();
async function desenharMarcasPendentes() {
  pendentesCache = new Set((await Banco.todos('pendentes')).map((p) => p.rel));
  document.querySelectorAll('[data-rel]').forEach((n) => n.classList.toggle('pendente', pendentesCache.has(n.dataset.rel) || [...pendentesCache].some((r) => r.startsWith(n.dataset.rel + '/'))));
}

function capitulos() {
  const pastas = new Map();
  for (const rel of st.arvore.keys()) {
    const p = rel.split('/');
    if (p[0] !== 'Capítulos' || p.length !== 3 || !/\.md$/i.test(p[2])) continue;
    if (/^[._]/.test(p[1])) continue;
    if (!pastas.has(p[1])) pastas.set(p[1], []);
    pastas.get(p[1]).push(rel);
  }
  return [...pastas].sort((a, b) => ordenar(a[0], b[0])).map(([pasta, arquivos]) => ({ pasta, ...M.separarVersoes(arquivos.sort(ordenar), quandoEditado), ...partesDoCapitulo(pasta) }));
}
const quandoEditado = (rel) => (st.datas.get(rel) || {}).quando || 0;
const capituloDe = (rel) => capitulos().find((c) => rel.startsWith('Capítulos/' + c.pasta + '/')) || null;

// O texto que hoje vale no lugar deste (null se não for de um capítulo).
function versaoAtualDe(rel) {
  const c = capituloDe(rel);
  return c ? M.versaoAtual(rel, [...c.textos, ...c.notas, ...c.anteriores], quandoEditado) : null;
}
function avisarNova(rel) { aviso('Abri a versão mais nova', nomeDe(rel), 5000); }
function irParaTitulo(titulo) {
  const i = titulo ? st.arq.cap.cenas.findIndex((c) => c.titulo === titulo) : -1;
  if (i >= 0) irCena(i);
}
function tituloGuardado(l) {
  if (!l.texto || !(l.cena >= 0)) return null;
  const c = M.parse(l.texto).cenas[l.cena];
  return c ? c.titulo : null;
}

// O título de uma nota: o primeiro "# " do texto, se já estiver no celular; senão o nome do arquivo.
async function tituloDaNota(rel) {
  const c = await Banco.get('arquivos', rel);
  const m = c && c.texto && /^#\s+(.+)$/m.exec(c.texto.replace(/^---[\s\S]*?\n---/, ''));
  return m ? m[1].trim() : nomeDe(rel);
}

async function palavrasDe(rel) {
  const c = await Banco.get('arquivos', rel);
  return c ? M.contarPalavras(c.texto) : null;
}

async function desenharLivro() {
  document.querySelectorAll('#abas button').forEach((b) => b.classList.toggle('ativa', b.dataset.aba === st.aba));
  const corpo = $('livro-corpo');
  const frag = document.createDocumentFragment();
  if (!st.arvore.size) {
    frag.append(el('div', { class: 'vazio-lista' }, NO(), st.ultimaArvore ? 'O cofre ainda está vazio. Ligue o cofre no Tear do computador para o livro chegar aqui.' : 'A abrir o cofre…'));
  } else if (st.aba === 'capitulos') {
    for (const c of capitulos()) {
      // Um texto só: o toque abre direto nele. As notas e as versões anteriores ficam dentro do capítulo.
      const lista = c.textos.length ? c.textos : [...c.notas, ...c.anteriores];
      const pal = (await Promise.all(lista.map(palavrasDe))).filter((n) => n !== null);
      const total = pal.reduce((s, n) => s + n, 0);
      const sub = [lista.length > 1 ? `${lista.length} arquivos` : null, pal.length ? palavras(total) : null].filter(Boolean).join(' · ');
      const rel = 'Capítulos/' + c.pasta;
      const botao = el('button', { class: 'meada', 'data-rel': rel, onclick: () => {
        if (lista.length === 1) abrirArquivo(lista[0]);
        else { st.abertos.has(c.pasta) ? st.abertos.delete(c.pasta) : st.abertos.add(c.pasta); desenharLivro(); }
      } },
      el('span', { class: 'num' }, c.num),
      el('span', { class: 'meio' }, el('div', { class: 'tit' }, c.titulo), el('div', { class: 'sub' }, sub, c.prov ? el('span', { class: 'prov' }, (sub ? ' · ' : '') + c.prov) : null)),
      SETA());
      frag.append(botao);
      if (st.abertos.has(c.pasta)) {
        for (const a of c.textos.length ? [...c.textos, ...c.notas] : lista) {
          const n = await palavrasDe(a);
          frag.append(el('button', { class: 'cena-item', 'data-rel': a, onclick: () => abrirArquivo(a) },
            el('span', { class: 'num' }, '❧'),
            el('span', { class: 'meio' }, el('div', { class: 'tit' }, nomeDe(a)), n !== null ? el('div', { class: 'pal' }, palavras(n)) : null)));
        }
      }
    }
  } else {
    if (st.aba === 'caderno') await desenharGaleria(frag);
    const pastas = ABAS[st.aba];
    for (const pasta of pastas) {
      let itens = [...st.arvore.keys()].filter((r) => r.startsWith(pasta + '/') && /\.md$/i.test(r) && !/\/_/.test(r)).sort(ordenar);
      if (pasta === 'Caderno') itens = itens.reverse(); // as sementes mais novas primeiro
      if (!itens.length) continue;
      if (pastas.length > 1) frag.append(el('div', { class: 'grupo' }, pasta.replace(/^\d+ - /, '')));
      let sub = null;
      for (const r of itens) {
        const partes = r.split('/');
        const s = partes.slice(1, -1).join(' · ');
        if (s && s !== sub) { frag.append(el('div', { class: 'grupo' }, s)); sub = s; }
        frag.append(el('button', { class: 'meada nota-item', 'data-rel': r, onclick: () => abrirNota(r) },
          el('span', { class: 'num' }, '✦'), el('span', { class: 'meio' }, el('div', { class: 'tit' }, await tituloDaNota(r))), SETA()));
      }
    }
    if (!frag.childNodes.length) frag.append(el('div', { class: 'vazio-lista' }, NO(), 'Nada aqui ainda.'));
  }
  corpo.replaceChildren(frag);
  desenharMarcasPendentes();
}

$('abas').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-aba]');
  if (!b) return;
  st.aba = b.dataset.aba;
  $('livro-corpo').scrollTop = 0;
  desenharLivro();
});

/* ---------- um arquivo: as cenas ---------- */

function temAbertura(cap) {
  if (!cap.cenas.length) return true;
  return cap.preambulo.replace(/^---[\s\S]*?\n---\s*/, '').replace(/^# .*$/m, '').trim() !== '';
}

function ehAnterior(rel) { const c = capituloDe(rel); return !!c && c.anteriores.includes(rel); }

async function abrirArquivo(rel) {
  try {
    const r = await lerArquivo(rel);
    st.arq = { rel, sha: r.sha, texto: r.texto, cap: M.parse(r.texto), anterior: ehAnterior(rel) };
    ir('tela-arquivo', desenharArquivo);
    $('arquivo-corpo').scrollTop = 0;
    return true;
  } catch (e) {
    aviso('Não consegui abrir', semRede(e) ? 'Este capítulo ainda não foi salvo no celular e não há rede.' : e.message);
    return false;
  }
}

// Passa a outro arquivo do mesmo capítulo sem empilhar mais uma tela.
async function trocarArquivo(rel) {
  try {
    const r = await lerArquivo(rel);
    st.arq = { rel, sha: r.sha, texto: r.texto, cap: M.parse(r.texto), anterior: ehAnterior(rel) };
    desenharArquivo();
    $('arquivo-corpo').scrollTop = 0;
    guardarLugar();
    return true;
  } catch (e) {
    aviso('Não consegui abrir', semRede(e) ? 'Esta versão ainda não foi salva no celular e não há rede.' : e.message);
    return false;
  }
}

function desenharArquivo() {
  const { rel, cap } = st.arq;
  const partes = rel.split('/');
  $('arquivo-sobrancelha').textContent = partes.length > 2 ? partesDoCapitulo(partes[1]).num !== '·' ? 'Capítulo ' + partesDoCapitulo(partes[1]).num : partes[1] : partes[0];
  $('arquivo-titulo').textContent = M.tituloDoCapitulo(cap) || nomeDe(rel);
  const frag = document.createDocumentFragment();
  const item = (i, num, titulo, texto) => el('button', { class: 'cena-item', onclick: () => irCena(i) },
    el('span', { class: 'num' }, num),
    el('span', { class: 'meio' }, el('div', { class: 'tit' }, titulo), el('div', { class: 'trecho' }, limpo(texto).slice(0, 180) || '— vazia —'), el('div', { class: 'pal' }, palavras(M.contarPalavras(texto)))));
  const c = capituloDe(rel);
  const varias = c && [...c.textos, ...c.notas, ...c.anteriores].length > 1;
  if (varias) frag.append(el('div', { class: 'qual-versao' }, nomeDe(rel)));
  const nova = st.arq.anterior ? versaoAtualDe(rel) : null;
  if (nova && nova !== rel) frag.append(el('button', { class: 'versao-antiga', onclick: () => trocarArquivo(nova) }, 'Esta é uma versão anterior.', el('b', {}, 'Abrir a mais nova')));
  if (temAbertura(cap)) frag.append(item(-1, '✦', cap.cenas.length ? 'Abertura' : 'Texto', cap.preambulo.replace(/^# .*$/m, '')));
  cap.cenas.forEach((c, i) => frag.append(item(i, M.romano(i + 1), c.titulo || 'Sem título', c.texto)));
  const total = cap.cenas.reduce((s, c) => s + M.contarPalavras(c.texto), 0) + (cap.cenas.length ? 0 : M.contarPalavras(cap.preambulo));
  frag.append(el('div', { class: 'total-capitulo' }, `${cap.cenas.length} ${cap.cenas.length === 1 ? 'cena' : 'cenas'} · ${palavras(total)}`));
  frag.append(el('button', { class: 'btn-nova-cena', onclick: novaCena }, '+ nova cena'));
  if (varias) {
    const grupo = (titulo, lista) => {
      const outros = lista.filter((r) => r !== rel);
      if (!outros.length) return;
      frag.append(el('details', { class: 'outros-arquivos' }, el('summary', {}, `${titulo} · ${outros.length}`),
        outros.map((r) => el('button', { class: 'cena-item', 'data-rel': r, onclick: () => trocarArquivo(r) }, el('span', { class: 'num' }, '❧'), el('span', { class: 'meio' }, el('div', { class: 'tit' }, nomeDe(r)))))));
    };
    grupo('Outros textos', c.textos);
    grupo('Notas do capítulo', c.notas);
    grupo('Versões anteriores', [...c.anteriores].reverse());
  }
  $('arquivo-corpo').replaceChildren(frag);
}

async function novaCena() {
  const cap = st.arq.cap;
  if (cap.cenas.length) {
    const ult = cap.cenas[cap.cenas.length - 1];
    ult.texto = M.normalizarFimDeCena(ult.texto);
    if (!ult.texto.endsWith('\n\n')) ult.texto += '\n';
  } else if (cap.preambulo && !cap.preambulo.endsWith('\n')) cap.preambulo += '\n';
  cap.cenas.push({ titulo: M.romano(cap.cenas.length + 1), texto: '\n' });
  await gravarArquivoAberto();
  irCena(cap.cenas.length - 1);
}

$('btn-ler-tudo').onclick = () => { st.lendoTudo = true; history.pushState({ id: 'tela-cena' }, ''); abrirLeituraTudo(); mostrar('tela-cena'); };

/* ---------- a cena ---------- */

// Como no Tear do computador: o espaço em branco à volta da cena fica fora da folha.
function dividir(texto) {
  const cabeca = texto.match(/^\s*/)[0];
  if (cabeca.length === texto.length) return { cabeca: texto, meio: '', cauda: '' };
  const cauda = texto.match(/\s*$/)[0];
  return { cabeca, meio: texto.slice(cabeca.length, texto.length - cauda.length), cauda };
}
function fixarMoldura(i) {
  const texto = i === -1 ? st.arq.cap.preambulo : st.arq.cap.cenas[i].texto;
  const d = dividir(texto);
  // na abertura, propriedades do Obsidian e o "# Título" ficam fora da folha
  if (i === -1) {
    const fm = /^(---[\s\S]*?\n---[ \t]*\r?\n)?\s*(# [^\n]*\r?\n)?\s*/.exec(d.meio);
    if (fm && fm[0]) { d.cabeca += fm[0]; d.meio = d.meio.slice(fm[0].length); }
  }
  if (d.meio === '' && i >= 0) st.moldura = { cabeca: '\n', cauda: '\n', vazio: d.cabeca, meio: '' };
  else {
    let cauda = d.cauda;
    if (i >= 0 && i < st.arq.cap.cenas.length - 1 && !cauda.endsWith('\n')) cauda += '\n';
    st.moldura = { cabeca: d.cabeca, cauda, vazio: d.cabeca + d.cauda, meio: d.meio };
  }
}

const usaFolha = () => st.pref.editor === 'folha' && window.Folha;
const editor = () => (usaFolha() ? $('texto-cena') : $('texto-simples'));
const valorEditor = () => editor().value;

function irCena(i) {
  history.pushState({ id: 'tela-cena' }, '');
  st.lendoTudo = false;
  abrirCena(i);
  mostrar('tela-cena');
}

function abrirCena(i, { manterHistoria = false } = {}) {
  st.cena = i;
  const cap = st.arq.cap;
  const titulo = $('titulo-cena');
  titulo.value = i === -1 ? (cap.cenas.length ? 'Abertura' : M.tituloDoCapitulo(cap) || 'Texto') : cap.cenas[i].titulo;
  titulo.disabled = i === -1;
  $('cena-sobrancelha').textContent = (M.tituloDoCapitulo(cap) || nomeDe(st.arq.rel)) + (i >= 0 ? ' · ' + M.romano(i + 1) : '');
  fixarMoldura(i);
  $('texto-cena').hidden = !usaFolha();
  $('texto-simples').hidden = !!usaFolha();
  const ed = editor();
  ed.value = st.moldura.meio;
  if (!manterHistoria) { ed.scrollTop = 0; }
  aplicarTema();
  desenharEntreCenas();
  usarLeitura(st.lendo);
  marcar('', 'atado');
  Banco.get('pendentes', st.arq.rel).then((p) => { if (p) marcar('longe', 'no celular'); });
}

function abrirLeituraTudo() {
  const cap = st.arq.cap;
  $('titulo-cena').value = M.tituloDoCapitulo(cap) || nomeDe(st.arq.rel);
  $('titulo-cena').disabled = true;
  $('cena-sobrancelha').textContent = 'ler o capítulo';
  const l = $('leitura');
  const partes = [];
  if (temAbertura(cap)) partes.push(M.paraHtml(cap.preambulo.replace(/^---[\s\S]*?\n---\s*/, '').replace(/^# .*$/m, '')));
  cap.cenas.forEach((c, i) => partes.push(`<h3 class="cena-leitura">${M.romano(i + 1)}${c.titulo && c.titulo !== M.romano(i + 1) ? ' · ' + c.titulo.replace(/</g, '&lt;') : ''}</h3>` + M.paraHtml(c.texto)));
  l.innerHTML = partes.join('\n');
  l.querySelectorAll('.cor').forEach((e) => { e.style.color = e.dataset.cor; });
  $('texto-cena').hidden = true; $('texto-simples').hidden = true; l.hidden = false;
  $('entre-cenas').replaceChildren();
  document.body.classList.add('lendo');
  $('ferramentas').hidden = true;
  aplicarTema();
  l.scrollTop = 0;
}

function desenharEntreCenas() {
  const n = st.arq.cap.cenas.length;
  const nav = $('entre-cenas');
  nav.replaceChildren();
  const min = temAbertura(st.arq.cap) ? -1 : 0;
  const ir_ = async (j) => { await gravarAgora(); abrirCena(j); };
  nav.append(st.cena > min ? el('button', { onclick: () => ir_(st.cena - 1) }, '‹ ' + (st.cena - 1 === -1 ? 'Abertura' : M.romano(st.cena))) : el('span'));
  if (st.cena < n - 1) nav.append(el('button', { onclick: () => ir_(st.cena + 1) }, M.romano(st.cena + 2) + ' ›'));
}

function usarLeitura(v) {
  st.lendo = v;
  $('ferramentas').hidden = false;
  document.body.classList.toggle('lendo', v);
  document.querySelector('[data-f="ler"]').classList.toggle('ativo', v);
  const l = $('leitura');
  if (v) {
    l.innerHTML = M.paraHtml(valorEditor());
    l.querySelectorAll('.cor').forEach((e) => { e.style.color = e.dataset.cor; });
    l.hidden = false; $('texto-cena').hidden = true; $('texto-simples').hidden = true;
  } else {
    l.hidden = true;
    $('texto-cena').hidden = !usaFolha();
    $('texto-simples').hidden = !!usaFolha();
  }
  if (window.Folha) Folha.usarModo(v ? 'leitura' : 'escrita');
  aplicarTema();
}

function aplicarTema() {
  const f = $('folha');
  for (const t of ['noite', 'pergaminho', 'vela', 'papel']) f.classList.toggle('tema-' + t, st.pref.tema === t && t !== 'noite');
  f.style.setProperty('--folha-tamanho', st.pref.tamanho + 'px');
  f.style.setProperty('--folha-entrelinha', '1.7');
  if (!f.style.getPropertyValue('--folha-fundo') && st.pref.tema === 'noite') f.style.removeProperty('--folha-fundo');
}

// Cada letra: a cena volta ao capítulo; o capítulo fica no celular e segue para o cofre.
let gravarTimer = null;
function aoEscrever() {
  if (st.lendoTudo) return;
  const i = st.cena;
  const { cabeca, cauda, vazio } = st.moldura;
  const v = valorEditor();
  const novo = v === '' ? vazio : cabeca + v + cauda;
  if (i === -1) st.arq.cap.preambulo = novo; else st.arq.cap.cenas[i].texto = novo;
  marcar('sujo', 'por atar');
  clearTimeout(gravarTimer);
  gravarTimer = setTimeout(gravarArquivoAberto, 700);
}
async function gravarArquivoAberto() {
  clearTimeout(gravarTimer);
  if (!st.arq) return;
  const texto = M.serialize(st.arq.cap);
  if (texto === st.arq.texto) { marcar('', 'atado'); return; }
  st.arq.texto = texto;
  await guardarNoCelular(st.arq.rel, texto);
  marcar('longe', 'no celular');
}
async function gravarAgora() { if (gravarTimer) await gravarArquivoAberto(); }
async function sairDaCena() { await gravarAgora(); document.body.classList.remove('lendo'); $('ferramentas').hidden = false; agendarEnvio(300); }

$('texto-cena').addEventListener('input', aoEscrever);
$('texto-simples').addEventListener('input', aoEscrever);
$('titulo-cena').addEventListener('input', (e) => {
  if (st.cena < 0) return;
  st.arq.cap.cenas[st.cena].titulo = e.target.value.replace(/\n/g, ' ');
  marcar('sujo', 'por atar');
  clearTimeout(gravarTimer);
  gravarTimer = setTimeout(gravarArquivoAberto, 900);
});

function inserirNoSimples(antes, depois = '') {
  const t = $('texto-simples');
  const a = t.selectionStart, b = t.selectionEnd;
  t.setRangeText(antes + t.value.slice(a, b) + depois, a, b, 'end');
  t.dispatchEvent(new Event('input'));
  t.focus();
}

$('ferramentas').addEventListener('pointerdown', (e) => { if (e.target.closest('button')) e.preventDefault(); }); // não tira o foco da folha
$('ferramentas').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-f]');
  if (!b) return;
  const f = b.dataset.f;
  if (f === 'ler') { fecharPincel(); if (!st.lendoTudo) usarLeitura(!st.lendo); return; }
  if (st.lendo) return;
  if (f === 'pincel') { alternarPincel(); return; }
  if (usaFolha()) {
    const ed = $('texto-cena');
    ed.focus();
    if (f === 'b' || f === 'i') Folha.alternar(f);
    else if (f === 'travessao') document.execCommand('insertText', false, '—');
    else if (f === 'quebra') Folha.quebraDeCena();
    else if (f === 'desfazer') Folha.desfazer();
    else if (f === 'refazer') Folha.refazer();
  } else {
    const t = $('texto-simples');
    if (f === 'b') inserirNoSimples('**', '**');
    else if (f === 'i') inserirNoSimples('*', '*');
    else if (f === 'travessao') inserirNoSimples('—');
    else if (f === 'quebra') inserirNoSimples('\n\n* * *\n\n');
    else if (f === 'desfazer') { t.focus(); document.execCommand('undo'); }
    else if (f === 'refazer') { t.focus(); document.execCommand('redo'); }
  }
});
/* ---------- a gaveta do pincel: cor, marca-texto, sublinhado e estilo ---------- */

const MT_AMOSTRA = { ouro: '#cfa64e', sangue: '#d9534f', musgo: '#7fa37a', ardosia: '#5b9bd5', lilas: '#a27ae0' };
const ESTILOS_CEL = [['texto', 'Texto'], ['pensamento', 'Pensamento'], ['memoria', 'Memória da Diana'], ['fio', 'Pelo fio'], ['rito', 'Canto e rito'], ['carta', 'Carta'], ['inscricao', 'Inscrição'], ['epigrafe', 'Epígrafe'], ['centro', 'Centrado']];
let estadoFolha = {};

function fecharPincel() { $('gaveta-pincel').hidden = true; document.querySelector('[data-f="pincel"]').classList.remove('ativo'); }

// No texto simples não há folha: põe as etiquetas à volta da seleção.
function pincelNoSimples(tipo, v) {
  const P = window.Folha && Folha.paleta;
  if (!P || !v) return;
  if (tipo === 'cor') { const c = P.cores.find((x) => x[0] === v); if (c) inserirNoSimples(`<span class="cor-${c[0]}" style="color:${c[2]}">`, '</span>'); }
  else if (tipo === 'mt') inserirNoSimples(`<mark class="mt-${v}">`, '</mark>');
  else if (tipo === 'sub') inserirNoSimples(v === 'reto' ? '<u>' : `<u class="${v}">`, '</u>');
}

function usarPincel(tipo, v) {
  if (usaFolha()) {
    const ed = $('texto-cena');
    ed.focus({ preventScroll: true });
    if (tipo === 'estilo') Folha.estilo(v);
    else Folha.pintar(tipo, v);
  } else if (tipo !== 'estilo') pincelNoSimples(tipo, v);
  desenharPincel();
}

function desenharPincel() {
  const g = $('gaveta-pincel');
  if (g.hidden || !window.Folha) return;
  const P = Folha.paleta;
  const d = estadoFolha;
  g.replaceChildren();
  const titulo = (t) => el('h4', {}, t);
  const fila = (...filhos) => el('div', { class: 'fila' }, ...filhos);
  const bot = (cls, rotulo, fn, estilo) => {
    const b = el('button', { class: cls, 'aria-label': rotulo, title: rotulo });
    if (estilo) b.style.background = estilo;
    b.addEventListener('click', fn);
    return b;
  };
  g.append(
    titulo('Cor do texto'),
    fila(...P.cores.map(([v, nome, hex]) => bot('amostra' + (d.cor === v ? ' ativo' : ''), nome, () => usarPincel('cor', v), hex)), bot('amostra nada', 'Sem cor', () => usarPincel('cor', null))),
    titulo('Marca-texto'),
    fila(...P.marcaTexto.map(([v, nome]) => bot('amostra' + (d.mt === v ? ' ativo' : ''), nome, () => usarPincel('mt', v), MT_AMOSTRA[v])), bot('amostra nada', 'Sem marca-texto', () => usarPincel('mt', null))),
    titulo('Sublinhado'),
    fila(...P.sublinhados.map(([v, nome]) => { const b = bot('chip' + (d.sub === v ? ' ativo' : ''), nome, () => usarPincel('sub', v)); b.append(el('u', { class: v === 'reto' ? '' : v }, nome)); return b; }), (() => { const b = bot('chip', 'Sem sublinhado', () => usarPincel('sub', null)); b.textContent = 'Sem sublinhado'; return b; })()),
  );
  for (const b of g.querySelectorAll('.amostra.nada')) b.textContent = '⊘';
  if (usaFolha()) {
    g.append(titulo('Parágrafo'), fila(...ESTILOS_CEL.map(([v, nome]) => { const b = bot('chip' + (d.estilo === v ? ' ativo' : ''), nome, () => usarPincel('estilo', v)); b.textContent = nome; return b; })));
  }
}

function alternarPincel() {
  const g = $('gaveta-pincel');
  g.hidden = !g.hidden;
  document.querySelector('[data-f="pincel"]').classList.toggle('ativo', !g.hidden);
  desenharPincel();
}
$('gaveta-pincel').addEventListener('pointerdown', (e) => { if (e.target.closest('button')) e.preventDefault(); });

window.addEventListener('folha:estado', (e) => {
  const d = e.detail;
  estadoFolha = d;
  if (!$('gaveta-pincel').hidden) desenharPincel();
  document.querySelector('[data-f="b"]').classList.toggle('ativo', !!d.b);
  document.querySelector('[data-f="i"]').classList.toggle('ativo', !!d.i);
});

// Teclado aberto: esconde os botões de cena para não taparem o texto.
if (window.visualViewport) {
  visualViewport.addEventListener('resize', () => document.body.classList.toggle('teclado', visualViewport.height < window.innerHeight * 0.75));
}

/* ---------- notas (fichas, mundo, caderno, gaveta) ---------- */

async function abrirNota(rel) {
  try {
    const r = await lerArquivo(rel);
    st.nota = { rel, texto: r.texto, editando: false };
    ir('tela-nota', desenharNota);
    document.querySelector('#tela-nota .rolar').scrollTop = 0;
  } catch (e) {
    aviso('Não consegui abrir', semRede(e) ? 'Esta nota ainda não foi salva no celular e não há rede.' : e.message);
  }
}
function desenharNota() {
  const n = st.nota;
  const partes = n.rel.split('/');
  $('nota-sobrancelha').textContent = partes.slice(0, -1).join(' · ').replace(/\d+ - /g, '');
  const h = /^#\s+(.+)$/m.exec(n.texto.replace(/^---[\s\S]*?\n---/, ''));
  $('nota-titulo').textContent = h ? h[1].trim() : nomeDe(n.rel);
  const c = $('nota-corpo');
  const comMarcas = n.texto.replace(/!\[\[([^\]|]+\.(?:jpe?g|png|webp|gif|heic|avif))(?:\|[^\]]*)?\]\]/gi, (_, nome) => `\n\n\u27E6img:${encodeURIComponent(nome.trim())}\u27E7\n\n`);
  c.innerHTML = M.notaHtml(comMarcas).replace(/<p>\u27E6img:([^\u27E7]+)\u27E7<\/p>/g, (_, nome) => `<img class="embutida" alt="" data-nome="${nome}">`);
  c.querySelectorAll('.cor').forEach((e) => { e.style.color = e.dataset.cor; });
  c.querySelectorAll('img.embutida').forEach(async (img) => {
    const rel = acharImagem(decodeURIComponent(img.dataset.nome));
    if (rel) { const u = await urlDaImagem(rel); if (u) { img.src = u; img.onclick = () => verImagem(u); } }
  });
  c.hidden = n.editando;
  $('nota-edicao').hidden = !n.editando;
  $('btn-editar-nota').classList.toggle('ativo', n.editando);
}
async function gravarNota() {
  const n = st.nota;
  const v = $('nota-edicao').value;
  if (v !== n.texto) { n.texto = v; await guardarNoCelular(n.rel, v); }
}
$('btn-editar-nota').onclick = async () => {
  const n = st.nota;
  if (n.editando) { await gravarNota(); n.editando = false; }
  else { n.editando = true; $('nota-edicao').value = n.texto; }
  desenharNota();
  if (n.editando) $('nota-edicao').focus();
};
let notaTimer = null;
$('nota-edicao').addEventListener('input', () => { clearTimeout(notaTimer); notaTimer = setTimeout(gravarNota, 1500); });
document.addEventListener('click', (e) => {
  const a = e.target.closest('a.wiki');
  if (!a) return;
  e.preventDefault();
  const alvo = a.dataset.alvo.split('#')[0].trim().toLowerCase();
  const rel = [...st.arvore.keys()].find((r) => nomeDe(r).toLowerCase() === alvo);
  if (rel) abrirNota(rel); else aviso('Ligação sem nota', `Não achei "${a.dataset.alvo}" no cofre.`, 3500);
});

/* ---------- inspirações: fotos no Caderno ---------- */

const PASTA_IMAGENS = 'Caderno/imagens/';
const TIPO_IMAGEM = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', heic: 'image/heic', avif: 'image/avif' };
const urls = new Map();

function acharImagem(nome) {
  const alvo = nome.split('/').pop().toLowerCase();
  return [...st.arvore.keys()].find((r) => r.startsWith(PASTA_IMAGENS) && r.split('/').pop().toLowerCase() === alvo)
    || (fotosLocais.has(PASTA_IMAGENS + nome) ? PASTA_IMAGENS + nome : null);
}

// Fotos ainda a subir: já aparecem na galeria, lidas do próprio celular.
const fotosLocais = new Map();

async function urlDaImagem(rel) {
  if (urls.has(rel)) return urls.get(rel);
  let bytes = fotosLocais.get(rel) || null;
  if (!bytes) {
    const sha = st.arvore.get(rel);
    const c = await Banco.get('arquivos', rel);
    if (c && c.bytes && (c.sha === sha || !sha)) bytes = c.bytes;
    else if (sha) {
      try { bytes = await st.cofre.bytes(sha); await Banco.put('arquivos', rel, { rel, sha, bytes }); } catch { return null; }
    }
  }
  if (!bytes) return null;
  const ext = rel.split('.').pop().toLowerCase();
  const u = URL.createObjectURL(new Blob([bytes], { type: TIPO_IMAGEM[ext] || 'image/jpeg' }));
  urls.set(rel, u);
  return u;
}

function verImagem(u) {
  const v = el('div', { class: 'visor', onclick: () => v.remove() }, el('img', { src: u, alt: '' }));
  document.body.append(v);
}

let observador = null;
async function desenharGaleria(frag) {
  frag.append(el('button', { class: 'btn-inspiracao', onclick: () => ir('tela-inspiracao', abrirInspiracao) },
    (() => { const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); s.setAttribute('viewBox', '0 0 24 24'); s.innerHTML = '<rect x="3" y="5" width="18" height="15" rx="2"/><circle cx="9" cy="11" r="2"/><path d="m21 17-5-5-8 8"/><path d="M12 2v5M9.5 4.5h5"/>'; return s; })(),
    'Nova inspiração'));
  const imagens = [...new Set([...st.arvore.keys(), ...fotosLocais.keys()])].filter((r) => r.startsWith(PASTA_IMAGENS) && /\.(jpe?g|png|webp|gif|heic|avif)$/i.test(r)).sort(ordenar).reverse();
  if (!imagens.length) return;
  frag.append(el('div', { class: 'grupo' }, `inspirações · ${imagens.length}`));
  const g = el('div', { class: 'galeria' });
  if (observador) observador.disconnect();
  observador = new IntersectionObserver((entradas) => {
    for (const e of entradas) {
      if (!e.isIntersecting) continue;
      observador.unobserve(e.target);
      const img = e.target.querySelector('img');
      urlDaImagem(e.target.dataset.img).then((u) => { if (u) { img.src = u; img.onload = () => img.classList.add('pronta'); } });
    }
  }, { rootMargin: '200px' });
  for (const r of imagens) {
    const q = el('button', { class: 'quadro' + (fotosLocais.has(r) ? ' subindo' : ''), 'data-img': r, onclick: async () => {
      const nota = notaDaImagem(r);
      if (nota) abrirNota(nota); else { const u = await urlDaImagem(r); if (u) verImagem(u); }
    } }, el('img', { alt: '', loading: 'lazy' }));
    g.append(q);
    observador.observe(q);
  }
  frag.append(g);
}

const notasDasImagens = new Map();
function notaDaImagem(rel) { return notasDasImagens.get(rel.split('/').pop()) || null; }

// Reduz a foto (no máximo 2000 px, JPEG) para o cofre não pesar.
async function prepararFoto(arquivo) {
  try {
    const bmp = await createImageBitmap(arquivo, { imageOrientation: 'from-image' });
    const escala = Math.min(1, 2000 / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas');
    c.width = Math.round(bmp.width * escala); c.height = Math.round(bmp.height * escala);
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    const blob = await new Promise((ok) => c.toBlob(ok, 'image/jpeg', 0.86));
    return { bytes: new Uint8Array(await blob.arrayBuffer()), ext: 'jpg' };
  } catch {
    const ext = (arquivo.name.split('.').pop() || 'jpg').toLowerCase();
    return { bytes: new Uint8Array(await arquivo.arrayBuffer()), ext: TIPO_IMAGEM[ext] ? ext : 'jpg' };
  }
}

const insp = { fotos: [], pessoas: new Set() };
function abrirInspiracao() {
  insp.fotos = []; insp.pessoas = new Set();
  $('form-inspiracao').reset();
  $('fotos-previa').replaceChildren(); $('fotos-previa').hidden = true; $('fotos-vazio').hidden = false;
  const nomes = [...new Set([...st.arvore.keys()].filter((r) => /^01 - Personagens\/[^/]+\.md$/i.test(r)).map((r) => nomeDe(r).split(/[ ,–—-]/)[0]).filter((n) => n && !/^(elenco|índice|indice|personagens)$/i.test(n)))].sort(ordenar);
  $('inspiracao-pessoas').replaceChildren(...nomes.map((n) => el('button', { type: 'button', onclick: (e) => { insp.pessoas.has(n) ? insp.pessoas.delete(n) : insp.pessoas.add(n); e.target.classList.toggle('ativo'); } }, n)));
}
$('inspiracao-fotos').addEventListener('change', async (e) => {
  const novos = [...e.target.files];
  for (const f of novos) {
    const foto = await prepararFoto(f);
    insp.fotos.push(foto);
    const u = URL.createObjectURL(new Blob([foto.bytes], { type: 'image/jpeg' }));
    $('fotos-previa').append(el('img', { src: u, alt: '' }));
  }
  $('fotos-previa').hidden = !insp.fotos.length;
  $('fotos-vazio').hidden = !!insp.fotos.length;
  e.target.value = '';
});

function slug(s) {
  return s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\w\s-]/g, '').trim().replace(/\s+/g, '-').toLowerCase().slice(0, 60) || 'ideia';
}
const aspas = (v) => '"' + String(v).replace(/"/g, '\\"') + '"';

$('form-inspiracao').onsubmit = async (e) => {
  e.preventDefault();
  const titulo = $('inspiracao-titulo').value.trim() || (insp.fotos.length ? 'Inspiração do celular' : '');
  const texto = $('inspiracao-texto').value.trim();
  if (!insp.fotos.length && !texto && !titulo) { aviso('Falta a inspiração', 'Escolha uma foto ou escreva uma linha.', 3000); return; }
  const agora = new Date();
  const dia = agora.toISOString().slice(0, 10);
  const marca = agora.toISOString().replace(/[:.]/g, '-');
  const arquivos = [];
  const nomes = insp.fotos.map((f, i) => `bolso ${marca}${insp.fotos.length > 1 ? '-' + (i + 1) : ''}.${f.ext}`);
  insp.fotos.forEach((f, i) => arquivos.push({ caminho: PASTA_IMAGENS + nomes[i], bytes: f.bytes }));
  let nota = `Caderno/${dia} ${slug(titulo || texto)}.md`;
  for (let i = 2; st.arvore.has(nota); i++) nota = `Caderno/${dia} ${slug(titulo || texto)}-${i}.md`;
  const fm = ['---', `tipo: ${aspas(insp.fotos.length ? 'imagem' : 'ideia de cena')}`, `estado: "semente"`, `canon: "ideia"`];
  if (insp.pessoas.size) fm.push(`personagens: [${[...insp.pessoas].map(aspas).join(', ')}]`);
  if (nomes.length) fm.push(`imagem: ${aspas(nomes[0])}`);
  fm.push(`fonte: "tear de bolso"`, `criado: ${aspas(dia)}`, `tags: ["caderno", "nas-sombras-da-escuridao"]`, '---');
  const corpo = `${fm.join('\n')}\n\n# ${(titulo || 'Ideia sem título').replace(/\n/g, ' ')}\n\n${texto}\n` + (nomes.length ? '\n' + nomes.map((n) => `![[${n}]]`).join('\n') + '\n' : '');
  arquivos.push({ caminho: nota, texto: corpo });

  const chave = 'pacote:' + marca;
  for (const a of arquivos) if (a.bytes) fotosLocais.set(a.caminho, a.bytes);
  nomes.forEach((n) => notasDasImagens.set(n, nota));
  await Banco.put('pendentes', chave, { rel: chave, tipo: 'pacote', arquivos, mensagem: `Tear (celular): inspiração "${titulo || texto.slice(0, 40)}"`, quando: Date.now() });
  await Banco.put('arquivos', nota, { rel: nota, sha: null, texto: corpo });
  st.arvore.set(nota, st.arvore.get(nota) || null);
  history.back();
  aviso('Salva no Caderno', insp.fotos.length ? 'A foto está a subir para o cofre. Já aparece no Caderno.' : 'A ideia está a caminho do cofre.', 3500);
  agendarEnvio(200);
};

async function enviarPacote(p) {
  for (let tentativa = 0; ; tentativa++) {
    const arv = await st.cofre.arvore();
    try {
      const r = await st.cofre.commitar(arv.cabeca, p.arquivos, p.mensagem);
      st.arvore = arv.arquivos;
      for (const a of p.arquivos) {
        const sha = r.shas.get(Cofre.normalizar(a.caminho));
        st.arvore.set(a.caminho, sha);
        await Banco.put('arquivos', a.caminho, a.bytes ? { rel: a.caminho, sha, bytes: a.bytes } : { rel: a.caminho, sha, texto: a.texto });
        fotosLocais.delete(a.caminho);
      }
      await Banco.del('pendentes', p.rel);
      if (telaAtual === 'tela-livro' && st.aba === 'caderno') desenharLivro();
      return;
    } catch (e) {
      if (tentativa < 2 && (e.status === 422 || e.status === 409)) continue;
      throw e;
    }
  }
}

// Ao começar, as fotos que ficaram por subir voltam à galeria e o índice imagem → nota é refeito.
async function lembrarFotos() {
  for (const p of await Banco.todos('pendentes')) {
    if (p.tipo !== 'pacote') continue;
    for (const a of p.arquivos) if (a.bytes) fotosLocais.set(a.caminho, a.bytes);
  }
  for (const rel of st.arvore.keys()) {
    if (!/^Caderno\/[^/]+\.md$/i.test(rel)) continue;
    const c = await Banco.get('arquivos', rel);
    if (!c || !c.texto) continue;
    for (const m of c.texto.matchAll(/!\[\[([^\]|]+\.(?:jpe?g|png|webp|gif|heic|avif))/gi)) if (!notasDasImagens.has(m[1])) notasDasImagens.set(m[1], rel);
  }
}

/* ---------- ajustes ---------- */

function desenharAjustes() {
  const corpo = $('ajustes-corpo');
  const seg = (opcoes, atual, fn) => el('div', { class: 'seg' }, opcoes.map(([v, t]) => el('button', { class: v === atual ? 'ativo' : '', onclick: () => { fn(v); desenharAjustes(); } }, t)));
  const a = acesso() || {};
  corpo.replaceChildren(
    el('h3', {}, 'A folha'),
    el('div', { class: 'opcao' }, el('div', {}, 'Editor', el('small', {}, 'A folha formatada mostra negrito e itálico como no livro. O texto simples mostra as marcas (*itálico*) e serve se o teclado do celular se atrapalhar.')),
      seg([['folha', 'folha'], ['simples', 'simples']], st.pref.editor, (v) => gravarPref({ editor: v }))),
    el('div', { class: 'opcao' }, el('div', {}, 'Tamanho da letra'),
      seg([[16, 'A−'], [19, 'A'], [22, 'A+']], st.pref.tamanho, (v) => gravarPref({ tamanho: v }))),
    el('div', { class: 'temas' }, [['noite', '#0d0a11', 'noite'], ['pergaminho', '#efe6d2', 'pergaminho'], ['vela', '#26201b', 'vela'], ['papel', '#fbfaf7', 'papel']].map(([v, cor, nome]) =>
      el('button', { class: st.pref.tema === v ? 'ativo' : '', onclick: () => { gravarPref({ tema: v }); desenharAjustes(); } }, el('span', { class: 'amostra', style: `background:${cor}` }), nome))),
    el('h3', {}, 'O cofre'),
    el('div', { class: 'opcao' }, el('div', {}, a.repo || '—', el('small', {}, st.ultimaArvore ? 'última leitura: ' + st.ultimaArvore.toLocaleString('pt-BR') : 'ainda não lido'))),
    el('div', { class: 'opcao' }, el('div', {}, 'Sincronizar agora', el('small', {}, 'Traz o que o computador gravou e envia o que ficou no celular.')),
      el('button', { onclick: async (ev) => { ev.target.textContent = 'atando…'; await atualizarArvore(); await enviarPendentes(); trazerTudo(); ev.target.textContent = 'feito'; } }, 'atar')),
    el('div', { class: 'opcao' }, el('div', {}, 'Trocar a chave', el('small', {}, 'Quando a chave do GitHub expirar.')),
      el('button', { onclick: () => { history.back(); mostrarEntrar(); } }, 'trocar')),
    el('button', { class: 'sair', onclick: sair }, 'Desatar este celular'),
    el('p', { class: 'rodape' }, `Tear de bolso ${VERSAO} · o que se ata por escolha não se desfaz`),
  );
}
$('btn-ajustes').onclick = () => ir('tela-ajustes', desenharAjustes);

async function sair() {
  const pend = await Banco.todos('pendentes');
  if (pend.length && !confirm(`Há ${pend.length} arquivo(s) ainda não enviados ao cofre. Desatar mesmo assim apaga-os deste celular.`)) return;
  localStorage.removeItem(CHAVE_ACESSO);
  await Banco.limpar();
  location.reload();
}

/* ---------- entrar ---------- */

function mostrarEntrar() {
  const a = acesso();
  if (a && a.repo) $('entrar-repo').value = a.repo;
  $('entrar-erro').hidden = true;
  mostrar('tela-entrar');
}
$('form-entrar').onsubmit = async (e) => {
  e.preventDefault();
  const token = $('entrar-chave').value.trim();
  const repo = $('entrar-repo').value.trim().replace(/^https?:\/\/github\.com\//, '').replace(/\.git$|\/$/g, '');
  const botao = $('entrar-botao');
  botao.disabled = true; botao.textContent = 'a experimentar a chave…';
  try {
    const c = Cofre.criar({ token, repo });
    const t = await c.testar();
    localStorage.setItem(CHAVE_ACESSO, JSON.stringify({ token, repo, ramo: t.ramo }));
    $('entrar-chave').value = '';
    await comecar();
  } catch (err) {
    $('entrar-erro').hidden = false;
    $('entrar-erro').textContent = semRede(err) ? 'Sem rede. Ligue a internet e tente de novo.' : err.message;
  } finally { botao.disabled = false; botao.textContent = 'Atar ao cofre'; }
};

/* ---------- começar ---------- */

async function comecar() {
  const a = acesso();
  if (!a) { mostrarEntrar(); return; }
  st.cofre = Cofre.criar({ token: a.token, repo: a.repo, ramo: a.ramo || 'main' });
  history.replaceState({ id: 'tela-livro' }, '');
  const lugar = localStorage.getItem(CHAVE_LUGAR);
  mostrar('tela-livro');
  if (lugar) localStorage.setItem(CHAVE_LUGAR, lugar);
  desenharLivro();
  // volta para onde ela estava (com o que está guardado no celular, mesmo sem rede)
  let voltou = await voltarAoLugar();
  const antes = st.arq ? st.arq.sha : null;
  await atualizarArvore();
  if (!voltou) voltou = await voltarAoLugar();
  else if (st.arq) await conferirAberto(antes);
  await lembrarFotos();
  desenharLivro();
  enviarPendentes();
  trazerTudo();
}

// Ao voltar ao app (ou a rede voltar): traz o que o computador gravou.
async function aoVoltar() {
  if (!st.cofre) return;
  await enviarPendentes();
  const antes = st.arq && st.arvore.get(st.arq.rel);
  if (!(await atualizarArvore())) return;
  if (st.arq) await conferirAberto(antes);
  if (telaAtual === 'tela-livro') desenharLivro();
  trazerTudo();
}

// Se nasceu uma rodada nova do texto aberto, passa para ela, na mesma cena. Nunca o faz
// com texto por enviar, nem se ela abriu uma versão anterior de propósito.
async function passarParaNova() {
  if (st.arq.anterior || (telaAtual !== 'tela-cena' && telaAtual !== 'tela-arquivo')) return false;
  await gravarAgora();
  const rel = st.arq.rel;
  const nova = versaoAtualDe(rel);
  if (!nova || nova === rel || await Banco.get('pendentes', rel)) return false;
  const naCena = telaAtual === 'tela-cena' && !st.lendoTudo;
  const titulo = naCena && st.cena >= 0 ? st.arq.cap.cenas[st.cena].titulo : null;
  if (!(await trocarArquivo(nova))) return false;
  const i = titulo ? st.arq.cap.cenas.findIndex((c) => c.titulo === titulo) : -1;
  if (i >= 0) { abrirCena(i); guardarLugar(); }
  else if (telaAtual === 'tela-cena') history.back();
  avisarNova(nova);
  return true;
}

// Se o computador mudou o capítulo aberto, traz a mudança sem tirar a Alexia da cena.
async function conferirAberto(antes) {
  if (await passarParaNova()) return;
  const agora = st.arvore.get(st.arq.rel);
  const pend = await Banco.get('pendentes', st.arq.rel);
  if (agora && agora !== antes && !pend && agora !== st.arq.sha) {
    await gravarAgora();
    if (await Banco.get('pendentes', st.arq.rel)) return;
    const r = await lerArquivo(st.arq.rel);
    st.arq.sha = r.sha;
    recarregarSeAberto(st.arq.rel, r.texto);
    if (telaAtual === 'tela-cena') aviso('Atualizado', 'Este capítulo mudou no computador e já está aqui.', 3500);
  }
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') aoVoltar();
  else { guardarLugar(); gravarAgora(); enviarPendentes(); }
});
window.addEventListener('pagehide', guardarLugar);
window.addEventListener('online', aoVoltar);
setInterval(() => { if (document.visibilityState === 'visible' && telaAtual !== 'tela-cena') aoVoltar(); }, 90000);

// A portada dissolve-se e o Tear acorda.
window.addEventListener('DOMContentLoaded', () => {
  const p = $('portada');
  setTimeout(() => { p.classList.add('some'); setTimeout(() => p.remove(), 1100); }, 1300);
  comecar();
  if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
});
