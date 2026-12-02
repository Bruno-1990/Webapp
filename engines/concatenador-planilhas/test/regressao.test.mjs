// Regressão do caminho de Notas/genérico: a saída tem de ser idêntica à do
// cli.mjs anterior ao caminho CT-e (referencia-regressao.json, gravada com ele).
// Exceção intencional (02/12/2026): o hash de "exemplo-01" foi regravado porque a coluna
// CNPJ/CPF passou a sair como texto com zero à esquerda (antes número, que o Excel mostrava
// em notação científica). Conferido célula a célula: só essa coluna mudou.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CASOS } from "./casos-regressao.mjs";
import { hashSaida, lerSaida, resumoDone, run, tempDir } from "./helpers.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const REFERENCIA = JSON.parse(readFileSync(path.join(here, "referencia-regressao.json"), "utf-8"));

for (const [nome, montar] of Object.entries(CASOS)) {
  test(`regressão: ${nome} sai igual à versão anterior`, async (t) => {
    const dir = tempDir(t);
    const out = path.join(dir, "saida.xlsx");
    const r = run(montar(dir), out);
    assert.equal(r.status, 0, JSON.stringify(r.eventos) + r.stderr);

    const { tipo, porArquivo, ...antigo } = resumoDone(r.done);
    assert.deepEqual(antigo, REFERENCIA[nome].done);
    assert.ok(["nfe", "generico"].includes(tipo));
    assert.deepEqual(
      porArquivo.map((p) => p.nome),
      r.done.ordem,
    );
    assert.equal(
      porArquivo.reduce((s, p) => s + p.linhas, 0),
      r.done.linhas,
    );

    const saida = await lerSaida(out);
    assert.equal(saida.aoa.length, REFERENCIA[nome].linhasPlanilha);
    assert.equal(hashSaida(saida), REFERENCIA[nome].hash, "células diferentes da versão anterior");
  });
}

test("NF-e em duas partes fora de ordem: 3683 linhas, # intacta 1..3683", async (t) => {
  const dir = tempDir(t);
  const out = path.join(dir, "saida.xlsx");
  const r = run(CASOS["nfe-duas-partes"](dir), out);
  assert.equal(r.status, 0, JSON.stringify(r.eventos));
  assert.equal(r.done.linhas, 3683);
  assert.equal(r.done.tipo, "nfe");
  assert.equal(r.done.criterio, "coluna #");
  assert.deepEqual(r.done.avisos, []);
  assert.deepEqual(r.done.porArquivo, [
    { nome: "SEFAZ NFEs parte 1.xlsx", linhas: 2000, tipo: "nfe" },
    { nome: "SEFAZ NFEs parte 2.xlsx", linhas: 1683, tipo: "nfe" },
  ]);

  const { aoa } = await lerSaida(out);
  assert.equal(aoa[0][0], "NFEs Emitidas");
  assert.equal(aoa[1].length, 11, "Notas não ganham colunas de origem");
  const dados = aoa.slice(2);
  assert.ok(dados.every((linha, i) => linha[0] === i + 1));
});
