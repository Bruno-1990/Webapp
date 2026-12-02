// Utilitários dos testes: fixtures sintéticas (dados fictícios, CNPJ 11222333000181),
// execução do cli.mjs de verdade e leitura da planilha gerada.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as XLSX from "xlsx";
import ExcelJS from "exceljs";

const here = path.dirname(fileURLToPath(import.meta.url));
export const CLI = path.join(here, "..", "cli.mjs");

export const CNPJ_FICTICIO = "11222333000181";

export const HEADER_NFE = [
  "#",
  "Chave Acesso",
  "CNPJ/CPF Destinatário",
  "Num.",
  "Data Emissão",
  "Situação",
  "Valor Total",
  "Base Calculo Icms",
  "Valor Icms",
  "Base Calculo Icms ST",
  "Valor Icms St",
];

export const HEADER_CTE = [
  "#",
  "Chave Acesso",
  "CNPJ/CPF Emitente",
  "UF Emitente",
  "Num.",
  "Data Emissão",
  "Situação",
];

/** PRNG determinístico (mulberry32) — fixtures idênticas a cada execução. */
export function prng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** DV módulo 11 da chave de acesso (pesos 2..9 da direita para a esquerda). */
export function dvModulo11(base43) {
  let soma = 0;
  let peso = 2;
  for (let i = base43.length - 1; i >= 0; i--) {
    soma += Number(base43[i]) * peso;
    peso = peso === 9 ? 2 : peso + 1;
  }
  const resto = soma % 11;
  return resto < 2 ? 0 : 11 - resto;
}

/** Chave sintética de 44 dígitos: cUF AAMM CNPJ mod série nNF tpEmis cNF DV. */
export function chave({ modelo, numero, serie = 1, aamm = "2611", uf = "32", cnpj = CNPJ_FICTICIO, codigo = 0 }) {
  const base =
    String(uf).padStart(2, "0") +
    aamm +
    cnpj +
    String(modelo).padStart(2, "0") +
    String(serie).padStart(3, "0") +
    String(numero).padStart(9, "0") +
    "1" +
    String(codigo).padStart(8, "0");
  if (base.length !== 43) throw new Error(`chave base com ${base.length} dígitos`);
  return base + dvModulo11(base);
}

const dd = (n) => String(n).padStart(2, "0");
export const dataTexto = (dia, mes = 11, ano = 2026) => `${dd(dia)}/${dd(mes)}/${ano}`;

/** Linhas de um relatório de NF-e (tipos iguais aos do export real da SEFAZ). */
export function linhasNfe(n, { inicio = 1, seed = 1, numeroBase = 100000 } = {}) {
  const rnd = prng(seed);
  const rows = [];
  for (let i = 0; i < n; i++) {
    const seq = inicio + i;
    const num = numeroBase + seq;
    const valor = Math.round(rnd() * 100000) / 100;
    const base = Math.round(valor * 0.7 * 100) / 100;
    rows.push([
      seq,
      chave({ modelo: 55, numero: num, codigo: seq }),
      rnd() < 0.5 ? "00011122233" : CNPJ_FICTICIO,
      num,
      dataTexto(30 - Math.floor((seq - 1) / 150) % 30),
      rnd() < 0.05 ? "Cancelado" : "Aprovado",
      valor,
      base,
      Math.round(base * 0.12 * 100) / 100,
      0,
      0,
    ]);
  }
  return rows;
}

/** Linhas de um relatório de CT-e: "#" recomeçando em 1 e as datas dadas (uma por linha). */
export function linhasCte(datas, { numeroBase = 500000, serie = 1, modelo = 57, chaves } = {}) {
  return datas.map((d, i) => {
    const num = numeroBase + i;
    return [
      i + 1,
      chaves ? chaves[i] : chave({ modelo, numero: num, serie, codigo: num }),
      CNPJ_FICTICIO,
      "ES",
      num,
      d,
      "Aprovado",
    ];
  });
}

/** Grava um relatório no formato SEFAZ: título em A1, cabeçalho na linha 2. */
export function escreverXlsx(file, { titulo = "CTEs Emitidas", header, rows, sheetName = "Sheet1" }) {
  const aoa = [[titulo, ...new Array(header.length - 1).fill("")], header, ...rows];
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, sheetName);
  // Build ESM do SheetJS não tem `fs` embutido: grava o buffer à mão.
  writeFileSync(file, XLSX.write(wb, { type: "buffer", bookType: "xlsx" }));
  return file;
}

/** Diretório temporário do sistema, removido no fim do teste. */
export function tempDir(t, prefixo = "concatenador-") {
  const dir = mkdtempSync(path.join(tmpdir(), prefixo));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

export function escreverTexto(file, texto, encoding = "latin1") {
  writeFileSync(file, texto, encoding);
  return file;
}

/** Roda o cli.mjs de verdade e devolve os eventos JSON do stdout. */
export function run(inputs, output) {
  const r = spawnSync(process.execPath, [CLI, "--input", ...inputs, "--output", output], {
    encoding: "utf-8",
    maxBuffer: 64 * 1024 * 1024,
  });
  const eventos = (r.stdout ?? "")
    .split("\n")
    .filter((l) => l.startsWith("{"))
    .map((l) => JSON.parse(l));
  return {
    status: r.status,
    stderr: r.stderr,
    eventos,
    done: eventos.find((e) => e.kind === "done"),
    erro: eventos.find((e) => e.kind === "error"),
  };
}

function valorCelula(v) {
  if (v === null || v === undefined) return "";
  if (v instanceof Date) return { data: v.toISOString() };
  if (typeof v === "object" && "richText" in v) return v.richText.map((p) => p.text).join("");
  return v;
}

/** Lê a 1ª aba da saída com ExcelJS: nome da aba, matriz de valores e a planilha. */
export async function lerSaida(output) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(output);
  const ws = wb.worksheets[0];
  const largura = ws.columnCount;
  const aoa = [];
  for (let r = 1; r <= ws.rowCount; r++) {
    const row = ws.getRow(r);
    const linha = [];
    for (let c = 1; c <= largura; c++) linha.push(valorCelula(row.getCell(c).value));
    aoa.push(linha);
  }
  return { ws, sheetName: ws.name, aoa };
}

/** Impressão digital estável da saída (aba + todas as células). */
export function hashSaida({ sheetName, aoa }) {
  return createHash("sha256").update(JSON.stringify({ sheetName, aoa })).digest("hex");
}

/** Campos do `done` que dependem só do conteúdo (sem o caminho de saída). */
export function resumoDone(done) {
  const { output, ...resto } = done;
  return resto;
}
