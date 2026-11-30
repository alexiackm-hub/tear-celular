// O Cofre: o livro guardado num repositório privado do GitHub.
//
// O mesmo arquivo corre no Tear do computador (Node/Electron) e no Tear do
// celular (navegador). Fala só com a API REST do GitHub, com uma chave pessoal.
// Cada gravação é um commit, por isso o cofre guarda todas as versões do livro.
(function (root) {
  'use strict';

  const API = 'https://api.github.com';
  const emNode = typeof process !== 'undefined' && process.versions && process.versions.node && typeof window === 'undefined';

  /* ---------- bytes, base64 e o sha de um blob do git ---------- */

  function utf8(texto) { return new TextEncoder().encode(texto); }
  function deUtf8(bytes) { return new TextDecoder('utf-8').decode(bytes); }

  function base64(bytes) {
    if (emNode) return Buffer.from(bytes).toString('base64');
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(s);
  }
  function deBase64(b64) {
    const limpo = String(b64).replace(/\s+/g, '');
    if (emNode) return new Uint8Array(Buffer.from(limpo, 'base64'));
    const s = atob(limpo);
    const out = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
    return out;
  }

  // O git identifica cada arquivo por sha1("blob <tamanho>\0" + bytes).
  async function shaDosBytes(bytes) {
    const cab = utf8(`blob ${bytes.length}\0`);
    const tudo = new Uint8Array(cab.length + bytes.length);
    tudo.set(cab, 0);
    tudo.set(bytes, cab.length);
    if (emNode) return require('node:crypto').createHash('sha1').update(tudo).digest('hex');
    const h = new Uint8Array(await crypto.subtle.digest('SHA-1', tudo));
    return Array.from(h, (b) => b.toString(16).padStart(2, '0')).join('');
  }
  const shaDoTexto = (texto) => shaDosBytes(utf8(texto));

  // Caminhos sempre com "/" e em NFC, para o Windows, o celular e o git concordarem.
  const normalizar = (rel) => String(rel).replace(/\\/g, '/').normalize('NFC');

  /* ---------- o cliente ---------- */

  class ErroCofre extends Error {
    constructor(mensagem, status, corpo) { super(mensagem); this.status = status; this.corpo = corpo; }
  }

  function criar({ token, repo, ramo = 'main', buscar } = {}) {
    if (!token) throw new Error('Falta a chave do GitHub.');
    if (!/^[\w.-]+\/[\w.-]+$/.test(repo || '')) throw new Error('O cofre deve ser escrito como dona/nome, por exemplo alexiackm-hub/nas-sombras-cofre.');
    const f = buscar || ((...a) => fetch(...a));
    const caminhoApi = (rel) => normalizar(rel).split('/').map(encodeURIComponent).join('/');

    async function pedir(metodo, rota, corpo) {
      const r = await f(API + rota, {
        method: metodo,
        headers: {
          Authorization: 'Bearer ' + token,
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28',
          ...(corpo ? { 'Content-Type': 'application/json' } : {}),
        },
        body: corpo ? JSON.stringify(corpo) : undefined,
        cache: 'no-store',
      });
      const txt = await r.text();
      let dados = null;
      try { dados = txt ? JSON.parse(txt) : null; } catch { dados = txt; }
      if (!r.ok) {
        const msg = (dados && dados.message) || r.statusText || 'erro';
        throw new ErroCofre(traduzir(r.status, msg), r.status, dados);
      }
      return dados;
    }

    function traduzir(status, msg) {
      if (status === 401) return 'A chave do GitHub não foi aceita (pode ter expirado). Crie outra e cole-a de novo.';
      if (status === 403 && /rate limit/i.test(msg)) return 'O GitHub pediu uma pausa (muitos pedidos seguidos). Tento de novo daqui a pouco.';
      if (status === 403) return 'A chave não tem permissão para gravar neste cofre. Confira se marcou "Contents: Read and write".';
      if (status === 404) return 'Não encontrei o cofre ' + repo + '. Confira o nome e se a chave dá acesso a ele.';
      return `GitHub ${status}: ${msg}`;
    }

    // A ponta do ramo: o último commit e o mapa caminho → sha de todos os arquivos.
    async function arvore() {
      let ref;
      try {
        ref = await pedir('GET', `/repos/${repo}/git/ref/heads/${ramo}`);
      } catch (e) {
        if (e.status === 409 || e.status === 404) {
          // 409: repositório vazio. 404: ainda sem este ramo (ou sem acesso, que o testar() distingue).
          await pedir('GET', `/repos/${repo}`);
          return { cabeca: null, arquivos: new Map() };
        }
        throw e;
      }
      const cabeca = ref.object.sha;
      const commit = await pedir('GET', `/repos/${repo}/git/commits/${cabeca}`);
      const t = await pedir('GET', `/repos/${repo}/git/trees/${commit.tree.sha}?recursive=1`);
      if (t.truncated) throw new Error('O cofre ficou grande demais para ler de uma vez.');
      const arquivos = new Map();
      for (const it of t.tree) if (it.type === 'blob') arquivos.set(normalizar(it.path), it.sha);
      return { cabeca, arquivos };
    }

    async function bytes(sha) {
      const b = await pedir('GET', `/repos/${repo}/git/blobs/${sha}`);
      return deBase64(b.content);
    }
    const texto = async (sha) => deUtf8(await bytes(sha));

    // Primeiro commit de um repositório vazio (a API de árvores não aceita repositórios vazios).
    async function semear() {
      const r = await pedir('PUT', `/repos/${repo}/contents/LEIA-ME.md`, {
        message: 'Abre o cofre do livro',
        content: base64(utf8('# Cofre de Nas Sombras da Escuridão\n\nO texto do livro, sincronizado pelo Tear das Sombras (computador e celular). Cada gravação é um commit: o histórico guarda todas as versões.\n')),
        branch: ramo,
      });
      return r.commit.sha;
    }

    // Um commit com várias mudanças. Cada mudança: { caminho, texto } ou { caminho, bytes } ou { caminho, apagar: true }.
    // Devolve { cabeca, shas } ou lança ErroCofre 422/409 se o cofre andou entretanto.
    async function commitar(cabeca, mudancas, mensagem) {
      if (!mudancas.length) return { cabeca, shas: new Map() };
      if (!cabeca) cabeca = await semear();
      const base = await pedir('GET', `/repos/${repo}/git/commits/${cabeca}`);
      const shas = new Map();
      const tree = [];
      for (const m of mudancas) {
        const rel = normalizar(m.caminho);
        if (m.apagar) { tree.push({ path: rel, mode: '100644', type: 'blob', sha: null }); shas.set(rel, null); continue; }
        const b = m.bytes || utf8(m.texto);
        const blob = await pedir('POST', `/repos/${repo}/git/blobs`, { content: base64(b), encoding: 'base64' });
        tree.push({ path: rel, mode: '100644', type: 'blob', sha: blob.sha });
        shas.set(rel, blob.sha);
      }
      const novaArvore = await pedir('POST', `/repos/${repo}/git/trees`, { base_tree: base.tree.sha, tree });
      const commit = await pedir('POST', `/repos/${repo}/git/commits`, { message: mensagem, tree: novaArvore.sha, parents: [cabeca] });
      try {
        await pedir('PATCH', `/repos/${repo}/git/refs/heads/${ramo}`, { sha: commit.sha, force: false });
      } catch (e) {
        if (e.status === 422 && /not exist/i.test(e.message)) {
          await pedir('POST', `/repos/${repo}/git/refs`, { ref: `refs/heads/${ramo}`, sha: commit.sha });
        } else throw e;
      }
      return { cabeca: commit.sha, shas };
    }

    // Um arquivo só, pela API de conteúdos (é o que o celular usa ao gravar uma cena).
    async function lerArquivo(rel) {
      const d = await pedir('GET', `/repos/${repo}/contents/${caminhoApi(rel)}?ref=${encodeURIComponent(ramo)}`);
      const b = d.content ? deBase64(d.content) : await bytes(d.sha);
      return { texto: deUtf8(b), sha: d.sha };
    }
    async function gravarArquivo(rel, conteudo, shaAnterior, mensagem) {
      const d = await pedir('PUT', `/repos/${repo}/contents/${caminhoApi(rel)}`, {
        message: mensagem,
        content: base64(utf8(conteudo)),
        branch: ramo,
        ...(shaAnterior ? { sha: shaAnterior } : {}),
      });
      return { sha: d.content.sha, cabeca: d.commit.sha };
    }

    async function testar() {
      const r = await pedir('GET', `/repos/${repo}`);
      if (r.permissions && r.permissions.push === false) throw new ErroCofre('A chave só pode ler este cofre. Marque "Contents: Read and write" ao criá-la.', 403);
      return { nome: r.full_name, privado: r.private, ramo: r.default_branch || ramo };
    }

    async function historico(rel, quantos = 20) {
      const q = rel ? `&path=${encodeURIComponent(normalizar(rel))}` : '';
      const l = await pedir('GET', `/repos/${repo}/commits?sha=${encodeURIComponent(ramo)}&per_page=${quantos}${q}`);
      return l.map((c) => ({ sha: c.sha, mensagem: c.commit.message, quando: c.commit.author && c.commit.author.date }));
    }

    return { repo, ramo, arvore, bytes, texto, commitar, lerArquivo, gravarArquivo, testar, historico };
  }

  /* ---------- mesclar duas edições do mesmo capítulo, cena a cena ---------- */

  // base: o texto de quando os dois lados concordavam; local e remoto: as duas edições.
  // Se cada cena (e o preâmbulo) foi mexida só de um lado, junta as duas edições.
  // Devolve o texto mesclado, ou null se a mesma cena foi mudada nos dois lados.
  function mesclarCenas(M, base, local, remoto) {
    if (local === remoto) return local;
    if (base === local) return remoto;
    if (base === remoto) return local;
    const b = M.parse(base), l = M.parse(local), r = M.parse(remoto);
    const titulos = (c) => c.cenas.map((x) => x.titulo).join('\u0000');
    const escolher = (vb, vl, vr) => (vl === vb ? { ok: true, v: vr } : vr === vb || vr === vl ? { ok: true, v: vl } : { ok: false });

    let fora;
    if (titulos(b) === titulos(l) && titulos(b) === titulos(r)) {
      fora = { ...l, cenas: [] };
      const pre = escolher(b.preambulo, l.preambulo, r.preambulo);
      if (!pre.ok) return null;
      fora.preambulo = pre.v;
      for (let i = 0; i < b.cenas.length; i++) {
        const c = escolher(b.cenas[i].texto, l.cenas[i].texto, r.cenas[i].texto);
        if (!c.ok) return null;
        fora.cenas.push({ titulo: l.cenas[i].titulo, texto: c.v });
      }
    } else if (titulos(l) === titulos(b) && l.preambulo === b.preambulo && l.cenas.every((c, i) => c.texto === b.cenas[i].texto)) {
      return remoto;
    } else if (titulos(r) === titulos(b) && r.preambulo === b.preambulo && r.cenas.every((c, i) => c.texto === b.cenas[i].texto)) {
      return local;
    } else {
      return null;
    }
    return M.serialize(fora);
  }

  const api = { criar, mesclarCenas, shaDoTexto, shaDosBytes, normalizar, utf8, deUtf8, base64, deBase64, ErroCofre };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Cofre = api;
})(typeof window !== 'undefined' ? window : globalThis);
