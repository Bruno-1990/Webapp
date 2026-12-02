import { describe, expect, it } from "vitest";
import {
  CONCATENADOR_CNPJS_DIFERENTES_MSG,
  CONCATENADOR_DOCUMENTOS_MISTURADOS_MSG,
  CONCATENADOR_TIPOS_MISTURADOS_MSG,
  checkConcatenadorCompatibilidade,
  detectNfeRelatorioTipo,
  detectSefazDocumentoTipo,
  detectSefazRelatorio,
} from "../src/index.js";

const CTE_TOMADOR =
  "11222333000181_CTEs_Tomador_periodo_01-11-2026_a_30-11-2026 (3).xlsx";
const CTE_TOMADOR_2 = "11222333000181_CTEs_Tomador_periodo_01-11-2026_a_30-11-2026.xlsx";
const NFE_EMITENTE = "11222333000181_NFEs_Emitente_periodo_01-11-2026_a_30-11-2026.xlsx";
const NFE_EMITENTE_2 =
  "11222333000181_NFEs_Emitente_periodo_01-11-2026_a_30-11-2026 (1).xlsx";
const NFE_DEST = "11222333000181_NFEs_Destinatário_periodo_01-11-2026_a_30-11-2026.xlsx";

describe("detectSefazRelatorio", () => {
  it("lê CT-e Tomador", () => {
    expect(detectSefazRelatorio(CTE_TOMADOR)).toEqual({
      documento: "cte",
      papel: "tomador",
      papelRotulo: "Tomador",
    });
    expect(detectSefazDocumentoTipo(CTE_TOMADOR)).toBe("cte");
  });

  it("lê NF-e Emitente e Destinatário (inclusive acento corrompido)", () => {
    expect(detectSefazRelatorio(NFE_EMITENTE)?.documento).toBe("nfe");
    expect(detectSefazRelatorio(NFE_EMITENTE)?.papel).toBe("emitente");
    expect(detectSefazRelatorio(NFE_DEST)?.papel).toBe("destinatario");
    for (const corrompido of ["DestinatxE1rio", "Destinat%E1rio", "Destinat\xE1rio", "DestinatÃ¡rio"]) {
      const nome = `11222333000181_NFEs_${corrompido}_periodo_01-11-2026_a_30-11-2026.xlsx`;
      expect(detectSefazRelatorio(nome)?.papel, corrompido).toBe("destinatario");
    }
  });

  it("tolera outros papéis de CT-e", () => {
    expect(detectSefazRelatorio("1_CTEs_Remetente_periodo_x.xlsx")?.papel).toBe("remetente");
    expect(detectSefazRelatorio("1_CTEs_Expedidor_periodo_x.xlsx")?.papel).toBe("expedidor");
    expect(detectSefazRelatorio("1_CTEs_Recebedor_periodo_x.xlsx")?.papel).toBe("recebedor");
    const novo = detectSefazRelatorio("1_CTEs_Subcontratado_periodo_x.xlsx");
    expect(novo).toEqual({ documento: "cte", papel: "outro", papelRotulo: "Subcontratado" });
  });

  it("nome genérico não vira documento nem papel", () => {
    expect(detectSefazRelatorio("Planilha 1.xlsx")).toBeNull();
    // "junho" não é papel: fora do formato da SEFAZ (sem _periodo_).
    expect(detectSefazRelatorio("relatorio_nfe_junho.xlsx")).toEqual({
      documento: "nfe",
      papel: null,
      papelRotulo: null,
    });
  });

  it("detectNfeRelatorioTipo segue como antes (retrocompatível)", () => {
    expect(detectNfeRelatorioTipo(NFE_EMITENTE)).toBe("emitente");
    expect(detectNfeRelatorioTipo(NFE_DEST)).toBe("destinatario");
    expect(detectNfeRelatorioTipo(CTE_TOMADOR)).toBeNull();
  });
});

describe("checkConcatenadorCompatibilidade", () => {
  it("aceita partes do mesmo relatório de CT-e", () => {
    const r = checkConcatenadorCompatibilidade([CTE_TOMADOR, CTE_TOMADOR_2]);
    expect(r.ok).toBe(true);
    expect(r.mensagem).toBeNull();
    expect(r.documentos).toEqual(["cte"]);
    expect(r.tipos).toEqual(["tomador"]);
  });

  it("aceita partes do mesmo relatório de NF-e", () => {
    const r = checkConcatenadorCompatibilidade([NFE_EMITENTE, NFE_EMITENTE_2]);
    expect(r.ok).toBe(true);
  });

  it("barra NFEs_Emitente + CTEs_Tomador como documentos misturados", () => {
    const r = checkConcatenadorCompatibilidade([NFE_EMITENTE, CTE_TOMADOR]);
    expect(r.ok).toBe(false);
    expect(r.problemas).toEqual(["documentos_misturados"]);
    expect(r.mensagem).toBe(CONCATENADOR_DOCUMENTOS_MISTURADOS_MSG);
    expect(r.documentos.sort()).toEqual(["cte", "nfe"]);
  });

  it("barra NFEs_Emitente + CTEs_Emitente (mesmo papel, documentos diferentes)", () => {
    const r = checkConcatenadorCompatibilidade([
      NFE_EMITENTE,
      "11222333000181_CTEs_Emitente_periodo_01-11-2026_a_30-11-2026.xlsx",
    ]);
    expect(r.ok).toBe(false);
    expect(r.problemas).toEqual(["documentos_misturados"]);
  });

  it("barra Emitente + Destinatário de NF-e como tipos misturados", () => {
    const r = checkConcatenadorCompatibilidade([NFE_EMITENTE, NFE_DEST]);
    expect(r.ok).toBe(false);
    expect(r.problemas).toEqual(["tipos_misturados"]);
    expect(r.mensagem).toBe(CONCATENADOR_TIPOS_MISTURADOS_MSG);
  });

  it("barra papéis diferentes de CT-e", () => {
    const r = checkConcatenadorCompatibilidade([
      CTE_TOMADOR,
      "11222333000181_CTEs_Remetente_periodo_01-11-2026_a_30-11-2026.xlsx",
    ]);
    expect(r.problemas).toEqual(["tipos_misturados"]);
  });

  it("barra CNPJs diferentes", () => {
    const r = checkConcatenadorCompatibilidade([
      CTE_TOMADOR,
      "35060827000175_CTEs_Tomador_periodo_01-11-2026_a_30-11-2026.xlsx",
    ]);
    expect(r.problemas).toEqual(["cnpjs_diferentes"]);
    expect(r.mensagem).toBe(CONCATENADOR_CNPJS_DIFERENTES_MSG);
    expect(r.cnpjs).toHaveLength(2);
  });

  it("acumula problemas e junta as mensagens", () => {
    const r = checkConcatenadorCompatibilidade([
      NFE_EMITENTE,
      "35060827000175_CTEs_Tomador_periodo_01-11-2026_a_30-11-2026.xlsx",
    ]);
    expect(r.problemas).toEqual(["cnpjs_diferentes", "documentos_misturados"]);
    expect(r.mensagem).toBe(
      `${CONCATENADOR_CNPJS_DIFERENTES_MSG} ${CONCATENADOR_DOCUMENTOS_MISTURADOS_MSG}`,
    );
  });

  it("ignora nomes genéricos", () => {
    expect(checkConcatenadorCompatibilidade(["parte 1.xlsx", "parte 2.csv"]).ok).toBe(true);
    expect(checkConcatenadorCompatibilidade([CTE_TOMADOR, "parte 2.xlsx"]).ok).toBe(true);
    expect(checkConcatenadorCompatibilidade([NFE_EMITENTE, "parte 2.xlsx"]).ok).toBe(true);
  });

  it("nome só com papel (sem NFEs/CTEs) ainda é comparado no lote de um documento", () => {
    const r = checkConcatenadorCompatibilidade([NFE_EMITENTE, "Relatorio_Destinatario_junho.xlsx"]);
    expect(r.problemas).toEqual(["tipos_misturados"]);
  });
});
