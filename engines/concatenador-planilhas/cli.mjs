#!/usr/bin/env node
// Concatenador de Planilhas — engine standalone Node.js.
// Recebe N planilhas com o MESMO layout e emenda tudo numa planilha só: o 1º
// bloco entra inteiro (título + cabeçalho + dados) e dos seguintes só as linhas
// de dados. Sem linhas em branco entre os blocos.
//   - Notas (NF-e) e genérico: ordem pela coluna "#", preservada como veio.
//   - CT-e (detectado pelo modelo da chave de acesso): a "#" recomeça em cada
//     página, então a ordem vem das datas de emissão, a "#" é renumerada e a
//     saída ganha "Arquivo de origem" e "# original".
//
// Protocolo stdout (cada linha = 1 evento JSON):
//   {"kind":"progress","value":<0..100>}
//   {"kind":"done","output":"<path>","arquivos":N,"linhas":N,"ordem":[...],"criterio":"...",
//    "avisos":[...],"tipo":"nfe"|"cte"|"generico","porArquivo":[{nome,linhas,tipo}]}
//   {"kind":"error","message":"<texto>"}

import { readFileSync } from "node:fs";
import path from "node:path";
import * as XLSX from "xlsx";
import * as cptable from "xlsx/dist/cpexcel.full.mjs";
import ExcelJS from "exceljs";

XLSX.set_cptable(cptable);

function emit(obj) {
  process.stdout.write(JSON.stringify(obj) + "\n");
}

function parseArgs(argv) {
  const out = { inputs: [], output: null };
  let mode = null;
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--input" || a === "--inputs") {
      mode = "input";
      continue;
    }
    if (a === "--output") {
      mode = "output";
      continue;
    }
    if (a.startsWith("--")) {
      mode = null;
      continue;
    }
    if (mode === "input") out.inputs.push(a);
    else if (mode === "output") {
      out.output = a;
      mode = null;
    }
  }
  return out;
}

// ── Normalização ─────────────────────────────────────────────────────────

/** Compara cabeçalhos ignorando acento, caixa e espaço repetido. */
function normalizeHeader(s) {
  return String(s ?? "")
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/�/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

function isBlank(v) {
  return v === null || v === undefined || (typeof v === "string" && v.trim() === "");
}

function isBlankRow(row) {
  return !Array.isArray(row) || row.every(isBlank);
}

/** Ordem natural do nome do arquivo ("f2" antes de "f10"); fallback de ordenação. */
function naturalCompare(a, b) {
  return String(a).localeCompare(String(b), "pt-BR", { numeric: true, sensitivity: "base" });
}

// ── Leitura ──────────────────────────────────────────────────────────────

/** Índice do cabeçalho = 1ª linha com 2+ células preenchidas.
 *  Cobre exports com linha de título isolada ("NFEs Emitidas" em A1). */
function findHeaderRow(aoa) {
  const limit = Math.min(aoa.length, 30);
  for (let i = 0; i < limit; i++) {
    const nonEmpty = (aoa[i] ?? []).filter((c) => !isBlank(c)).length;
    if (nonEmpty >= 2) return i;
  }
  return -1;
}

/** Lê a 1ª aba do arquivo e separa preâmbulo / cabeçalho / linhas de dados. */
function readSheet(filePath) {
  const nome = path.basename(filePath);
  const buf = readFileSync(filePath);
  // CSV entra cru (tudo texto): sem isso a chave de 44 dígitos vira notação
  // científica e "05/11/2026" pode virar 11/05. XLSX/XLS seguem como sempre.
  const ehCsv = path.extname(filePath).toLowerCase() === ".csv";
  const wb = ehCsv
    ? XLSX.read(buf, { type: "buffer", codepage: 1252, raw: true })
    : XLSX.read(buf, { type: "buffer", codepage: 1252, cellDates: true });
  const sheetName = wb.SheetNames[0];
  if (!sheetName) throw new Error(`${nome}: arquivo sem abas.`);
  const ws = wb.Sheets[sheetName];
  if (!ws) throw new Error(`${nome}: aba "${sheetName}" vazia.`);

  const aoa = XLSX.utils.sheet_to_json(ws, {
    header: 1,
    defval: "",
    raw: true,
    blankrows: true,
  });

  const headerIdx = findHeaderRow(aoa);
  if (headerIdx < 0) throw new Error(`${nome}: não encontrei a linha de cabeçalho.`);

  const header = (aoa[headerIdx] ?? []).map((c) => (isBlank(c) ? "" : c));
  // Descarta colunas-fantasma à direita (células vazias fora do intervalo útil).
  while (header.length > 0 && isBlank(header[header.length - 1])) header.pop();
  if (header.length === 0) throw new Error(`${nome}: cabeçalho sem colunas.`);

  const preamble = aoa.slice(0, headerIdx);
  const brutas = aoa.slice(headerIdx + 1);
  const rows = brutas.filter((r) => !isBlankRow(r));

  // Nada do que a leitura descarta pode sumir calado — cada item vira aviso.
  const abasIgnoradas = wb.SheetNames.slice(1);
  const linhasBrancas = brutas.length - rows.length;
  let celulasForaDoCabecalho = 0;
  let linhasForaDoCabecalho = 0;
  for (const r of rows) {
    let extras = 0;
    for (let c = header.length; c < r.length; c++) {
      if (!isBlank(r[c])) extras++;
    }
    if (extras > 0) {
      celulasForaDoCabecalho += extras;
      linhasForaDoCabecalho++;
    }
  }

  return {
    nome,
    sheetName,
    preamble,
    header,
    rows,
    abasIgnoradas,
    linhasBrancas,
    celulasForaDoCabecalho,
    linhasForaDoCabecalho,
  };
}

// ── Alinhamento de colunas ───────────────────────────────────────────────

/** Reordena as linhas de `sheet` para a ordem de colunas de `canonHeader`.
 *  Cabeçalho divergente é erro — emendar colunas trocadas corrompe a planilha. */
function alignToCanonical(sheet, canonHeader, canonNorm, canonNome) {
  const norm = sheet.header.map(normalizeHeader);

  const faltando = canonNorm.filter((h) => !norm.includes(h));
  const sobrando = norm.filter((h) => !canonNorm.includes(h));
  if (faltando.length > 0 || sobrando.length > 0) {
    // A API trunca `failedReason` em 500 chars — resumir mantém a mensagem útil
    // mesmo quando os dois relatórios não têm nenhuma coluna em comum.
    const resumir = (lista) => {
      const amostra = lista.slice(0, 4).join(", ");
      return lista.length > 4 ? `${amostra} (+${lista.length - 4})` : amostra;
    };
    const detalhe = [
      faltando.length ? `faltam ${faltando.length}: ${resumir(faltando)}` : "",
      sobrando.length ? `sobram ${sobrando.length}: ${resumir(sobrando)}` : "",
    ]
      .filter(Boolean)
      .join(" · ");
    throw new Error(
      `Cabeçalho de "${sheet.nome}" não bate com o de "${canonNome}" (${detalhe}). ` +
        `Concatene apenas planilhas do mesmo relatório.`,
    );
  }

  // Mesma ordem de colunas: reaproveita as linhas sem remapear (caso comum).
  const mesmaOrdem =
    norm.length === canonNorm.length && norm.every((h, i) => h === canonNorm[i]);

  const normalizeRow = (row) => {
    const out = new Array(canonHeader.length);
    for (let c = 0; c < canonHeader.length; c++) {
      const v = row[c];
      out[c] = isBlank(v) ? "" : v;
    }
    return out;
  };

  if (mesmaOrdem) return sheet.rows.map(normalizeRow);

  const posDe = new Map();
  norm.forEach((h, i) => {
    if (!posDe.has(h)) posDe.set(h, i);
  });
  return sheet.rows.map((row) => {
    const out = new Array(canonHeader.length);
    for (let c = 0; c < canonHeader.length; c++) {
      const src = posDe.get(canonNorm[c]);
      const v = src === undefined ? "" : row[src];
      out[c] = isBlank(v) ? "" : v;
    }
    return out;
  });
}

// ── Ordenação pela coluna "#" ────────────────────────────────────────────

function asSeq(v) {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  const s = String(v ?? "").trim();
  if (!/^\d+$/.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

/** Coluna de sequência: "#" (padrão dos exports SEFAZ) ou variações comuns. */
function findSeqColumn(canonNorm) {
  const alvos = ["#", "no", "n", "num", "numero", "seq", "sequencia", "item", "linha"];
  for (const alvo of alvos) {
    const i = canonNorm.indexOf(alvo);
    if (i >= 0) return i;
  }
  return -1;
}

/** Menor "#" do bloco — define a posição do arquivo na sequência final. */
function primeiroSeq(rows, seqCol) {
  if (seqCol < 0) return null;
  let min = null;
  for (const r of rows) {
    const n = asSeq(r[seqCol]);
    if (n === null) continue;
    if (min === null || n < min) min = n;
  }
  return min;
}

/** Ordena os blocos pela coluna "#"; se algum bloco não tiver "#" numérico,
 *  todos caem para a ordem natural do nome do arquivo. */
function ordenarBlocos(blocos, seqCol) {
  const comSeq = blocos.map((b) => ({ ...b, seq: primeiroSeq(b.rows, seqCol) }));
  const todosTemSeq = comSeq.every((b) => b.seq !== null);
  if (!todosTemSeq) {
    return {
      ordenados: [...comSeq].sort((a, b) => naturalCompare(a.nome, b.nome)),
      criterio: "nome do arquivo",
    };
  }
  return {
    ordenados: [...comSeq].sort((a, b) => a.seq - b.seq || naturalCompare(a.nome, b.nome)),
    criterio: "coluna #",
  };
}

/** Audita o "#" do resultado final. A planilha é entregue de qualquer forma —
 *  os avisos vão junto para quem for conferir.
 *  Cada aviso é {titulo, detalhe, dica, severidade} para a UI hierarquizar. */
function auditarSequencia(rows, seqCol) {
  const avisos = [];
  if (seqCol < 0) {
    avisos.push({
      titulo: 'Coluna "#" não encontrada',
      dica:
        "Os blocos foram emendados na ordem do nome do arquivo e não deu para conferir " +
        "se a sequência ficou contínua.",
      severidade: "alerta",
    });
    return avisos;
  }

  const vistos = new Set();
  const duplicados = new Set();
  let anterior = null;
  let saltos = 0;
  let regressoes = 0;
  const exemplos = [];
  let semNumero = 0;

  for (const r of rows) {
    const n = asSeq(r[seqCol]);
    if (n === null) {
      semNumero++;
      continue;
    }
    if (vistos.has(n)) duplicados.add(n);
    vistos.add(n);
    if (anterior !== null && n !== anterior + 1) {
      if (n < anterior) regressoes++;
      else saltos++;
      if (exemplos.length < 5) exemplos.push(`${anterior} → ${n}`);
    }
    anterior = n;
  }

  const quebras = saltos + regressoes;
  if (quebras > 0) {
    const reticencias = quebras > exemplos.length ? " · …" : "";
    avisos.push({
      titulo: `Quebra de sequência na coluna "#"`,
      detalhe: `${quebras} ${quebras === 1 ? "ocorrência" : "ocorrências"} · ${exemplos.join(" · ")}${reticencias}`,
      dica:
        saltos > 0 && regressoes === 0
          ? "Pode faltar alguma parte do relatório entre as planilhas enviadas."
          : "Confira se todas as partes foram enviadas e se nenhuma se sobrepõe.",
      severidade: "alerta",
    });
  }
  if (duplicados.size > 0) {
    const amostra = [...duplicados].slice(0, 5).join(" · ");
    const reticencias = duplicados.size > 5 ? " · …" : "";
    avisos.push({
      titulo: `Valores repetidos na coluna "#"`,
      detalhe: `${duplicados.size} ${duplicados.size === 1 ? "valor" : "valores"} · ${amostra}${reticencias}`,
      dica: "Provável sobreposição entre os arquivos enviados.",
      severidade: "alerta",
    });
  }
  if (semNumero > 0) {
    avisos.push({
      titulo: `Linhas sem número na coluna "#"`,
      detalhe: `${semNumero} ${semNumero === 1 ? "linha" : "linhas"}`,
      dica: "Ficaram fora da conferência de sequência.",
      severidade: "info",
    });
  }
  return avisos;
}

// ── Detecção do documento (NF-e × CT-e × genérico) ──────────────────────

const RE_CHAVE = /^\d{44}$/;
const MODELOS_NFE = new Set(["55", "65"]);
const MODELOS_CTE = new Set(["57", "67"]);
const NOMES_COLUNA_CHAVE = ["chave acesso", "chave de acesso", "chave"];
const ROTULO_TIPO = { nfe: "NF-e", cte: "CT-e", generico: "sem tipo identificado" };

/** Só vale chave que é TEXTO com exatamente 44 dígitos — número ou notação
 *  científica perdeu dígitos e não diz nada confiável sobre o modelo. */
function chaveValida(v) {
  return typeof v === "string" && RE_CHAVE.test(v);
}

/** Coluna da chave de acesso: pelo nome do cabeçalho; senão, a coluna em que
 *  mais de 90% das células preenchidas são chaves válidas. */
function findChaveColumn(normHeader, rows) {
  for (const alvo of NOMES_COLUNA_CHAVE) {
    const i = normHeader.indexOf(alvo);
    if (i >= 0) return i;
  }
  for (let c = 0; c < normHeader.length; c++) {
    let preenchidas = 0;
    let chaves = 0;
    for (const r of rows) {
      const v = r[c];
      if (isBlank(v)) continue;
      preenchidas++;
      if (chaveValida(v)) chaves++;
    }
    if (preenchidas > 0 && chaves / preenchidas > 0.9) return c;
  }
  return -1;
}

function tipoPeloNome(nome) {
  if (/(?:^|[_\s-])CTEs?(?:[_\s-]|$)/i.test(nome)) return "cte";
  if (/(?:^|[_\s-])NFEs?(?:[_\s-]|$)/i.test(nome)) return "nfe";
  return null;
}

function tipoPeloCabecalho(normHeader) {
  const tem = (h) => normHeader.includes(h);
  if (tem("uf emitente") && !tem("valor total")) return "cte";
  if (tem("valor total") && tem("base calculo icms")) return "nfe";
  return null;
}

/** Classifica um arquivo lido. Sinal forte: modelo da chave de acesso
 *  (posições 21-22). Sinais fracos, só sem chave utilizável: cabeçalho e nome.
 *  Devolve { tipo, sinal, detalhe, avisos }. Chaves das duas famílias no mesmo
 *  arquivo é erro. */
function detectarDocumento(sheet) {
  const normHeader = sheet.header.map(normalizeHeader);
  const pelaNome = tipoPeloNome(sheet.nome);
  const avisos = [];

  const chaveCol = findChaveColumn(normHeader, sheet.rows);
  let nfe = 0;
  let cte = 0;
  if (chaveCol >= 0) {
    for (const r of sheet.rows) {
      const v = r[chaveCol];
      if (!chaveValida(v)) continue;
      const modelo = v.slice(20, 22);
      if (MODELOS_NFE.has(modelo)) nfe++;
      else if (MODELOS_CTE.has(modelo)) cte++;
    }
  }
  if (nfe > 0 && cte > 0) {
    throw new Error(
      `"${sheet.nome}" mistura chaves de NF-e (${nfe}) e de CT-e (${cte}) no mesmo arquivo. ` +
        `Separe os relatórios antes de concatenar.`,
    );
  }
  if (nfe > 0 || cte > 0) {
    const tipo = nfe > 0 ? "nfe" : "cte";
    const qtd = nfe || cte;
    if (pelaNome && pelaNome !== tipo) {
      avisos.push({
        titulo: "Nome do arquivo não bate com o conteúdo",
        detalhe: `${sheet.nome} · o nome indica ${ROTULO_TIPO[pelaNome]}, as chaves de acesso são de ${ROTULO_TIPO[tipo]}`,
        dica: "Vale o conteúdo (modelo da chave de acesso). Confira se o arquivo enviado é o certo.",
        severidade: "alerta",
      });
    }
    return {
      tipo,
      sinal: "chave",
      detalhe: `${qtd} ${qtd === 1 ? "chave" : "chaves"} de ${ROTULO_TIPO[tipo]}`,
      avisos,
    };
  }

  const peloCabecalho = tipoPeloCabecalho(normHeader);
  if (peloCabecalho) {
    return { tipo: peloCabecalho, sinal: "cabecalho", detalhe: "colunas do relatório", avisos };
  }
  if (pelaNome) {
    return { tipo: pelaNome, sinal: "nome", detalhe: "nome do arquivo", avisos };
  }
  return { tipo: "generico", sinal: "nenhum", detalhe: "sem chave, cabeçalho ou nome reconhecível", avisos };
}

/** Lista curta para mensagens: até `n` itens e "(+k)". */
function resumirLista(lista, n) {
  const amostra = lista.slice(0, n).join(", ");
  return lista.length > n ? `${amostra} (+${lista.length - n})` : amostra;
}

/** A API corta `failedReason` em 500 caracteres. */
function limitarMensagem(s, max = 480) {
  return s.length <= max ? s : s.slice(0, max - 1) + "…";
}

/** Regra do lote: só NF-e/genérico segue o caminho de sempre; só CT-e segue o
 *  caminho CT-e; CT-e misturado com qualquer outro tipo é erro. */
function decidirLote(lidos, deteccoes) {
  const porTipo = { nfe: [], cte: [], generico: [] };
  deteccoes.forEach((d, i) => porTipo[d.tipo].push(lidos[i].nome));
  const temCte = porTipo.cte.length > 0;
  const outros = porTipo.nfe.length + porTipo.generico.length;
  if (temCte && outros > 0) {
    const partes = ["nfe", "cte", "generico"]
      .filter((t) => porTipo[t].length > 0)
      .map((t) => {
        const nomes = porTipo[t].map((n) => (n.length > 70 ? n.slice(0, 67) + "…" : n));
        const qtd = porTipo[t].length;
        return `${qtd} ${qtd === 1 ? "arquivo" : "arquivos"} ${t === "generico" ? "sem tipo identificado" : `de ${ROTULO_TIPO[t]}`} (${resumirLista(nomes, 2)})`;
      });
    throw new Error(
      limitarMensagem(
        `Lote misto: ${partes.join("; ")}. ` +
          `CT-e tem de ser concatenado sozinho — envie NF-e e CT-e em lotes separados.`,
      ),
    );
  }
  if (temCte) return "cte";
  return porTipo.nfe.length > 0 ? "nfe" : "generico";
}

// ── Caminho CT-e ─────────────────────────────────────────────────────────

const COL_ORIGEM = "Arquivo de origem";
const COL_SEQ_ORIGINAL = "# original";
/** Tamanho da página do download da SEFAZ (todas menos a última vêm cheias). */
const TAMANHO_PAGINA = 2000;

/** Sufixo que o navegador põe em downloads repetidos: "x (3).xlsx" → 3; sem sufixo → 0. */
function sufixoDownload(nome) {
  const semExt = nome.replace(/\.[^.]+$/, "");
  const m = semExt.match(/\s*\((\d+)\)$/);
  return m ? Number(m[1]) : 0;
}

/** Nome sem sufixo nem extensão: identifica o "mesmo download" (mesmo período). */
function grupoDownload(nome) {
  return nome
    .replace(/\.[^.]+$/, "")
    .replace(/\s*\((\d+)\)$/, "")
    .toLowerCase();
}

/** Data de emissão → número aaaammdd. Aceita texto dd/mm/aaaa (com ou sem hora)
 *  e Date do Excel (componentes locais, arredondado ao minuto para absorver o
 *  deslocamento de fuso/segundos da conversão do serial). */
function parseData(v) {
  if (v instanceof Date) {
    const t = v.getTime();
    if (!Number.isFinite(t)) return null;
    const d = new Date(Math.round(t / 60000) * 60000);
    return d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate();
  }
  if (typeof v !== "string") return null;
  const m = v.trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:[ T]+\d{1,2}:\d{2}(?::\d{2})?)?$/);
  if (!m) return null;
  const dia = Number(m[1]);
  const mes = Number(m[2]);
  if (dia < 1 || dia > 31 || mes < 1 || mes > 12) return null;
  return Number(m[3]) * 10000 + mes * 100 + dia;
}

function formatarData(n) {
  if (n === null) return "?";
  const s = String(n);
  return `${s.slice(6, 8)}/${s.slice(4, 6)}/${s.slice(0, 4)}`;
}

function findDataColumn(canonNorm) {
  for (const alvo of ["data emissao", "data de emissao"]) {
    const i = canonNorm.indexOf(alvo);
    if (i >= 0) return i;
  }
  return canonNorm.findIndex((h) => h.startsWith("data"));
}

/** Tira "Arquivo de origem" / "# original" de uma planilha já juntada antes do
 *  alinhamento, guardando os valores para preservá-los na saída. */
function separarColunasOrigem(sheet) {
  const norm = sheet.header.map(normalizeHeader);
  const iOrigem = norm.indexOf(normalizeHeader(COL_ORIGEM));
  const iSeq = norm.indexOf(normalizeHeader(COL_SEQ_ORIGINAL));
  if (iOrigem < 0 || iSeq < 0) return { sheet, origens: null };
  const fora = new Set([iOrigem, iSeq]);
  const manter = sheet.header.map((_, i) => i).filter((i) => !fora.has(i));
  return {
    sheet: {
      ...sheet,
      header: manter.map((i) => sheet.header[i]),
      rows: sheet.rows.map((r) => manter.map((i) => r[i])),
    },
    origens: sheet.rows.map((r) => ({ arquivo: r[iOrigem], seq: r[iSeq] })),
  };
}

function plural(n, um, varios) {
  return `${n} ${n === 1 ? um : varios}`;
}

/** Concatena relatórios de CT-e: a "#" recomeça em 1 em cada página, então a
 *  ordem vem das datas de emissão (mais recente primeiro) e a "#" é renumerada. */
function caminhoCte(lidos) {
  const avisos = [];
  const preparados = lidos.map(separarColunasOrigem);

  const base = [...preparados].sort((a, b) => naturalCompare(a.sheet.nome, b.sheet.nome))[0].sheet;
  const canonHeader = base.header;
  const canonNorm = canonHeader.map(normalizeHeader);
  const seqCol = findSeqColumn(canonNorm);
  const dataCol = findDataColumn(canonNorm);

  const blocos = preparados.map(({ sheet, origens }) => {
    const rows = alignToCanonical(sheet, canonHeader, canonNorm, base.nome);
    let max = null;
    let min = null;
    let semData = 0;
    if (dataCol >= 0) {
      for (const r of rows) {
        const d = parseData(r[dataCol]);
        if (d === null) {
          semData++;
          continue;
        }
        if (max === null || d > max) max = d;
        if (min === null || d < min) min = d;
      }
    }
    return {
      nome: sheet.nome,
      preamble: sheet.preamble,
      sheetName: sheet.sheetName,
      rows,
      origens,
      juntada: origens !== null,
      max,
      min,
      semData,
      sufixo: sufixoDownload(sheet.nome),
      grupo: grupoDownload(sheet.nome),
    };
  });

  // 1. Ordem: maior data desc; empate → menor data desc; depois sufixo e nome.
  let criterio = "datas de emissão (CT-e)";
  const desc = (a, b) => (a === b ? 0 : a === null ? 1 : b === null ? -1 : b - a);
  const ordenados = [...blocos].sort(
    (a, b) =>
      desc(a.max, b.max) ||
      desc(a.min, b.min) ||
      a.sufixo - b.sufixo ||
      naturalCompare(a.nome, b.nome),
  );

  if (dataCol < 0) {
    criterio = "nome do arquivo (CT-e)";
    avisos.push({
      titulo: "Coluna de data de emissão não encontrada",
      detalhe: ordenados.map((b) => b.nome).join(" → "),
      dica: "Os blocos foram emendados pela numeração do download e pelo nome. Confira a sequência.",
      severidade: "alerta",
    });
  } else {
    const semDatas = blocos.filter((b) => b.max === null).map((b) => b.nome);
    if (semDatas.length > 0) {
      avisos.push({
        titulo: "Arquivo sem data de emissão legível",
        detalhe: resumirLista(semDatas, 3),
        dica: "Foi para o fim da planilha. Confira o formato da coluna de data.",
        severidade: "alerta",
      });
    }
    const totalSemData = blocos.reduce((s, b) => s + (b.max === null ? 0 : b.semData), 0);
    if (totalSemData > 0) {
      avisos.push({
        titulo: "Linhas sem data de emissão legível",
        detalhe: plural(totalSemData, "linha", "linhas"),
        dica: "Ficaram no bloco de origem, mas fora da conferência de datas.",
        severidade: "info",
      });
    }

    // 2. Conferência entre blocos vizinhos (não estrita: a mesma data pode
    //    fechar uma página e abrir a seguinte).
    const sobreposicoes = [];
    const empates = [];
    for (let i = 1; i < ordenados.length; i++) {
      const ant = ordenados[i - 1];
      const atual = ordenados[i];
      if (ant.max === null || atual.max === null) continue;
      if (atual.max > ant.min) {
        sobreposicoes.push(
          `${ant.nome} (até ${formatarData(ant.min)}) → ${atual.nome} (desde ${formatarData(atual.max)})`,
        );
      }
      if (atual.max === ant.max && atual.min === ant.min) {
        empates.push(`${ant.nome} · ${atual.nome} (${formatarData(atual.max)})`);
      }
    }
    if (sobreposicoes.length > 0) {
      avisos.push({
        titulo: "Datas sobrepostas entre arquivos",
        detalhe: `${plural(sobreposicoes.length, "ocorrência", "ocorrências")} · ${sobreposicoes.slice(0, 2).join(" · ")}${sobreposicoes.length > 2 ? " · …" : ""}`,
        dica: "Os períodos dos arquivos se cruzam. Confira se não há arquivo repetido ou de outro lote.",
        severidade: "alerta",
      });
    }
    if (empates.length > 0) {
      avisos.push({
        titulo: "Páginas com a mesma data",
        detalhe: `${empates.slice(0, 2).join(" · ")}${empates.length > 2 ? " · …" : ""}`,
        dica: "As datas não decidem a ordem entre elas; foi usada a numeração do download. Confira.",
        severidade: "alerta",
      });
    }

    // Numeração do download (sufixo) discordando das datas, dentro do mesmo download.
    const porGrupo = new Map();
    for (const b of ordenados) {
      if (!porGrupo.has(b.grupo)) porGrupo.set(b.grupo, []);
      porGrupo.get(b.grupo).push(b);
    }
    const discordantes = [];
    for (const lista of porGrupo.values()) {
      const sufixos = lista.map((b) => b.sufixo);
      const crescente = sufixos.every((s, i) => i === 0 || s > sufixos[i - 1]);
      if (!crescente) discordantes.push(sufixos.map((s) => `(${s})`).join(" → "));
    }
    if (discordantes.length > 0) {
      avisos.push({
        titulo: "Numeração do download diferente da ordem das datas",
        detalhe: `ordem pelas datas: ${discordantes.slice(0, 2).join(" · ")}`,
        dica: "Valeu a ordem das datas de emissão. Confira se os arquivos são do mesmo download.",
        severidade: "alerta",
      });
    }
  }

  // 3. Auditoria por arquivo, ANTES de renumerar.
  const paginas = ordenados.filter((b) => !b.juntada);
  if (seqCol < 0) {
    avisos.push({
      titulo: 'Coluna "#" não encontrada',
      dica: 'A planilha saiu sem "#" renumerada e sem "# original".',
      severidade: "alerta",
    });
  } else {
    const foraDeOrdem = [];
    for (const b of paginas) {
      for (let i = 0; i < b.rows.length; i++) {
        const n = asSeq(b.rows[i][seqCol]);
        if (n !== i + 1) {
          foraDeOrdem.push(`${b.nome} (linha ${i + 1}: esperado ${i + 1}, veio ${n ?? "vazio"})`);
          break;
        }
      }
    }
    if (foraDeOrdem.length > 0) {
      avisos.push({
        titulo: '"#" fora da sequência dentro do arquivo',
        detalhe: `${plural(foraDeOrdem.length, "arquivo", "arquivos")} · ${foraDeOrdem.slice(0, 3).join(" · ")}${foraDeOrdem.length > 3 ? " · …" : ""}`,
        dica: "Cada página da SEFAZ numera de 1 a n. Confira se o arquivo foi editado ou cortado.",
        severidade: "alerta",
      });
    }
  }

  // Páginas: em cada download, todas menos a última vêm com TAMANHO_PAGINA linhas.
  const incompletas = [];
  const ultimasCheias = [];
  const gruposPaginas = new Map();
  for (const b of paginas) {
    if (!gruposPaginas.has(b.grupo)) gruposPaginas.set(b.grupo, []);
    gruposPaginas.get(b.grupo).push(b);
  }
  for (const lista of gruposPaginas.values()) {
    lista.forEach((b, i) => {
      const ultima = i === lista.length - 1;
      if (!ultima && b.rows.length !== TAMANHO_PAGINA) incompletas.push(`${b.nome} (${b.rows.length})`);
      if (ultima && b.rows.length === TAMANHO_PAGINA) ultimasCheias.push(b.nome);
    });
  }
  if (incompletas.length > 0) {
    avisos.push({
      titulo: "Página incompleta no meio do lote",
      detalhe: `${plural(incompletas.length, "arquivo", "arquivos")} · ${incompletas.slice(0, 3).join(" · ")}${incompletas.length > 3 ? " · …" : ""}`,
      dica: `Só a última página de cada download costuma ter menos de ${TAMANHO_PAGINA} linhas. Pode faltar página ou o arquivo foi cortado.`,
      severidade: "alerta",
    });
  }
  if (ultimasCheias.length > 0) {
    avisos.push({
      titulo: "Última página cheia",
      detalhe: resumirLista(ultimasCheias, 3),
      dica: `A última página tem exatamente ${TAMANHO_PAGINA} linhas: pode haver mais uma página para baixar.`,
      severidade: "info",
    });
  }

  // 4. Chaves repetidas (não remove nada — só avisa).
  const chaveCol = findChaveColumn(canonNorm, ordenados.flatMap((b) => b.rows.slice(0, 200)));
  if (chaveCol >= 0) {
    const ondeAparece = new Map(); // chave → índice do 1º bloco
    const conjuntos = ordenados.map(() => new Set());
    let repetidas = 0;
    const exemplos = [];
    ordenados.forEach((b, bi) => {
      for (const r of b.rows) {
        const v = r[chaveCol];
        if (isBlank(v)) continue;
        const k = String(v).trim();
        if (ondeAparece.has(k) || conjuntos[bi].has(k)) {
          repetidas++;
          if (exemplos.length < 3) {
            const primeiro = ordenados[ondeAparece.get(k) ?? bi].nome;
            exemplos.push(primeiro === b.nome ? `${k} (2× em ${b.nome})` : `${k} (${primeiro} e ${b.nome})`);
          }
        } else {
          ondeAparece.set(k, bi);
        }
        conjuntos[bi].add(k);
      }
    });
    if (repetidas > 0) {
      avisos.push({
        titulo: "Chaves de acesso repetidas",
        detalhe: `${plural(repetidas, "linha repete", "linhas repetem")} chave já vista · ${exemplos.join(" · ")}${repetidas > exemplos.length ? " · …" : ""}`,
        dica: "Nenhuma linha foi removida. Confira se algum arquivo foi baixado ou enviado em dobro.",
        severidade: "alerta",
      });
    }
    const emDobro = [];
    conjuntos.forEach((cj, i) => {
      if (cj.size === 0) return;
      for (let j = 0; j < conjuntos.length; j++) {
        if (j === i || conjuntos[j].size < cj.size) continue;
        // Iguais: cita o par uma vez só.
        if (conjuntos[j].size === cj.size && j < i) continue;
        let contido = true;
        for (const k of cj) {
          if (!conjuntos[j].has(k)) {
            contido = false;
            break;
          }
        }
        if (contido) {
          emDobro.push(`${ordenados[i].nome} ⊂ ${ordenados[j].nome}`);
          break;
        }
      }
    });
    if (emDobro.length > 0) {
      avisos.push({
        titulo: "ATENÇÃO: arquivo repetido (download em dobro)",
        detalhe: `${emDobro.slice(0, 3).join(" · ")}${emDobro.length > 3 ? " · …" : ""}`,
        dica: "Todas as chaves deste arquivo já estão em outro. As linhas foram mantidas (a planilha tem linhas em dobro): remova o arquivo repetido e concatene de novo.",
        severidade: "alerta",
      });
    }
  }

  // 5. Emenda renumerando a "#" e anotando a origem de cada linha.
  const header = [...canonHeader, COL_ORIGEM, COL_SEQ_ORIGINAL];
  const rows = [];
  for (const b of ordenados) {
    for (let i = 0; i < b.rows.length; i++) {
      const r = b.rows[i];
      const orig = b.origens ? b.origens[i] : null;
      const seqOriginal = seqCol >= 0 ? r[seqCol] : "";
      const linha = r.slice();
      if (seqCol >= 0) linha[seqCol] = rows.length + 1;
      linha.push(
        orig && !isBlank(orig.arquivo) ? orig.arquivo : b.nome,
        orig && !isBlank(orig.seq) ? orig.seq : seqOriginal,
      );
      rows.push(linha);
    }
  }

  return { ordenados, criterio, rows, avisos, header };
}

// ── Escrita XLSX ─────────────────────────────────────────────────────────

// Tokens do padrão único de exportação (docs/EXPORT-STANDARD.md).
const FONT_NAME = "Calibri";
const FONT_SIZE = 11;
const HEADER_FILL = { type: "pattern", pattern: "solid", fgColor: { argb: "FF4169E1" } };
const HEADER_FONT = { name: FONT_NAME, size: FONT_SIZE, bold: true, color: { argb: "FFFFFFFF" } };
const DATA_FONT = { name: FONT_NAME, size: FONT_SIZE, color: { argb: "FF1A1A1F" } };
const ALIGN = { horizontal: "center", vertical: "middle" };
const THIN_BORDER = {
  top: { style: "thin", color: { argb: "FFCECECE" } },
  left: { style: "thin", color: { argb: "FFCECECE" } },
  bottom: { style: "thin", color: { argb: "FFCECECE" } },
  right: { style: "thin", color: { argb: "FFCECECE" } },
};
const HEADER_HEIGHT = 30;
const ROW_HEIGHT = 22;
/** Acima disso, nada de altura/borda por célula (docs/EXPORT-STANDARD.md §5). */
const LARGE_SHEET_MIN_ROWS = 2500;

/** Largura por coluna medida no array em memória — não toca nas células. */
function columnWidth(header, rows, i) {
  let max = String(header ?? "").length;
  for (const row of rows) {
    const v = row[i];
    if (isBlank(v)) continue;
    const len = String(v).length;
    if (len > max) max = len;
  }
  return Math.min(60, Math.max(10, max + 2));
}

/**
 * A SEFAZ grava CNPJ/CPF misturando texto (quando começa com zero, ex.
 * "01234567000189") e número (44555666000172, com formato "0" na origem). Esse
 * formato se perde ao juntar, e o número vira 6,16865E+13 no Excel; além disso, a
 * coluna mista quebra PROCV. Aqui toda coluna de CNPJ/CPF vira texto só de dígitos,
 * com o zero à esquerda reposto: 12 a 14 dígitos → CNPJ (14); até 11 → CPF (11).
 * Coluna só de CNPJ ou só de CPF usa o tamanho dela. Altera `rows` no lugar.
 */
function normalizarColunasDocumento(header, rows) {
  header.forEach((h, c) => {
    const n = normalizeHeader(h);
    const cnpj = n.includes("cnpj");
    const cpf = n.includes("cpf");
    if (!cnpj && !cpf) return;
    for (const row of rows) {
      const v = row[c];
      if (typeof v !== "number" || !Number.isInteger(v) || v < 0) continue;
      const dig = String(v);
      const tam = cnpj && !cpf ? 14 : cpf && !cnpj ? 11 : dig.length > 11 ? 14 : 11;
      row[c] = dig.length <= tam ? dig.padStart(tam, "0") : dig;
    }
  });
}

/** Inteiro com mais de 11 dígitos: no formato Geral o Excel mostra em notação
 *  científica. Quem ainda for número numa coluna assim recebe o formato "0". */
function temInteiroLongo(rows, i) {
  for (const row of rows) {
    const v = row[i];
    if (typeof v === "number" && Number.isInteger(v) && Math.abs(v) >= 1e11) return true;
  }
  return false;
}

/** Coluna majoritariamente textual (chave de acesso, CNPJ com zero à esquerda):
 *  formato "@" impede o Excel de exibir em notação científica. */
function isTextColumn(rows, i) {
  let texto = 0;
  let total = 0;
  for (const row of rows.slice(0, 500)) {
    const v = row[i];
    if (isBlank(v)) continue;
    total++;
    if (typeof v === "string") texto++;
  }
  return total > 0 && texto / total >= 0.5;
}

async function writeOutput(outputPath, sheetName, preamble, header, rows) {
  const wb = new ExcelJS.Workbook();
  wb.creator = "Concatenador de Planilhas";
  wb.created = new Date();

  // Altura padrão da aba = 22: vale para todas as linhas, inclusive em planilha
  // grande, sem laço por linha (o ExcelJS grava customHeight="1" no sheetFormatPr).
  const ws = wb.addWorksheet(sheetName || "Consolidado", {
    properties: { defaultRowHeight: ROW_HEIGHT },
  });

  // Preâmbulo do 1º arquivo (ex.: "NFEs Emitidas" em A1), preservado como veio.
  for (const linha of preamble) {
    ws.addRow((linha ?? []).map((v) => (isBlank(v) ? "" : v)));
  }

  const headerRow = ws.addRow(header);
  for (const r of rows) ws.addRow(r);

  // Estilo por COLUNA primeiro: em ExcelJS isso escreve em cada célula existente,
  // então precisa vir antes do cabeçalho para não sobrescrevê-lo.
  for (let c = 0; c < header.length; c++) {
    const col = ws.getColumn(c + 1);
    col.font = DATA_FONT;
    col.alignment = ALIGN;
    col.width = columnWidth(header[c], rows, c);
    if (isTextColumn(rows, c)) col.numFmt = "@";
    else if (temInteiroLongo(rows, c)) col.numFmt = "0";
  }

  for (const linha of preamble.keys()) {
    ws.getRow(linha + 1).font = { ...DATA_FONT, bold: true, color: { argb: "FF183844" } };
  }

  headerRow.height = HEADER_HEIGHT;
  headerRow.eachCell({ includeEmpty: true }, (cell) => {
    cell.fill = HEADER_FILL;
    cell.font = HEADER_FONT;
    cell.alignment = ALIGN;
    cell.border = THIN_BORDER;
  });

  // Planilha pequena: altura e borda por linha. Grande, não — §5 do padrão.
  if (rows.length <= LARGE_SHEET_MIN_ROWS) {
    for (let r = headerRow.number + 1; r <= ws.rowCount; r++) {
      const row = ws.getRow(r);
      row.height = ROW_HEIGHT;
      row.eachCell({ includeEmpty: true }, (cell) => {
        cell.border = THIN_BORDER;
      });
    }
  }

  ws.views = [{ showGridLines: false, state: "frozen", ySplit: headerRow.number }];

  await wb.xlsx.writeFile(outputPath);
}

// ── Main ─────────────────────────────────────────────────────────────────

/** Tudo o que a leitura descartou vira aviso — nenhum corte fica calado. */
function avisosDeLeitura(lidos) {
  const avisosLeitura = [];
  for (const s of lidos) {
    if (s.abasIgnoradas.length > 0) {
      avisosLeitura.push({
        titulo: "Abas ignoradas",
        detalhe: `${s.nome} · li só "${s.sheetName}" · fora: ${s.abasIgnoradas.join(", ")}`,
        dica: "O concatenador lê apenas a primeira aba de cada arquivo.",
        severidade: "alerta",
      });
    }
    if (s.celulasForaDoCabecalho > 0) {
      avisosLeitura.push({
        titulo: "Células fora do cabeçalho",
        detalhe: `${s.nome} · ${s.celulasForaDoCabecalho} ${s.celulasForaDoCabecalho === 1 ? "célula" : "células"} em ${s.linhasForaDoCabecalho} ${s.linhasForaDoCabecalho === 1 ? "linha" : "linhas"}`,
        dica: "Estavam à direita da última coluna do cabeçalho e não entraram no resultado.",
        severidade: "alerta",
      });
    }
  }
  const totalBrancas = lidos.reduce((s, x) => s + x.linhasBrancas, 0);
  if (totalBrancas > 0) {
    avisosLeitura.push({
      titulo: "Linhas em branco descartadas",
      detalhe: `${totalBrancas} ${totalBrancas === 1 ? "linha" : "linhas"}`,
      dica: "Removidas para a sequência não ficar com buracos.",
      severidade: "info",
    });
  }
  return avisosLeitura;
}

/** Caminho de Notas (NF-e) e genérico — comportamento de sempre: ordem pela
 *  coluna "#" (contínua entre as partes), "#" preservada como veio. */
function caminhoNotas(lidos, emitProgress) {
  // O 1º arquivo (em ordem natural de nome) define o layout canônico. A
  // ordem final vem da coluna "#" — mas o cabeçalho tem de bater em todos.
  const base = [...lidos].sort((a, b) => naturalCompare(a.nome, b.nome))[0];
  const canonHeader = base.header;
  const canonNorm = canonHeader.map(normalizeHeader);

  const blocos = lidos.map((s) => ({
    nome: s.nome,
    preamble: s.preamble,
    sheetName: s.sheetName,
    rows: alignToCanonical(s, canonHeader, canonNorm, base.nome),
  }));
  emitProgress(70);

  // Ordena os blocos e emenda tudo, sem linha em branco entre eles.
  const seqCol = findSeqColumn(canonNorm);
  const { ordenados, criterio } = ordenarBlocos(blocos, seqCol);

  // Laço em vez de push(...spread): o spread estoura a pilha com ~130 mil linhas.
  const rows = [];
  for (const b of ordenados) {
    for (const r of b.rows) rows.push(r);
  }

  const avisos = [];
  // Ordenar pelo nome do arquivo é um fallback, não o comportamento normal:
  // quem receber a planilha precisa saber que a ordem não veio do "#".
  if (criterio !== "coluna #" && seqCol >= 0) {
    avisos.push({
      titulo: "Ordem definida pelo nome do arquivo",
      detalhe: ordenados.map((b) => b.nome).join(" → "),
      dica: 'A coluna "#" não trouxe números utilizáveis. Confira a sequência.',
      severidade: "alerta",
    });
  }
  avisos.push(...auditarSequencia(rows, seqCol));

  return { ordenados, criterio, rows, avisos, header: canonHeader };
}

async function main() {
  const args = parseArgs(process.argv);
  if (args.inputs.length === 0 || !args.output) {
    emit({
      kind: "error",
      message: "Uso: node cli.mjs --input <p1> <p2> ... --output <path>",
    });
    process.exit(2);
  }

  try {
    emit({ kind: "progress", value: 3 });

    // 1. Lê todos os arquivos (0 → 60%).
    const lidos = [];
    for (let i = 0; i < args.inputs.length; i++) {
      lidos.push(readSheet(args.inputs[i]));
      emit({ kind: "progress", value: 3 + Math.round(((i + 1) / args.inputs.length) * 57) });
    }

    // 2. Tipo de cada arquivo ANTES do alinhamento de colunas: lote misto
    //    NF-e × CT-e tem de dar o erro de tipo, não o de cabeçalho.
    const deteccoes = lidos.map(detectarDocumento);
    const tipo = decidirLote(lidos, deteccoes);
    const tipoDe = new Map(lidos.map((s, i) => [s.nome, deteccoes[i].tipo]));

    const resultado =
      tipo === "cte"
        ? caminhoCte(lidos)
        : caminhoNotas(lidos, (value) => emit({ kind: "progress", value }));
    if (tipo === "cte") emit({ kind: "progress", value: 70 });
    const { ordenados, criterio, rows, header } = resultado;
    emit({ kind: "progress", value: 80 });

    if (rows.length === 0) {
      throw new Error("Nenhuma linha de dados encontrada nas planilhas enviadas.");
    }

    // Invariante: nenhuma linha some nem aparece (as em branco já foram
    // descartadas na leitura, com aviso).
    const entrada = lidos.reduce((s, x) => s + x.rows.length, 0);
    if (entrada !== rows.length) {
      throw new Error(
        `Conferência falhou: ${entrada} linhas de dados na entrada e ${rows.length} na saída. ` +
          `Nada foi gravado como resultado válido — reporte o caso.`,
      );
    }

    const avisos = [
      ...deteccoes.flatMap((d) => d.avisos),
      ...avisosDeLeitura(lidos),
      ...resultado.avisos,
    ];

    normalizarColunasDocumento(header, rows);

    // Cabeçalho e título saem do 1º bloco da ordem final.
    const primeiro = ordenados[0];
    await writeOutput(args.output, primeiro.sheetName, primeiro.preamble, header, rows);
    emit({ kind: "progress", value: 100 });

    emit({
      kind: "done",
      output: path.resolve(args.output),
      arquivos: ordenados.length,
      linhas: rows.length,
      ordem: ordenados.map((b) => b.nome),
      criterio,
      avisos,
      tipo,
      porArquivo: ordenados.map((b) => ({
        nome: b.nome,
        linhas: b.rows.length,
        tipo: tipoDe.get(b.nome) ?? "generico",
      })),
    });
  } catch (err) {
    emit({ kind: "error", message: err instanceof Error ? err.message : String(err) });
    process.exit(1);
  }
}

main();
