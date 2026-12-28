// Leitura e escrita de capítulos em Markdown.
// Um capítulo é: um preâmbulo (frontmatter, "# Título", texto antes da primeira cena)
// seguido de cenas, cada uma aberta por uma linha "## Título da cena".
// parse() e serialize() são inversos exatos: abrir e salvar sem editar
// devolve o arquivo byte a byte.
(function (root) {
  'use strict';

  const CENA = /^## (.*)$/;

  function detectarEol(texto) {
    const crlf = (texto.match(/\r\n/g) || []).length;
    const lf = (texto.match(/\n/g) || []).length - crlf;
    return crlf > lf ? '\r\n' : '\n';
  }

  function parse(texto) {
    const bom = texto.charCodeAt(0) === 0xfeff ? '﻿' : '';
    if (bom) texto = texto.slice(1);
    const eol = detectarEol(texto);
    const misto = /\r\n/.test(texto) && /(^|[^\r])\n/.test(texto);
    const lf = texto.replace(/\r\n/g, '\n');
    const linhas = lf.split('\n');

    let preambulo = [];
    const cenas = [];
    let atual = null;
    let emFrontmatter = linhas[0] === '---';
    let emCodigo = false;

    linhas.forEach((linha, i) => {
      if (emFrontmatter && i > 0 && linha === '---') emFrontmatter = false;
      if (!emFrontmatter && /^(```|~~~)/.test(linha)) emCodigo = !emCodigo;
      const m = !emFrontmatter && !emCodigo ? CENA.exec(linha) : null;
      if (m) {
        atual = { titulo: m[1], linhas: [] };
        cenas.push(atual);
      } else if (atual) {
        atual.linhas.push(linha);
      } else {
        preambulo.push(linha);
      }
    });

    return {
      bom,
      eol,
      misto,
      preambulo: preambulo.join('\n'),
      cenas: cenas.map((c) => ({ titulo: c.titulo, texto: c.linhas.join('\n') })),
    };
  }

  function parseExato(texto) {
    const cap = parse(texto);
    const semBom = cap.bom ? texto.slice(1) : texto;
    cap.comecaPorCena = CENA.test(semBom.replace(/\r\n/g, '\n').split('\n')[0]);
    return cap;
  }

  function serializeExato(cap) {
    const partes = cap.comecaPorCena && cap.preambulo === '' ? [] : [cap.preambulo];
    for (const c of cap.cenas) partes.push('## ' + c.titulo + '\n' + c.texto);
    const lf = partes.join('\n');
    return cap.bom + (cap.eol === '\r\n' ? lf.replace(/\n/g, '\r\n') : lf);
  }

  const PALAVRA = /[\p{L}\p{N}]+(?:[-'’][\p{L}\p{N}]+)*/gu;
  function contarPalavras(texto) {
    // etiquetas (<u>, <p class="carta">, cores de rodada) e notas %%…%% não são palavras
    const m = texto.replace(/%%[\s\S]*?%%/g, ' ').replace(/<\/?[a-zA-Z][^<>\n]*>/g, ' ').match(PALAVRA);
    return m ? m.length : 0;
  }

  // Título do capítulo: primeira linha "# ..." do preâmbulo, se houver.
  function tituloDoCapitulo(cap) {
    const m = /^# (.+)$/m.exec(cap.preambulo);
    return m ? m[1].trim() : null;
  }

  // Garante que a cena termina com linha em branco antes da próxima "##".
  function normalizarFimDeCena(texto) {
    if (texto === '') return '\n';
    return texto.endsWith('\n') ? texto : texto + '\n';
  }

  const ROMANOS = [
    [1000, 'M'], [900, 'CM'], [500, 'D'], [400, 'CD'], [100, 'C'], [90, 'XC'],
    [50, 'L'], [40, 'XL'], [10, 'X'], [9, 'IX'], [5, 'V'], [4, 'IV'], [1, 'I'],
  ];
  function romano(n) {
    let s = '';
    for (const [v, r] of ROMANOS) while (n >= v) { s += r; n -= v; }
    return s;
  }

  // Markdown mínimo para o modo leitura: parágrafos, itálico, negrito, separadores.
  function escapar(s) {
    return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }
  // As cores que o Obsidian guarda como <span style="color:…"> passam para o modo leitura.
  function cores(s) {
    return s
      .replace(/&lt;span style=&quot;color:\s*(#[0-9a-fA-F]{3,8}|[a-z]+)\s*;?&quot;&gt;/g, '<span class="cor" data-cor="$1">')
      .replace(/&lt;span class=&quot;(cor[\w-]*)&quot; style=&quot;color:\s*(#[0-9a-fA-F]{3,8}|[a-z]+)\s*;?&quot;&gt;/g, '<span class="cor $1" data-cor="$2">')
      .replace(/&lt;\/span&gt;/g, '</span>');
  }
  // Etiquetas que a folha escreve (sublinhado, riscado, versalete) passam para o modo leitura.
  function etiquetas(s) {
    return s
      .replace(/&lt;(\/?)(u|s|del|mark)&gt;/g, '<$1$2>')
      .replace(/&lt;(u|mark|del|ins) class=&quot;([\w -]+)&quot;&gt;/g, '<$1 class="$2">')
      .replace(/&lt;\/ins&gt;/g, '</ins>')
      .replace(/&lt;span class=&quot;vs&quot;&gt;/g, '<span class="vs">')
      .replace(/~~(?!\s)(.+?)~~/g, '<s>$1</s>')
      .replace(/==(?!\s)(.+?)==/g, '<mark>$1</mark>');
  }
  function inline(s) {
    return etiquetas(cores(escapar(s).replace(/"/g, '&quot;')))
      .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
      .replace(/(^|[^*])\*(?!\s)(.+?)\*(?!\*)/g, '$1<em>$2</em>')
      .replace(/(^|\W)_(?!\s)(.+?)_(?=\W|$)/g, '$1<em>$2</em>');
  }
  function paraHtml(texto) {
    return texto
      .replace(/\r\n/g, '\n')
      .replace(/%%[\s\S]*?%%/g, '')
      .split(/\n{2,}/)
      .map((b) => b.trim())
      .filter(Boolean)
      .map((b) => {
        if (/^(\*\s*){1,3}$|^-{3,}$|^[✱⁂❦](\s*[✱⁂❦])*$/.test(b)) return '<hr>';
        const pc = /^<p class="([\w\- ]*)">([\s\S]*)<\/p>$/.exec(b);
        if (pc) return `<p class="${pc[1]}">` + inline(pc[2]).replace(/\n/g, '<br>') + '</p>';
        if (/^### /.test(b)) return '<h4>' + inline(b.slice(4)) + '</h4>';
        if (/^> /.test(b)) return '<blockquote>' + inline(b.replace(/^> ?/gm, '')) + '</blockquote>';
        return '<p>' + inline(b).replace(/\n/g, '<br>') + '</p>';
      })
      .join('\n');
  }

  // Markdown das notas do Obsidian (fichas, mundo, rascunhos): títulos, listas,
  // citações, [[ligações]] e os selos "confirmado pela Alexia" e "TRAVADA".
  function inlineNota(s) {
    return inline(s)
      .replace(/~~(.+?)~~/g, '<s>$1</s>')
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, '<a class="wiki" data-alvo="$1">$2</a>')
      .replace(/\[\[([^\]]+)\]\]/g, '<a class="wiki" data-alvo="$1">$1</a>')
      .replace(/\[([^\]]+)\]\((?:[^)]+)\)/g, '$1')
      .replace(/\((confirmad[oa] pela Alexia[^)]*)\)/gi, '<span class="selo">$1</span>')
      .replace(/\b(TRAVAD[OA]S?)\b/g, '<span class="travado">$1</span>');
  }
  function notaHtml(texto) {
    const linhas = texto.replace(/\r\n/g, '\n').replace(/^﻿?---\n[\s\S]*?\n---\n/, '').split('\n');
    const out = [];
    let par = [];
    let lista = null;
    const fecharPar = () => { if (par.length) { out.push('<p>' + inlineNota(par.join(' ')) + '</p>'); par = []; } };
    const fecharLista = () => { if (lista) { out.push(`</${lista}>`); lista = null; } };
    for (const l of linhas) {
      const h = /^(#{1,4})\s+(.*)$/.exec(l);
      const li = /^\s*(?:[-*+]|(\d+)[.)])\s+(.*)$/.exec(l);
      const img = /^\s*!\[\[([^\]|]+\.(?:jpe?g|png|webp|gif|avif))(?:\|[^\]]*)?\]\]\s*$/i.exec(l);
      if (img) {
        // Imagem do Obsidian sozinha na linha: o Tear do PC preenche o src com a imagem do Caderno.
        fecharPar(); fecharLista();
        out.push(`<img class="embutida" alt="" data-nome="${encodeURIComponent(img[1].trim())}">`);
      } else if (h) {
        fecharPar(); fecharLista();
        const n = Math.min(5, h[1].length + 1);
        out.push(`<h${n}>${inlineNota(h[2])}</h${n}>`);
      } else if (li) {
        fecharPar();
        const tipo = li[1] ? 'ol' : 'ul';
        if (lista !== tipo) { fecharLista(); out.push(`<${tipo}>`); lista = tipo; }
        out.push('<li>' + inlineNota(li[2]) + '</li>');
      } else if (/^>\s?/.test(l)) {
        fecharPar(); fecharLista();
        out.push('<blockquote>' + inlineNota(l.replace(/^>\s?/, '')) + '</blockquote>');
      } else if (/^\s*(-{3,}|\*{3,}|(\*\s){2,}\*)\s*$/.test(l)) {
        fecharPar(); fecharLista(); out.push('<hr>');
      } else if (!l.trim()) {
        fecharPar(); fecharLista();
      } else {
        fecharLista(); par.push(l.trim());
      }
    }
    fecharPar(); fecharLista();
    return out.join('\n');
  }

  /* ---------- a versão atual de um capítulo ---------- */

  const NOTA = /resumo|sugest|esbo[cç]o|an[áa]lise|o que aconteceu|^notas|cena n[ãa]o inclu|leitura comentada|^confer[êe]ncia|^pente fino/i;
  const COPIA = /\s*\(vers[ãa]o do (?:computador|cofre)[^)]*\)/i;
  const MARCA = /\brodada\s*0*(\d+)|(?:^|[\s(])v(\d+(?:\.\d+)*)/i;
  const EMPATE = 2 * 60 * 1000;

  // "Capítulo 03 — rodada 94 (marcado em mel).md" → a obra (o que vem antes da rodada) e a versão.
  function lerNome(nome) {
    const n = String(nome).split(/[\\/]/).pop().replace(/\.md$/i, '');
    const semCopia = n.replace(COPIA, '');
    const m = MARCA.exec(semCopia);
    const obra = (m ? semCopia.slice(0, m.index) : semCopia)
      .replace(/^Cap[íi]tulo\s+[\w-]+/i, '').replace(/^[\s\-–—(]+|[\s\-–—(]+$/g, '').toLowerCase();
    return {
      obra,
      copia: semCopia !== n,
      nota: NOTA.test(n),
      marcado: /marcado/i.test(n),
      versao: !m ? null : m[1] ? [1, Number(m[1])] : [0, ...m[2].split('.').map(Number)],
    };
  }
  function compararVersoes(a, b) {
    if (!a || !b) return (a ? 1 : 0) - (b ? 1 : 0);
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
      const d = (a[i] || 0) - (b[i] || 0);
      if (d) return d;
    }
    return 0;
  }

  // Separa os arquivos de um capítulo: os textos atuais (um por obra), as notas e as
  // versões anteriores. Vale a rodada mais alta; se a mesma rodada tem dois arquivos
  // (limpo e marcado), vale o editado por último e, sem diferença, o marcado.
  // quando(nome) devolve a hora da última edição, em milissegundos (0 se não se sabe).
  function separarVersoes(nomes, quando = () => 0) {
    const obras = new Map();
    const notas = [];
    const anteriores = [];
    for (const nome of nomes) {
      const l = lerNome(nome);
      if (l.copia) { anteriores.push(nome); continue; }
      if (l.nota) { notas.push(nome); continue; }
      if (!obras.has(l.obra)) obras.set(l.obra, []);
      obras.get(l.obra).push({ nome, ...l });
    }
    const textos = [];
    const empatados = [];
    for (const lista of obras.values()) {
      if (!lista.some((x) => x.versao)) { textos.push(...lista.map((x) => x.nome)); continue; }
      const maior = lista.reduce((m, x) => (compararVersoes(x.versao, m) > 0 ? x.versao : m), null);
      const topo = lista.filter((x) => compararVersoes(x.versao, maior) === 0);
      if (topo.length > 1) empatados.push(...topo.map((x) => x.nome));
      const atual = topo.reduce((a, b) => {
        const d = (quando(b.nome) || 0) - (quando(a.nome) || 0);
        if (Math.abs(d) > EMPATE) return d > 0 ? b : a;
        return b.marcado && !a.marcado ? b : a;
      });
      textos.push(atual.nome);
      anteriores.push(...lista.filter((x) => x !== atual).map((x) => x.nome));
    }
    return { textos, notas, anteriores, empatados };
  }

  // O texto que hoje vale no lugar deste (ele mesmo, se já é o atual; null se não há um só).
  function versaoAtual(nome, nomes, quando) {
    const { textos, anteriores } = separarVersoes(nomes, quando);
    if (!anteriores.includes(nome)) return nome;
    const obra = lerNome(nome).obra;
    const iguais = textos.filter((n) => lerNome(n).obra === obra);
    return iguais.length === 1 ? iguais[0] : null;
  }

  const api = {
    separarVersoes,
    versaoAtual,
    parse: parseExato,
    serialize: serializeExato,
    contarPalavras,
    tituloDoCapitulo,
    normalizarFimDeCena,
    romano,
    paraHtml,
    notaHtml,
    inlineNota,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Manuscrito = api;
})(typeof window !== 'undefined' ? window : globalThis);
