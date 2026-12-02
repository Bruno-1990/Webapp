// Detecção do tipo de documento por arquivo e regra do lote.
import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import {
  HEADER_CTE,
  HEADER_NFE,
  chave,
  dataTexto,
  escreverXlsx,
  linhasCte,
  linhasNfe,
  run,
  tempDir,
} from "./helpers.mjs";

// Cabeçalho neutro: não sugere NF-e nem CT-e (sem "UF Emitente" nem "Valor Total").
const HEADER_NEUTRO = ["#", "Chave Acesso", "Num.", "Data Emissão"];

function neutras(n, { modelo, numeroBase = 1000, chaveFn } = {}) {
  return Array.from({ length: n }, (_, i) => [
    i + 1,
    chaveFn ? chaveFn(i) : chave({ modelo, numero: numeroBase + i }),
    numeroBase + i,
    dataTexto(30 - i),
  ]);
}

function rodar(t, arquivos) {
  const dir = tempDir(t);
  const inputs = arquivos.map(({ nome, ...spec }) => escreverXlsx(path.join(dir, nome), spec));
  return run(inputs, path.join(dir, "saida.xlsx"));
}

test("CT-e pela chave (modelo 57), sem pista no nome nem no cabeçalho", (t) => {
  const r = rodar(t, [{ nome: "relatorio.xlsx", header: HEADER_NEUTRO, rows: neutras(3, { modelo: 57 }) }]);
  assert.equal(r.status, 0, JSON.stringify(r.eventos));
  assert.equal(r.done.tipo, "cte");
  assert.equal(r.done.criterio, "datas de emissão (CT-e)");
  assert.deepEqual(r.done.porArquivo, [{ nome: "relatorio.xlsx", linhas: 3, tipo: "cte" }]);
});

test("NF-e pela chave (modelo 55) segue o caminho de sempre", (t) => {
  const r = rodar(t, [{ nome: "relatorio.xlsx", header: HEADER_NEUTRO, rows: neutras(3, { modelo: 55 }) }]);
  assert.equal(r.status, 0, JSON.stringify(r.eventos));
  assert.equal(r.done.tipo, "nfe");
  assert.equal(r.done.criterio, "coluna #");
});

test("NFC-e (65) conta como NF-e e CT-e OS (67) como CT-e", (t) => {
  const a = rodar(t, [{ nome: "a.xlsx", header: HEADER_NEUTRO, rows: neutras(2, { modelo: 65 }) }]);
  assert.equal(a.done.tipo, "nfe");
  const b = rodar(t, [{ nome: "b.xlsx", header: HEADER_NEUTRO, rows: neutras(2, { modelo: 67 }) }]);
  assert.equal(b.done.tipo, "cte");
});

test("sem chave utilizável, o cabeçalho decide", (t) => {
  const semChave = (header) =>
    linhasCte([dataTexto(30), dataTexto(29)]).map((r) => {
      const linha = new Array(header.length).fill("x");
      linha[0] = r[0];
      linha[header.indexOf("Chave Acesso")] = "";
      linha[header.indexOf("Data Emissão")] = r[5];
      return linha;
    });
  const cte = rodar(t, [{ nome: "relatorio.xlsx", header: HEADER_CTE, rows: semChave(HEADER_CTE) }]);
  assert.equal(cte.status, 0, JSON.stringify(cte.eventos));
  assert.equal(cte.done.tipo, "cte");
  const nfe = rodar(t, [{ nome: "relatorio.xlsx", header: HEADER_NFE, rows: semChave(HEADER_NFE) }]);
  assert.equal(nfe.done.tipo, "nfe");
});

test("sem chave nem cabeçalho, o nome do arquivo decide", (t) => {
  const header = ["#", "Documento", "Data Emissão"];
  const rows = [[1, "A", dataTexto(30)], [2, "B", dataTexto(29)]];
  const cte = rodar(t, [{ nome: "123_CTEs_Tomador.xlsx", header, rows }]);
  assert.equal(cte.done.tipo, "cte");
  const nfe = rodar(t, [{ nome: "123_NFEs_Emitente.xlsx", header, rows }]);
  assert.equal(nfe.done.tipo, "nfe");
  const gen = rodar(t, [{ nome: "lista.xlsx", header, rows }]);
  assert.equal(gen.done.tipo, "generico");
});

test("nome contradiz a chave: vence a chave, com aviso", (t) => {
  const r = rodar(t, [
    { nome: "123_NFEs_Emitente.xlsx", header: HEADER_NEUTRO, rows: neutras(3, { modelo: 57 }) },
  ]);
  assert.equal(r.status, 0, JSON.stringify(r.eventos));
  assert.equal(r.done.tipo, "cte");
  const aviso = r.done.avisos.find((a) => a.titulo === "Nome do arquivo não bate com o conteúdo");
  assert.ok(aviso, JSON.stringify(r.done.avisos));
  assert.match(aviso.detalhe, /NF-e.*CT-e/);
});

test("NF-e e CT-e misturadas no mesmo arquivo é erro", (t) => {
  const r = rodar(t, [
    {
      nome: "misturado.xlsx",
      header: HEADER_NEUTRO,
      rows: neutras(4, { chaveFn: (i) => chave({ modelo: i < 2 ? 55 : 57, numero: 10 + i }) }),
    },
  ]);
  assert.equal(r.status, 1);
  assert.match(r.erro.message, /misturado\.xlsx.*NF-e \(2\).*CT-e \(2\)/);
});

test("chave numérica (perdeu dígitos) não conta como sinal", (t) => {
  // Chave de NF-e gravada como número: se contasse, o tipo seria nfe.
  const rows = neutras(3, { modelo: 55 }).map((r) => [r[0], Number(r[1]), r[2], r[3]]);
  const r = rodar(t, [{ nome: "123_CTEs_Tomador.xlsx", header: HEADER_NEUTRO, rows }]);
  assert.equal(r.status, 0, JSON.stringify(r.eventos));
  assert.equal(r.done.tipo, "cte", "sem chave válida, o nome decide");
  assert.ok(!r.done.avisos.some((a) => a.titulo === "Nome do arquivo não bate com o conteúdo"));
});

test("coluna de chave achada pelo conteúdo quando o cabeçalho não diz", (t) => {
  const header = ["#", "Identificador", "Data Emissão"];
  const rows = neutras(3, { modelo: 57 }).map((r) => [r[0], r[1], r[3]]);
  const r = rodar(t, [{ nome: "relatorio.xlsx", header, rows }]);
  assert.equal(r.done.tipo, "cte");
});

test("lote misto NF-e + CT-e é erro resumido (< 500 caracteres)", (t) => {
  const longo = (i, tipo) =>
    `11222333000181_${tipo}_Destinatario_periodo_01-11-2026_a_30-11-2026_relatorio_completo (${i}).xlsx`;
  const arquivos = [];
  for (let i = 0; i < 5; i++) {
    arquivos.push({ nome: longo(i, "CTEs"), header: HEADER_CTE, rows: linhasCte([dataTexto(30 - i)], { numeroBase: 1000 * (i + 1) }) });
  }
  for (let i = 0; i < 4; i++) {
    arquivos.push({ nome: longo(i, "NFEs"), titulo: "NFEs Emitidas", header: HEADER_NFE, rows: linhasNfe(2, { inicio: 1 + 2 * i, seed: i }) });
  }
  const r = rodar(t, arquivos);
  assert.equal(r.status, 1);
  const msg = r.erro.message;
  assert.ok(msg.length < 500, `mensagem com ${msg.length} caracteres`);
  assert.match(msg, /Lote misto/);
  assert.match(msg, /4 arquivos de NF-e/);
  assert.match(msg, /5 arquivos de CT-e/);
  assert.doesNotMatch(msg, /Cabeçalho/, "o erro de tipo vem antes do de cabeçalho");
});

test("lote CT-e + genérico é erro", (t) => {
  const r = rodar(t, [
    { nome: "a_CTEs_.xlsx", header: HEADER_CTE, rows: linhasCte([dataTexto(30)]) },
    { nome: "lista.xlsx", header: ["Produto", "Qtd"], rows: [["Parafuso", 1]] },
  ]);
  assert.equal(r.status, 1);
  assert.match(r.erro.message, /1 arquivo de CT-e/);
  assert.match(r.erro.message, /1 arquivo sem tipo identificado/);
});

test("lote NF-e + genérico segue o caminho de sempre", (t) => {
  const header = ["#", "Documento", "Data Emissão"];
  const r = rodar(t, [
    { nome: "a.xlsx", header, rows: [[1, "A", dataTexto(30)]] },
    { nome: "b_NFEs_.xlsx", header, rows: [[2, "B", dataTexto(29)]] },
  ]);
  assert.equal(r.status, 0, JSON.stringify(r.eventos));
  assert.equal(r.done.tipo, "nfe");
  assert.deepEqual(
    r.done.porArquivo.map((p) => p.tipo),
    ["generico", "nfe"],
  );
});
