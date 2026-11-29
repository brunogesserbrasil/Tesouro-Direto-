// Análise de uma posição: marcação na curva x mercado, rentabilidade,
// duration, risco e fluxos. Referências: Assaf Neto, Mercado Financeiro
// (14ª ed., 2018), cap. 9.15 e 10.4–10.8; Metodologia ANBIMA de TPF.

import { adjFollowing, du, nextBD } from "./calendario.js";
import { cotacao, fluxosRemanescentes } from "./titulos.js";

/** Série de VNA implícita (IPCA, IGP-M, Selic) com interpolação e extrapolação. */
export class SerieVNA {
  constructor(json) {
    this.d = Int32Array.from(json.d);
    this.pos = new Map();
    this.d.forEach((x, i) => this.pos.set(x, i));
    this.s = {};
    for (const k of ["IPCA", "IGPM", "SELIC"]) {
      if (json[k]) this.s[k] = Float64Array.from(json[k], (x) => (x == null ? NaN : x));
    }
  }

  /** Índice do maior dia <= d (busca binária). */
  idxAte(d) {
    let lo = 0, hi = this.d.length - 1;
    if (d < this.d[0]) return -1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.d[mid] <= d) lo = mid; else hi = mid - 1;
    }
    return lo;
  }

  valor(indexador, d) {
    const s = this.s[indexador];
    if (!s) return NaN;
    const i = this.pos.get(d);
    if (i !== undefined && Number.isFinite(s[i])) return s[i];
    const n = this.d.length;
    const j = this.idxAte(d);
    if (j >= n - 1) {
      // extrapola pelo crescimento médio por dia útil das últimas 5 observações
      const a = n - 6, b = n - 1;
      const g = Math.log(s[b] / s[a]) / Math.max(1, du(this.d[a], this.d[b]));
      return s[b] * Math.exp(g * du(this.d[b], d));
    }
    if (j < 0) return NaN;
    const d0 = this.d[j], d1 = this.d[j + 1];
    const w = du(d0, d) / Math.max(1, du(d0, d1));
    return Math.exp(Math.log(s[j]) * (1 - w) + Math.log(s[j + 1]) * w);
  }
}

/** Valor nominal de referência na data: R$ 1.000 ou VNA x fator de escala. */
export function valorBase(t, vna, d) {
  return t.indexador ? vna.valor(t.indexador, d) * (t.escala || 1) : 1000;
}

const anualiza = (r, n) => (n > 0 ? Math.pow(1 + r, 252 / n) - 1 : NaN);

/**
 * @param {object} p
 *  titulo: objeto de makeTitulo; serie: {d, tc, tv, puc, puv, pub}; vna: SerieVNA
 *  iCompra: índice da data de compra na série; taxaManual: % a.a. (opcional)
 *  dataFim: dia final da análise; valorInvestido: R$
 */
export function analisar({ titulo: t, serie, vna, iCompra, taxaManual = null, dataFim, valorInvestido = 1000 }) {
  if (!(iCompra >= 0 && iCompra < serie.d.length)) throw new RangeError(`índice de compra inválido: ${iCompra}`);
  const t0 = serie.d[iCompra];
  const s0 = nextBD(t0, t0); // liquidação da compra em D+1
  const manual = taxaManual != null && Number.isFinite(taxaManual);
  const taxa = (manual ? taxaManual : serie.tc[iCompra]) / 100;
  let p0 = serie.puc[iCompra];
  const p0Modelo = valorBase(t, vna, s0) * cotacao(t, s0, t0, taxa).cot;
  if (manual || !(p0 > 0)) p0 = p0Modelo;
  const qtd = valorInvestido / p0;

  // Eventos de pagamento (cupons, amortizações e resgate) após a liquidação
  const { d: fd, v: fv } = t.fluxos;
  const ultimoDado = serie.d[serie.d.length - 1];
  const eventos = [];
  for (let i = 0; i < fd.length; i++) {
    if (fd[i] <= s0) continue;
    const pag = adjFollowing(fd[i], fd[i]);
    if (pag > dataFim) break;
    const base = valorBase(t, vna, pag);
    const final = i === fd.length - 1;
    let tipo = "cupom";
    if (t.estrutura === "mensal") tipo = final ? "última parcela" : "parcela";
    else if (final) tipo = t.estrutura === "semestral" ? "cupom + resgate" : "resgate";
    eventos.push({ dFluxo: fd[i], d: pag, tipo, final, unit: fv[i] * base, total: fv[i] * base * qtd });
  }
  const vencido = eventos.length > 0 && eventos[eventos.length - 1].final;

  // Série diária
  const linhas = [];
  let ev = 0, cupAcum = 0, picoM = -Infinity;
  for (let i = iCompra; i < serie.d.length; i++) {
    const d = serie.d[i];
    if (d < s0) continue;
    if (d > dataFim || d >= t.vencimento) break;
    while (ev < eventos.length && eventos[ev].d <= d && !eventos[ev].final) cupAcum += eventos[ev++].unit;
    const base = valorBase(t, vna, d);
    const curva = base * cotacao(t, d, d, taxa).cot;
    const mercado = serie.pub[i];
    const tv = serie.tv[i] / 100;
    const m = cotacao(t, d, d, tv);
    const trC = curva + cupAcum, trM = mercado + cupAcum;
    picoM = Math.max(picoM, trM);
    linhas.push({
      d, curva, mercado, cupAcum, trC, trM,
      rC: trC / p0 - 1, rM: trM / p0 - 1,
      selic: vna.valor("SELIC", d) / vna.valor("SELIC", s0) - 1,
      ipca: vna.valor("IPCA", d) / vna.valor("IPCA", s0) - 1,
      igpm: vna.valor("IGPM", d) / vna.valor("IGPM", s0) - 1,
      tv: serie.tv[i], tc: serie.tc[i],
      mac: m.mac, mod: m.mod, conv: m.conv, dv01: m.mod * mercado * 1e-4,
      agio: mercado / curva - 1, dd: trM / picoM - 1, vna: t.indexador ? base : null,
    });
  }
  // Resgate final: curva e mercado convergem para o último fluxo
  if (vencido) {
    const e = eventos[eventos.length - 1];
    while (ev < eventos.length - 1) cupAcum += eventos[ev++].unit;
    const trF = e.unit + cupAcum;
    picoM = Math.max(picoM, trF);
    linhas.push({
      d: e.d, curva: e.unit, mercado: e.unit, cupAcum, trC: trF, trM: trF,
      rC: trF / p0 - 1, rM: trF / p0 - 1,
      selic: vna.valor("SELIC", e.d) / vna.valor("SELIC", s0) - 1,
      ipca: vna.valor("IPCA", e.d) / vna.valor("IPCA", s0) - 1,
      igpm: vna.valor("IGPM", e.d) / vna.valor("IGPM", s0) - 1,
      tv: null, tc: null, mac: 0, mod: 0, conv: 0, dv01: 0, agio: 0,
      dd: trF / picoM - 1, vna: t.indexador ? valorBase(t, vna, e.d) : null, resgate: true,
    });
  }

  // Volatilidade (retornos diários log do índice de retorno total a mercado)
  const rets = [];
  for (let i = 1; i < linhas.length; i++) {
    const r = Math.log(linhas[i].trM / linhas[i - 1].trM);
    rets.push(r);
    const j0 = Math.max(0, rets.length - 21);
    if (rets.length >= 21) linhas[i].vol21 = desvio(rets.slice(j0)) * Math.sqrt(252);
  }

  const ult = linhas[linhas.length - 1];
  const duDec = ult ? du(s0, ult.d, ult.d) : 0;
  const resumo = ult && {
    data: ult.d, duDecorridos: duDec,
    duRestantes: vencido ? 0 : du(ult.d, t.vencimento, ult.d),
    valorCurva: ult.curva * qtd, valorMercado: ult.mercado * qtd,
    cupons: ult.cupAcum * qtd,
    rC: ult.rC, rM: ult.rM, rCa: anualiza(ult.rC, duDec), rMa: anualiza(ult.rM, duDec),
    selic: ult.selic, selicA: anualiza(ult.selic, duDec),
    ipca: ult.ipca, ipcaA: anualiza(ult.ipca, duDec), igpm: ult.igpm,
    realC: (1 + ult.rC) / (1 + ult.ipca) - 1, realM: (1 + ult.rM) / (1 + ult.ipca) - 1,
    pctSelic: ult.selic > 0 ? ult.rM / ult.selic : NaN,
    mac: ult.mac, mod: ult.mod, conv: ult.conv, dv01: ult.dv01, dv01Pos: ult.dv01 * qtd,
    vol: rets.length > 5 ? desvio(rets) * Math.sqrt(252) : NaN,
    maxDD: Math.min(0, ...linhas.map((l) => l.dd)),
    agio: ult.agio, tv: ult.tv, tc: ult.tc,
  };

  // Fluxos remanescentes na data final (decomposição da duration)
  let fluxos = null;
  if (ult && !vencido) {
    const iFim = serie.d.indexOf(ult.d);
    const tvF = serie.tv[iFim] / 100;
    fluxos = fluxosRemanescentes(t, ult.d, ult.d, tvF, valorBase(t, vna, ult.d));
    fluxos.taxa = tvF;
  }

  return {
    compra: { d: t0, liq: s0, taxa, p0, p0Modelo, puCSV: serie.puc[iCompra], taxaCSV: serie.tc[iCompra], manual, qtd, valorInvestido },
    linhas, eventos, vencido, resumo, fluxos, ultimoDado,
  };
}

function desvio(a) {
  const n = a.length;
  if (n < 2) return NaN;
  const m = a.reduce((s, x) => s + x, 0) / n;
  return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / (n - 1));
}
