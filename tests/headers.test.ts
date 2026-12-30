import { describe, expect, it } from "vitest";
import {
  assertValidHeaders,
  formatHeaderLines,
  parseHeaderLines,
  parseHeadersInput,
  parseHeadersLenient,
} from "../src/headers";

describe("parseHeaderLines (formato do formulário)", () => {
  it("parses name: value lines and ignores blanks/comments", () => {
    const text = [
      "# comentário",
      "",
      "Authorization: Bearer abc",
      "X-Trace-Id: 42",
      "  Content-Type  :  application/json  ",
    ].join("\n");
    expect(parseHeaderLines(text)).toEqual({
      Authorization: "Bearer abc",
      "X-Trace-Id": "42",
      "Content-Type": "application/json",
    });
  });

  it("keeps colons inside the value", () => {
    expect(parseHeaderLines("X-Url: https://example.com:8443/a:b")).toEqual({
      "X-Url": "https://example.com:8443/a:b",
    });
  });

  it("rejects a line without a colon", () => {
    expect(() => parseHeaderLines("SemDoisPontos")).toThrow(/inválida/);
  });

  it("rejects invalid names and duplicates (case-insensitive)", () => {
    expect(() => parseHeaderLines("Nome Inválido: x")).toThrow(/inválido/);
    expect(() => parseHeaderLines("X-A: 1\nx-a: 2")).toThrow(/duplicado/);
  });

  it("rejects values with line breaks", () => {
    expect(() => parseHeaderLines("X-A: a\rb")).toThrow(/quebra de linha/);
  });
});

describe("formatHeaderLines", () => {
  it("renders stored headers back as lines (round-trip)", () => {
    const headers = { Authorization: "Bearer tok", "X-App": "pingtron" };
    expect(parseHeaderLines(formatHeaderLines(headers))).toEqual(headers);
    expect(formatHeaderLines({})).toBe("");
  });
});

describe("assertValidHeaders", () => {
  it("enforces the header count limit", () => {
    const many = Object.fromEntries(Array.from({ length: 21 }, (_, i) => [`X-${i}`, "v"]));
    expect(() => assertValidHeaders(many)).toThrow(/máximo 20/);
  });

  it("enforces the value length limit", () => {
    expect(() => assertValidHeaders({ "X-Big": "a".repeat(2049) })).toThrow(/excede/);
  });
});

describe("parseHeadersInput (payload da API)", () => {
  it("accepts object and JSON string, empty means none", () => {
    expect(parseHeadersInput({ "X-A": "1" })).toEqual({ "X-A": "1" });
    expect(parseHeadersInput('{"X-A":"1"}')).toEqual({ "X-A": "1" });
    expect(parseHeadersInput(undefined)).toEqual({});
    expect(parseHeadersInput(null)).toEqual({});
    expect(parseHeadersInput("")).toEqual({});
  });

  it("rejects invalid JSON and non-objects", () => {
    expect(() => parseHeadersInput("{não-json")).toThrow(/JSON válido/);
    expect(() => parseHeadersInput("[1,2]")).toThrow(/objeto JSON/);
    expect(() => parseHeadersInput(42)).toThrow(/objeto JSON/);
  });

  it("rejects illegal header names on write", () => {
    expect(() => parseHeadersInput({ "Bad Header": "x" })).toThrow(/inválido/);
    expect(() => parseHeadersInput({ "Bad\tHeader": "x" })).toThrow(/inválido/);
    expect(() => parseHeadersInput({ "Bad:Header": "x" })).toThrow(/inválido/);
    expect(() => parseHeadersInput({ "": "x" })).toThrow(/vazio/);
    expect(parseHeadersInput({ "X-Custom_Header~1": "ok" })).toEqual({ "X-Custom_Header~1": "ok" });
  });
});

describe("parseHeadersLenient (runtime dos checks)", () => {
  it("drops invalid entries instead of throwing", () => {
    const raw = JSON.stringify({
      "X-Ok": "v",
      "Bad Header": "x",
      "X-Num": 42,
      "X-NL": "a\nb",
    });
    expect(parseHeadersLenient(raw)).toEqual({ "X-Ok": "v" });
  });

  it("returns {} for garbage", () => {
    expect(parseHeadersLenient("não-json")).toEqual({});
    expect(parseHeadersLenient(null)).toEqual({});
    expect(parseHeadersLenient(undefined)).toEqual({});
  });
});
