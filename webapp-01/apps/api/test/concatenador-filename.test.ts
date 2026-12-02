import { describe, expect, it } from "vitest";
import {
  CONCATENADOR_FALLBACK_FILE_NAME,
  buildConcatenadorFileName,
} from "../src/concatenador-filename.js";

describe("buildConcatenadorFileName", () => {
  it("CT-e Tomador: une o período e tira o sufixo (n) do navegador", () => {
    expect(
      buildConcatenadorFileName([
        "11222333000181_CTEs_Tomador_periodo_16-11-2026_a_30-11-2026 (3).xlsx",
        "11222333000181_CTEs_Tomador_periodo_01-11-2026_a_15-11-2026.xlsx",
      ]),
    ).toBe("11222333000181_CTEs_Tomador_periodo_01-11-2026_a_30-11-2026.xlsx");
  });

  it("NF-e Emitente continua igual", () => {
    expect(
      buildConcatenadorFileName([
        "11222333000181_NFEs_Emitente_periodo_01-11-2026_a_30-11-2026.xlsx",
        "11222333000181_NFEs_Emitente_periodo_01-11-2026_a_30-11-2026 (1).xlsx",
      ]),
    ).toBe("11222333000181_NFEs_Emitente_periodo_01-11-2026_a_30-11-2026.xlsx");
  });

  it("NF-e Destinatário com acento corrompido sai normalizado", () => {
    expect(
      buildConcatenadorFileName([
        "11222333000181_NFEs_DestinatxE1rio_periodo_01-11-2026_a_30-11-2026.xlsx",
      ]),
    ).toBe("11222333000181_NFEs_Destinatario_periodo_01-11-2026_a_30-11-2026.xlsx");
  });

  it("prefixos diferentes (NF-e × CT-e) caem no nome genérico", () => {
    expect(
      buildConcatenadorFileName([
        "11222333000181_NFEs_Emitente_periodo_01-11-2026_a_30-11-2026.xlsx",
        "11222333000181_CTEs_Tomador_periodo_01-11-2026_a_30-11-2026.xlsx",
      ]),
    ).toBe(CONCATENADOR_FALLBACK_FILE_NAME);
  });

  it("nome fora do padrão cai no nome genérico", () => {
    expect(buildConcatenadorFileName(["parte 1.xlsx"])).toBe(CONCATENADOR_FALLBACK_FILE_NAME);
  });
});
