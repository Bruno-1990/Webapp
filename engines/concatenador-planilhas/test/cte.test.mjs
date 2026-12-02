// Caminho CT-e: ordem pelas datas de emissão, "#" renumerada, colunas de origem.
import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import ExcelJS from "exceljs";
import {
  CNPJ_FICTICIO,
  HEADER_CTE,
  chave,
  dataTexto,
  escreverTexto,
  escreverXlsx,
  lerSaida,
  linhasCte,
  run,
  tempDir,
} from "./helpers.mjs";

const PREFIXO = `${CNPJ_FICTICIO}_CTEs_Tomador_periodo_01-11-2026_a_30-11-2026`;
const nomeCte = (n, prefixo = PREFIXO) => (n === 0 ? `${prefixo}.xlsx` : `${prefixo} (${n}).xlsx`);
const dias = (...lista) => lista.map((d) => dataTexto(d));

/** Grava as páginas e roda o CLI na ordem dada por `ordemEnvio` (índices). */
function rodar(t, paginas, ordemEnvio = paginas.map((_, i) => i)) {
  const dir = tempDir(t);
  const caminhos = paginas.map((p, i) =>
    escreverXlsx(path.join(dir, p.nome), {
      titulo: "CTEs Emitidas",
      header: p.header ?? HEADER_CTE,
      rows: p.rows ?? linhasCte(p.datas, { numeroBase: 10000 * (i + 1) }),
    }),
  );
  const out = path.join(dir, "saida.xlsx");
  const r = run(
    ordemEnvio.map((i) => caminhos[i]),
    out,
  );
  return { ...r, out, dir, caminhos };
}

async function dadosDaSaida(out) {
  const { aoa, ws } = await lerSaida(out);
  const header = aoa[1];
  const col = (nome) => header.indexOf(nome);
  return { titulo: aoa[0][0], header, dados: aoa.slice(2), col, ws };
}

const titulos = (done) => done.avisos.map((a) => a.titulo);

test("3 páginas com # recomeçando: ordem por datas, # 1..13 e origem anotada", async (t) => {
  const paginas = [
    { nome: nomeCte(0), datas: dias(30, 30, 29, 29, 28) },
    { nome: nomeCte(1), datas: dias(28, 27, 27, 26, 26) },
    { nome: nomeCte(2), datas: dias(25, 24, 24) },
  ];
  const r = rodar(t, paginas, [2, 0, 1]);
  assert.equal(r.status, 0, JSON.stringify(r.eventos));
  assert.equal(r.done.tipo, "cte");
  assert.equal(r.done.linhas, 13);
  assert.equal(r.done.criterio, "datas de emissão (CT-e)");
  assert.deepEqual(r.done.ordem, [nomeCte(0), nomeCte(1), nomeCte(2)]);
  assert.deepEqual(
    r.done.porArquivo,
    [
      { nome: nomeCte(0), linhas: 5, tipo: "cte" },
      { nome: nomeCte(1), linhas: 5, tipo: "cte" },
      { nome: nomeCte(2), linhas: 3, tipo: "cte" },
    ],
  );
  // Páginas de 5 linhas no meio do lote não são páginas cheias da SEFAZ.
  assert.ok(titulos(r.done).includes("Página incompleta no meio do lote"));
  assert.ok(!titulos(r.done).some((t) => /sobrepost|repetid|"#"/i.test(t)), JSON.stringify(r.done.avisos));

  const { titulo, header, dados, col } = await dadosDaSaida(r.out);
  assert.equal(titulo, "CTEs Emitidas");
  assert.deepEqual(header, [...HEADER_CTE, "Arquivo de origem", "# original"]);
  assert.equal(dados.length, 13);
  assert.deepEqual(
    dados.map((l) => l[col("#")]),
    Array.from({ length: 13 }, (_, i) => i + 1),
  );
  const esperadas = new Set(paginas.flatMap((p, i) => linhasCte(p.datas, { numeroBase: 10000 * (i + 1) }).map((l) => l[1])));
  assert.deepEqual(new Set(dados.map((l) => l[col("Chave Acesso")])), esperadas);
  assert.deepEqual(
    dados.map((l) => l[col("Data Emissão")]),
    dias(30, 30, 29, 29, 28, 28, 27, 27, 26, 26, 25, 24, 24),
  );
  assert.deepEqual(
    dados.map((l) => l[col("Arquivo de origem")]),
    [...new Array(5).fill(nomeCte(0)), ...new Array(5).fill(nomeCte(1)), ...new Array(3).fill(nomeCte(2))],
  );
  assert.deepEqual(
    dados.map((l) => l[col("# original")]),
    [1, 2, 3, 4, 5, 1, 2, 3, 4, 5, 1, 2, 3],
  );
});

test("dois períodos, cada um com seu (1): ordem pelas datas", (t) => {
  const p1 = `${CNPJ_FICTICIO}_CTEs_Tomador_periodo_01-11-2026_a_15-11-2026`;
  const p2 = `${CNPJ_FICTICIO}_CTEs_Tomador_periodo_16-11-2026_a_30-11-2026`;
  const paginas = [
    { nome: nomeCte(0, p1), datas: dias(15, 14, 12) },
    { nome: nomeCte(1, p1), datas: dias(12, 3, 1) },
    { nome: nomeCte(0, p2), datas: dias(30, 25, 22) },
    { nome: nomeCte(1, p2), datas: dias(20, 18, 16) },
  ];
  const r = rodar(t, paginas, [1, 0, 3, 2]);
  assert.equal(r.status, 0, JSON.stringify(r.eventos));
  assert.deepEqual(r.done.ordem, [nomeCte(0, p2), nomeCte(1, p2), nomeCte(0, p1), nomeCte(1, p1)]);
  const t1 = titulos(r.done);
  assert.ok(!t1.includes("Numeração do download diferente da ordem das datas"), JSON.stringify(r.done.avisos));
  assert.ok(!t1.includes("Datas sobrepostas entre arquivos"));
});

test("sufixo do download discordando das datas: valem as datas, com aviso", (t) => {
  const paginas = [
    { nome: nomeCte(0), datas: dias(20, 19, 18) },
    { nome: nomeCte(1), datas: dias(30, 25, 21) },
  ];
  const r = rodar(t, paginas);
  assert.equal(r.status, 0, JSON.stringify(r.eventos));
  assert.deepEqual(r.done.ordem, [nomeCte(1), nomeCte(0)]);
  const aviso = r.done.avisos.find((a) => a.titulo === "Numeração do download diferente da ordem das datas");
  assert.ok(aviso, JSON.stringify(r.done.avisos));
  assert.match(aviso.detalhe, /\(1\) → \(0\)/);
});

test("mesma data na fronteira entre páginas não gera aviso falso", (t) => {
  const paginas = [
    { nome: nomeCte(0), datas: dias(30, 29, 28) },
    { nome: nomeCte(1), datas: dias(28, 28, 27) },
    { nome: nomeCte(2), datas: dias(27, 26) },
  ];
  const r = rodar(t, paginas, [2, 1, 0]);
  assert.equal(r.status, 0, JSON.stringify(r.eventos));
  assert.deepEqual(r.done.ordem, [nomeCte(0), nomeCte(1), nomeCte(2)]);
  const t1 = titulos(r.done);
  for (const proibido of [
    "Datas sobrepostas entre arquivos",
    "Páginas com a mesma data",
    "Numeração do download diferente da ordem das datas",
  ]) {
    assert.ok(!t1.includes(proibido), `${proibido}: ${JSON.stringify(r.done.avisos)}`);
  }
});

test("página inteira com a mesma data: desempata pelo sufixo e avisa", (t) => {
  const paginas = [
    { nome: nomeCte(0), datas: dias(30, 30) },
    { nome: nomeCte(1), datas: dias(30, 30) },
    { nome: nomeCte(2), datas: dias(30, 29) },
  ];
  const r = rodar(t, paginas, [1, 2, 0]);
  assert.equal(r.status, 0, JSON.stringify(r.eventos));
  assert.deepEqual(r.done.ordem, [nomeCte(0), nomeCte(1), nomeCte(2)]);
  assert.ok(titulos(r.done).includes("Páginas com a mesma data"), JSON.stringify(r.done.avisos));
});

test("datas sobrepostas entre arquivos geram aviso", (t) => {
  const paginas = [
    { nome: "a_CTEs_x.xlsx", datas: dias(30, 20) },
    { nome: "b_CTEs_y.xlsx", datas: dias(25, 10) },
  ];
  const r = rodar(t, paginas);
  assert.equal(r.status, 0, JSON.stringify(r.eventos));
  assert.ok(titulos(r.done).includes("Datas sobrepostas entre arquivos"));
});

test('"#" original quebrada dentro do arquivo gera aviso', (t) => {
  const rows = linhasCte(dias(30, 29, 28));
  rows[2][0] = 7;
  const r = rodar(t, [{ nome: nomeCte(0), rows }]);
  assert.equal(r.status, 0, JSON.stringify(r.eventos));
  const aviso = r.done.avisos.find((a) => a.titulo === '"#" fora da sequência dentro do arquivo');
  assert.ok(aviso, JSON.stringify(r.done.avisos));
  assert.match(aviso.detalhe, /esperado 3, veio 7/);
});

test("escala real: 13×2000 + 1536 linhas, todas as chaves distintas", async (t) => {
  const total = 13 * 2000 + 1536;
  const dataDe = (g) => dataTexto(30 - Math.floor((g * 30) / total));
  const paginas = [];
  for (let p = 0; p < 14; p++) {
    const n = p < 13 ? 2000 : 1536;
    const datas = Array.from({ length: n }, (_, i) => dataDe(p * 2000 + i));
    paginas.push({ nome: nomeCte(p), rows: linhasCte(datas, { numeroBase: 1_000_000 + p * 2000 }) });
  }
  const envio = [5, 13, 0, 9, 2, 11, 7, 1, 12, 3, 10, 4, 8, 6];
  const r = rodar(t, paginas, envio);
  assert.equal(r.status, 0, JSON.stringify(r.eventos));
  assert.equal(r.done.linhas, total);
  assert.deepEqual(
    r.done.ordem,
    paginas.map((p) => p.nome),
  );
  assert.deepEqual(r.done.avisos, [], JSON.stringify(r.done.avisos));

  const { dados, col } = await dadosDaSaida(r.out);
  assert.equal(dados.length, total);
  assert.ok(dados.every((l, i) => l[col("#")] === i + 1));
  assert.equal(new Set(dados.map((l) => l[col("Chave Acesso")])).size, total);
  assert.equal(dados[0][col("Data Emissão")], "30/11/2026");
  assert.equal(dados.at(-1)[col("Data Emissão")], "01/11/2026");
});

test("chave repetida entre arquivos: aviso e nenhuma linha removida", (t) => {
  const a = linhasCte(dias(30, 29, 28), { numeroBase: 100 });
  const b = linhasCte(dias(28, 27, 26), { numeroBase: 200 });
  b[1][1] = a[2][1];
  b[2][1] = a[0][1];
  const r = rodar(t, [
    { nome: nomeCte(0), rows: a },
    { nome: nomeCte(1), rows: b },
  ]);
  assert.equal(r.status, 0, JSON.stringify(r.eventos));
  assert.equal(r.done.linhas, 6);
  const aviso = r.done.avisos.find((x) => x.titulo === "Chaves de acesso repetidas");
  assert.ok(aviso, JSON.stringify(r.done.avisos));
  assert.match(aviso.detalhe, /^2 linhas repetem/);
  assert.ok(aviso.detalhe.includes(a[0][1]));
  assert.ok(!titulos(r.done).some((x) => /download em dobro/.test(x)));
});

test("arquivo inteiro repetido: aviso forte de download em dobro", (t) => {
  const a = linhasCte(dias(30, 29, 28), { numeroBase: 100 });
  const r = rodar(t, [
    { nome: nomeCte(0), rows: a },
    { nome: nomeCte(1), rows: a.map((l) => [...l]) },
  ]);
  assert.equal(r.status, 0, JSON.stringify(r.eventos));
  assert.equal(r.done.linhas, 6);
  const t1 = titulos(r.done);
  assert.ok(t1.includes("ATENÇÃO: arquivo repetido (download em dobro)"), JSON.stringify(r.done.avisos));
  assert.ok(t1.includes("Chaves de acesso repetidas"));
});

test("rejuntar: saída de CT-e + página nova de 7 colunas preserva a origem antiga", async (t) => {
  const primeira = rodar(t, [
    { nome: nomeCte(0), datas: dias(30, 29, 29) },
    { nome: nomeCte(1), datas: dias(29, 28) },
  ]);
  assert.equal(primeira.status, 0, JSON.stringify(primeira.eventos));

  const dir = tempDir(t);
  const nova = escreverXlsx(path.join(dir, nomeCte(2)), {
    titulo: "CTEs Emitidas",
    header: HEADER_CTE,
    rows: linhasCte(dias(27, 26, 25, 25), { numeroBase: 90000 }),
  });
  const out = path.join(dir, "rejuntada.xlsx");
  const r = run([nova, primeira.out], out);
  assert.equal(r.status, 0, JSON.stringify(r.eventos));
  assert.equal(r.done.tipo, "cte");
  assert.equal(r.done.linhas, 9);
  assert.deepEqual(r.done.ordem, ["saida.xlsx", nomeCte(2)]);
  // A planilha juntada não é uma página da SEFAZ: sem aviso de página incompleta.
  assert.ok(!titulos(r.done).includes("Página incompleta no meio do lote"), JSON.stringify(r.done.avisos));

  const { header, dados, col } = await dadosDaSaida(out);
  assert.deepEqual(header, [...HEADER_CTE, "Arquivo de origem", "# original"], "sem colunas duplicadas");
  assert.deepEqual(
    dados.map((l) => l[col("#")]),
    Array.from({ length: 9 }, (_, i) => i + 1),
  );
  assert.deepEqual(
    dados.map((l) => [l[col("Arquivo de origem")], l[col("# original")]]),
    [
      [nomeCte(0), 1],
      [nomeCte(0), 2],
      [nomeCte(0), 3],
      [nomeCte(1), 1],
      [nomeCte(1), 2],
      [nomeCte(2), 1],
      [nomeCte(2), 2],
      [nomeCte(2), 3],
      [nomeCte(2), 4],
    ],
  );
});

test("CSV de CT-e: chave de 44 dígitos e datas dd/mm chegam intactas", async (t) => {
  const dir = tempDir(t);
  const csv = (datas, base) =>
    [
      "CTEs Emitidas",
      HEADER_CTE.join(";"),
      ...linhasCte(datas, { numeroBase: base }).map((l) => l.join(";")),
    ].join("\r\n") + "\r\n";
  const a = escreverTexto(path.join(dir, `${PREFIXO}.csv`), csv(dias(12, 11, 5), 100));
  const b = escreverTexto(path.join(dir, `${PREFIXO} (1).csv`), csv(dias(5, 4, 1), 200));
  const out = path.join(dir, "saida.xlsx");
  const r = run([b, a], out);
  assert.equal(r.status, 0, JSON.stringify(r.eventos));
  assert.equal(r.done.tipo, "cte");
  assert.deepEqual(r.done.ordem, [`${PREFIXO}.csv`, `${PREFIXO} (1).csv`]);

  const { dados, col, ws } = await dadosDaSaida(out);
  const esperadas = [...linhasCte(dias(12, 11, 5), { numeroBase: 100 }), ...linhasCte(dias(5, 4, 1), { numeroBase: 200 })];
  assert.deepEqual(
    dados.map((l) => l[col("Chave Acesso")]),
    esperadas.map((l) => l[1]),
  );
  assert.deepEqual(
    dados.map((l) => l[col("Data Emissão")]),
    dias(12, 11, 5, 5, 4, 1),
  );
  assert.equal(ws.getColumn(col("Chave Acesso") + 1).numFmt, "@");
});

test("data como célula de data do Excel também ordena", async (t) => {
  const dir = tempDir(t);
  const escrever = async (nome, dias_, base) => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("Sheet1");
    ws.addRow(["CTEs Emitidas"]);
    ws.addRow(HEADER_CTE);
    dias_.forEach((d, i) => {
      ws.addRow([i + 1, chave({ modelo: 57, numero: base + i }), CNPJ_FICTICIO, "ES", base + i, new Date(2026, 10, d), "Aprovado"]);
    });
    ws.getColumn(6).numFmt = "dd/mm/yyyy";
    const f = path.join(dir, nome);
    await wb.xlsx.writeFile(f);
    return f;
  };
  const a = await escrever(nomeCte(0), [1, 1], 100); // datas antigas no arquivo sem sufixo
  const b = await escrever(nomeCte(1), [30, 2], 200);
  const r = run([a, b], path.join(dir, "saida.xlsx"));
  assert.equal(r.status, 0, JSON.stringify(r.eventos));
  assert.deepEqual(r.done.ordem, [nomeCte(1), nomeCte(0)]);
});

test("CNPJ/CPF numérico vira texto com zero à esquerda (sem notação científica)", async (t) => {
  const rows = linhasCte(dias(30, 29, 28, 27));
  const iDoc = HEADER_CTE.indexOf("CNPJ/CPF Emitente");
  rows[0][iDoc] = 44555666000172; // CNPJ como número, igual ao relatório da SEFAZ
  rows[1][iDoc] = "01234567000189"; // CNPJ começando com zero, vem como texto
  rows[2][iDoc] = 1234567000189; // CNPJ que perdeu o zero
  rows[3][iDoc] = 1234567890; // CPF que perdeu o zero
  const r = rodar(t, [{ nome: nomeCte(0), rows }]);
  assert.equal(r.status, 0, JSON.stringify(r.eventos));
  const { dados, col } = await dadosDaSaida(r.out);
  assert.deepEqual(
    dados.map((d) => d[col("CNPJ/CPF Emitente")]),
    ["44555666000172", "01234567000189", "01234567000189", "01234567890"],
  );
});
