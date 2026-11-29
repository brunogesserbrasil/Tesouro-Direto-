// Fluxos de caixa e precificação dos títulos do Tesouro Direto.
// Espelha pipeline/titulos.py (Metodologia ANBIMA de Precificação de TPF, nov/2023).

import { addMonths, du, isoToDay, toDay } from "./calendario.js";

export const TIPOS = {
  "Tesouro Prefixado": { codigo: "LTN", sigla: "LTN", indexador: null, estrutura: "bullet", cupom: 0, parcelas: 1 },
  "Tesouro Prefixado com Juros Semestrais": { codigo: "NTNF", sigla: "NTN-F", indexador: null, estrutura: "semestral", cupom: 0.10, parcelas: 0 },
  "Tesouro IPCA+": { codigo: "NTNBP", sigla: "NTN-B Principal", indexador: "IPCA", estrutura: "bullet", cupom: 0, parcelas: 1 },
  "Tesouro IPCA+ com Juros Semestrais": { codigo: "NTNB", sigla: "NTN-B", indexador: "IPCA", estrutura: "semestral", cupom: 0.06, parcelas: 0 },
  "Tesouro Selic": { codigo: "LFT", sigla: "LFT", indexador: "SELIC", estrutura: "bullet", cupom: 0, parcelas: 1 },
  "Tesouro IGPM+ com Juros Semestrais": { codigo: "NTNC", sigla: "NTN-C", indexador: "IGPM", estrutura: "semestral", cupom: 0.06, parcelas: 0 },
  "Tesouro Renda+ Aposentadoria Extra": { codigo: "RENDA", sigla: "NTN-B1 (Renda+)", indexador: "IPCA", estrutura: "mensal", cupom: 0, parcelas: 240 },
  "Tesouro Educa+": { codigo: "EDUCA", sigla: "NTN-B1 (Educa+)", indexador: "IPCA", estrutura: "mensal", cupom: 0, parcelas: 60 },
};

const CUPOM_EXCECOES = { "NTNC_2031-01-01": 0.12 };
const DESDE = toDay(2000, 1, 1);

/** Cria o título a partir do tipo e do vencimento (ISO) ou de um item de meta.json. */
export function makeTitulo(tipo, vencimentoIso, extra = {}) {
  const spec = TIPOS[tipo];
  if (!spec) throw new Error(`Tipo desconhecido: ${tipo}`);
  const id = `${spec.codigo}_${vencimentoIso}`;
  const t = {
    ...spec, tipo, id, vencimentoIso,
    vencimento: isoToDay(vencimentoIso),
    cupom: CUPOM_EXCECOES[id] ?? spec.cupom,
    escala: 1,
    ...extra,
  };
  t.fluxos = gerarFluxos(t);
  return t;
}

/** Datas (dias) e valores por unidade de VN (R$ 1.000) ou de VNA. */
export function gerarFluxos(t) {
  const datas = [], valores = [];
  if (t.estrutura === "bullet") {
    datas.push(t.vencimento); valores.push(1);
  } else if (t.estrutura === "semestral") {
    const c = Math.pow(1 + t.cupom, 0.5) - 1;
    for (let k = 0; ; k++) {
      const d = addMonths(t.vencimento, -6 * k);
      if (d < DESDE) break;
      datas.push(d); valores.push(c);
    }
    datas.reverse();
    valores[valores.length - 1] += 1;
  } else if (t.estrutura === "mensal") {
    const n = t.parcelas;
    for (let k = n - 1; k >= 0; k--) {
      datas.push(addMonths(t.vencimento, -k)); valores.push(1 / n);
    }
  }
  return { d: Int32Array.from(datas), v: Float64Array.from(valores) };
}

/**
 * Cotação (por unidade de VN/VNA), duration de Macaulay (anos), duration
 * modificada e convexidade, descontando os fluxos posteriores à liquidação.
 * taxa em forma decimal (0,1234 = 12,34% a.a.).
 */
export function cotacao(t, liq, asof, taxa) {
  const { d, v } = t.fluxos;
  const um = 1 + taxa;
  let cot = 0, sT = 0, sC = 0;
  for (let i = 0; i < d.length; i++) {
    if (d[i] <= liq) continue;
    const anos = du(liq, d[i], asof) / 252;
    const pv = v[i] * Math.pow(um, -anos);
    cot += pv; sT += pv * anos; sC += pv * anos * (anos + 1);
  }
  if (cot === 0) return { cot: 0, mac: 0, mod: 0, conv: 0 };
  const mac = sT / cot;
  return { cot, mac, mod: mac / um, conv: sC / cot / (um * um) };
}

/** Detalhamento dos fluxos remanescentes (base da duration de Macaulay). */
export function fluxosRemanescentes(t, liq, asof, taxa, base) {
  const { d, v } = t.fluxos;
  const um = 1 + taxa;
  const linhas = [];
  let total = 0;
  for (let i = 0; i < d.length; i++) {
    if (d[i] <= liq) continue;
    const n = du(liq, d[i], asof);
    const anos = n / 252;
    const valor = v[i] * base;
    const pv = valor * Math.pow(um, -anos);
    total += pv;
    linhas.push({ d: d[i], du: n, anos, valor, pv, final: i === d.length - 1 });
  }
  for (const l of linhas) { l.peso = l.pv / total; l.contrib = l.peso * l.anos; }
  return { linhas, total };
}

/** Taxa (decimal) que iguala a cotação alvo — Newton-Raphson. */
export function taxaPorCotacao(t, liq, asof, alvo, chute = 0.1) {
  let y = chute;
  for (let k = 0; k < 50; k++) {
    const { cot, mod } = cotacao(t, liq, asof, y);
    const f = cot - alvo;
    if (Math.abs(f) < 1e-12) break;
    const dfdy = -mod * cot;
    if (!dfdy) break;
    y -= f / dfdy;
  }
  return y;
}

/** Cotação descontando cada fluxo por uma curva de juros taxaFn(du) (decimal). */
export function cotacaoPorCurva(t, liq, asof, taxaFn) {
  const { d, v } = t.fluxos;
  let cot = 0;
  for (let i = 0; i < d.length; i++) {
    if (d[i] <= liq) continue;
    const n = du(liq, d[i], asof);
    cot += v[i] * Math.pow(1 + taxaFn(n), -n / 252);
  }
  return cot;
}
