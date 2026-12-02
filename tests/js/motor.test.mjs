// Testes do motor JavaScript (node --test tests/js/).
// 1) confere cotação, duration e convexidade contra os casos gerados pelo Python;
// 2) confere invariantes da análise de posição com os dados gerados em site/data.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import { du, isoToDay, nextBD } from "../../site/assets/js/calendario.js";
import { cotacao, makeTitulo } from "../../site/assets/js/titulos.js";
import { analisar, SerieVNA } from "../../site/assets/js/analise.js";
import { svensson } from "../../site/assets/js/ettj.js";

const raiz = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const ler = (p) => JSON.parse(readFileSync(join(raiz, p), "utf-8"));
const casos = ler("tests/fixtures/casos.json");

test("cotação, duration e convexidade iguais às do Python", () => {
  for (const c of casos.precificacao) {
    const t = makeTitulo(c.tipo, c.vencimento);
    const r = cotacao(t, c.liq, c.asof, c.taxa);
    // erro relativo, mas aceitando cotação 0 (liquidação no vencimento: não há fluxo a descontar)
    assert.ok(Math.abs(r.cot - c.cot) <= 1e-12 * Math.max(1, Math.abs(c.cot)), `${c.tipo} ${c.vencimento}: ${r.cot} x ${c.cot}`);
    assert.ok(Math.abs(r.mac - c.mac) < 1e-9);
    assert.ok(Math.abs(r.conv - c.conv) < 1e-8);
  }
});

test("liquidação no vencimento: cotação e duration zero", () => {
  const t = makeTitulo("Tesouro Prefixado", "2007-10-01");
  const r = cotacao(t, isoToDay("2007-10-01"), isoToDay("2007-09-28"), 0.1113);
  assert.deepEqual([r.cot, r.mac, r.mod, r.conv], [0, 0, 0, 0]);
});

test("dias úteis iguais aos do Python", () => {
  for (const c of casos.dias_uteis) assert.equal(du(c.a, c.b, c.a), c.du);
  assert.equal(du(isoToDay("2026-11-27"), isoToDay("2029-01-01")), 523);
  assert.equal(nextBD(isoToDay("2026-11-13")), isoToDay("2026-11-16"));
});

test("Svensson reproduz o vértice de 252 du da ANBIMA (27/11/2026)", () => {
  const p = { b1: 0.132601025358234, b2: 0.00543375924875226, b3: -0.0165364788234663, b4: 0.042056863390048, l1: 0.974038114617457, l2: 0.229587239784423 };
  assert.ok(Math.abs(svensson(p, 1) * 100 - 13.5898) < 1e-3);
});

const temDados = existsSync(join(raiz, "site/data/meta.json"));

test("análise: LTN vencida rende exatamente a taxa contratada", { skip: !temDados }, () => {
  const vna = new SerieVNA(ler("site/data/vna.json"));
  const serie = ler("site/data/titulos/LTN_2021-01-01.json");
  const t = makeTitulo("Tesouro Prefixado", "2021-01-01");
  const i = serie.d.indexOf(isoToDay("2017-03-01"));
  const res = analisar({ titulo: t, serie, vna, iCompra: i, taxaManual: 10.5, dataFim: isoToDay("2021-01-04"), valorInvestido: 10000 });
  assert.ok(res.vencido);
  assert.ok(Math.abs(res.resumo.rC - (1000 / res.compra.p0 - 1)) < 1e-12);
  assert.ok(Math.abs(res.resumo.rCa - 0.105) < 1e-6);
});

test("análise: curva começa no PU de compra e não há NaN (NTN-B 2035)", { skip: !temDados }, () => {
  const meta = ler("site/data/meta.json");
  const vna = new SerieVNA(ler("site/data/vna.json"));
  const serie = ler("site/data/titulos/NTNB_2035-05-15.json");
  const t = makeTitulo("Tesouro IPCA+ com Juros Semestrais", "2035-05-15");
  const i = serie.d.findIndex((d) => d >= isoToDay("2023-11-28"));
  const res = analisar({ titulo: t, serie, vna, iCompra: i, dataFim: isoToDay(meta.data_ultima), valorInvestido: 10000 });
  assert.ok(Math.abs(res.linhas[0].curva / res.compra.p0 - 1) < 2e-3);
  for (const l of res.linhas) {
    for (const k of ["curva", "mercado", "rC", "rM", "selic", "ipca", "mac", "mod"]) assert.ok(Number.isFinite(l[k]), k);
  }
  // soma dos valores presentes dos fluxos remanescentes = PU de mercado do dia
  const ult = res.linhas[res.linhas.length - 1];
  assert.ok(Math.abs(res.fluxos.total / ult.mercado - 1) < 1e-3);
  // cupons de 2,9563% do VNA a cada semestre
  for (const e of res.eventos) assert.ok(Math.abs(e.unit / vna.valor("IPCA", e.d) - (Math.sqrt(1.06) - 1)) < 1e-9);
});
