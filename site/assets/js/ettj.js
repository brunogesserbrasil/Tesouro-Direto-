// Estrutura a termo das taxas de juros (ETTJ) da ANBIMA — modelo de Svensson.
// r(τ) = β1 + β2·(1−e^(−λ1τ))/(λ1τ) + β3·[(1−e^(−λ1τ))/(λ1τ) − e^(−λ1τ)]
//        + β4·[(1−e^(−λ2τ))/(λ2τ) − e^(−λ2τ)],  τ em anos (du/252), taxa exponencial 252.

import { isoToDay } from "./calendario.js";
import { cotacaoPorCurva, taxaPorCotacao } from "./titulos.js";

export function svensson(p, anos) {
  const t = Math.max(anos, 1 / 252);
  const e1 = Math.exp(-p.l1 * t), e2 = Math.exp(-p.l2 * t);
  const f1 = (1 - e1) / (p.l1 * t);
  const f3 = (1 - e2) / (p.l2 * t) - e2;
  return p.b1 + p.b2 * f1 + p.b3 * (f1 - e1) + p.b4 * f3;
}

export function prepararETTJ(lista) {
  return (lista || []).map((e) => ({ ...e, dia: isoToDay(e.data) })).sort((a, b) => a.dia - b.dia);
}

/** Curva aplicável ao título: prefixada (LTN, NTN-F) ou real IPCA (família NTN-B). */
export function curvaDoTitulo(t) {
  if (!t.indexador) return "pre";
  if (t.indexador === "IPCA") return "ipca";
  return null;
}

/**
 * Preço teórico pela ETTJ e spread da taxa do Tesouro sobre a curva.
 * base: VN (1000) ou VNA na data; puMercado e taxaVenda (% a.a.) do Tesouro na data.
 */
export function compararComETTJ(t, e, base, puMercado, taxaVenda) {
  const chave = curvaDoTitulo(t);
  if (!chave || !e?.params?.[chave]) return null;
  const p = e.params[chave];
  const cot = cotacaoPorCurva(t, e.dia, e.dia, (n) => svensson(p, n / 252));
  const puTeorico = base * cot;
  const taxaEquiv = taxaPorCotacao(t, e.dia, e.dia, cot, taxaVenda / 100);
  return {
    data: e.data, curva: chave, puTeorico, taxaEquiv: taxaEquiv * 100,
    spreadBps: (taxaVenda / 100 - taxaEquiv) * 1e4,
    difPU: puMercado / puTeorico - 1,
  };
}
