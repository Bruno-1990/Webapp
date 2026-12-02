// Casos de regressão do caminho de Notas/genérico. A referência
// (referencia-regressao.json) foi gravada com o cli.mjs ANTERIOR ao caminho CT-e:
// o caminho atual tem de produzir exatamente o mesmo `done` e as mesmas células.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { HEADER_NFE, escreverXlsx, linhasNfe } from "./helpers.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));

export const CASOS = {
  /** Parte 1 (#1..2000) e parte 2 (#2001..3683) enviadas fora de ordem. */
  "nfe-duas-partes": (dir) => {
    const p1 = escreverXlsx(path.join(dir, "SEFAZ NFEs parte 1.xlsx"), {
      titulo: "NFEs Emitidas",
      header: HEADER_NFE,
      rows: linhasNfe(2000, { inicio: 1, seed: 11 }),
    });
    const p2 = escreverXlsx(path.join(dir, "SEFAZ NFEs parte 2.xlsx"), {
      titulo: "NFEs Emitidas",
      header: HEADER_NFE,
      rows: linhasNfe(1683, { inicio: 2001, seed: 12 }),
    });
    return [p2, p1];
  },

  /** Sobreposição (#9,#10 repetidos), salto (#20 → #25), linhas em branco,
   *  célula fora do cabeçalho e colunas em outra ordem num dos arquivos. */
  "nfe-com-avisos": (dir) => {
    const a = escreverXlsx(path.join(dir, "notas a.xlsx"), {
      titulo: "NFEs Emitidas",
      header: HEADER_NFE,
      rows: linhasNfe(10, { inicio: 1, seed: 21 }),
    });
    const linhasB = linhasNfe(12, { inicio: 9, seed: 22 });
    linhasB[3] = [...linhasB[3], "", "sobra"];
    const b = escreverXlsx(path.join(dir, "notas b.xlsx"), {
      titulo: "NFEs Emitidas",
      header: HEADER_NFE,
      rows: linhasB,
    });
    // Colunas invertidas (remapeamento por nome) + linhas em branco no meio.
    const linhasC = linhasNfe(6, { inicio: 25, seed: 23 }).map((r) => [...r].reverse());
    linhasC.splice(2, 0, new Array(HEADER_NFE.length).fill(""));
    linhasC.push(new Array(HEADER_NFE.length).fill(""));
    const c = escreverXlsx(path.join(dir, "notas c.xlsx"), {
      titulo: "NFEs Emitidas",
      header: [...HEADER_NFE].reverse(),
      rows: linhasC,
    });
    return [c, a, b];
  },

  /** Planilha genérica, sem "#" nem chave: ordem pelo nome do arquivo. */
  "generico-sem-seq": (dir) => {
    const header = ["Produto", "Quantidade", "Preço"];
    const f10 = escreverXlsx(path.join(dir, "lista f10.xlsx"), {
      titulo: "Estoque",
      header,
      rows: [["Parafuso", 10, 1.5], ["Porca", 4, 0.75]],
    });
    const f2 = escreverXlsx(path.join(dir, "lista f2.xlsx"), {
      titulo: "Estoque",
      header,
      rows: [["Arruela", 7, 0.2]],
    });
    return [f10, f2];
  },

  /** Os dois arquivos de exemplo versionados (exemplo/01), parte 2 primeiro. */
  "exemplo-01": () => [
    path.join(here, "..", "exemplo", "01", "SEFAZ NFEs Emitente parte 2.xlsx"),
    path.join(here, "..", "exemplo", "01", "SEFAZ NFEs Emitente parte 1.xlsx"),
  ],
};
