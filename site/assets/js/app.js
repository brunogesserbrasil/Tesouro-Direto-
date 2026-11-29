import { adjFollowing, dayToBr, dayToIso, isoToDay } from "./calendario.js";
import { makeTitulo } from "./titulos.js";
import { analisar, SerieVNA, valorBase } from "./analise.js";
import { compararComETTJ, curvaDoTitulo, prepararETTJ, svensson } from "./ettj.js";
import * as F from "./formato.js";
import { limpar, linhas, redimensionar } from "./graficos.js";

const $ = (id) => document.getElementById(id);
const E = { meta: null, vna: null, ettj: [], vnaAnbima: [], series: new Map(), res: null, titulo: null, serie: null, unid: "titulo", risco: "dd", todas: false };

async function getJSON(url) {
  const r = await fetch(url, { cache: "no-cache" });
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  return r.json();
}

async function carregarSerie(id) {
  if (!E.series.has(id)) E.series.set(id, getJSON(`data/titulos/${id}.json`));
  return E.series.get(id);
}

function aviso(msg) { $("aviso").innerHTML = msg || ""; }

/* ---------- Estado na URL ---------- */
function lerHash() {
  const p = new URLSearchParams(location.hash.slice(1));
  return Object.fromEntries(p.entries());
}
function escreverHash() {
  const t = E.titulo;
  if (!t) return;
  const p = new URLSearchParams({ t: t.codigo, v: t.vencimentoIso, c: $("f-compra").value });
  if ($("f-taxa").value) p.set("x", $("f-taxa").value);
  if ($("f-valor").value && $("f-valor").value !== "10000") p.set("q", $("f-valor").value);
  if ($("f-fim").value) p.set("f", $("f-fim").value);
  history.replaceState(null, "", `#${p.toString()}`);
}

/* ---------- Filtros ---------- */
const titulosDoTipo = (tipo) => E.meta.titulos.filter((t) => t.tipo === tipo);
const ativo = (m) => m.fim === E.meta.data_ultima;
// Vencido dentro do histórico (últimos preços até ~10 dias antes do vencimento)
const venceu = (m) => !ativo(m) && isoToDay(m.vencimento) - isoToDay(m.fim) <= 10;
function situacao(m) {
  if (ativo(m)) return "";
  return venceu(m) ? " · vencido" : ` · sem preços após ${dayToBr(isoToDay(m.fim))}`;
}

function preencherTipos() {
  $("f-tipo").innerHTML = E.meta.tipos.map((t) =>
    `<option value="${t.tipo}">${t.tipo} (${t.sigla})</option>`).join("");
}

function preencherVencimentos(tipo, vencDesejado) {
  const lista = titulosDoTipo(tipo).slice().sort((a, b) => (ativo(b) - ativo(a)) || a.vencimento.localeCompare(b.vencimento));
  $("f-venc").innerHTML = lista.map((m) =>
    `<option value="${m.vencimento}">${dayToBr(isoToDay(m.vencimento))}${situacao(m)}</option>`).join("");
  const escolhido = lista.find((m) => m.vencimento === vencDesejado) || lista.find(ativo) || lista[0];
  $("f-venc").value = escolhido.vencimento;
  const n = lista.filter(ativo).length;
  $("d-tipo").textContent = `${n} vencimento(s) em negociação, ${lista.length - n} encerrado(s)`;
}

function metaSelecionado() {
  return E.meta.titulos.find((m) => m.tipo === $("f-tipo").value && m.vencimento === $("f-venc").value);
}

function limitesDatas(m) {
  $("f-compra").min = m.inicio; $("f-compra").max = m.fim;
  const fimMax = ativo(m) ? E.meta.data_ultima : venceu(m) ? dayToIso(adjFollowing(isoToDay(m.vencimento))) : m.fim;
  $("f-fim").min = m.inicio; $("f-fim").max = fimMax;
  $("d-venc").textContent = `preços de ${dayToBr(isoToDay(m.inicio))} a ${dayToBr(isoToDay(m.fim))}`
    + (!ativo(m) && !venceu(m) ? " (saiu do Tesouro Direto antes do vencimento)" : "");
}

function compraPadrao(m) {
  // 3 anos antes do último preço, limitado ao início da série
  const fim = isoToDay(m.fim), ini = isoToDay(m.inicio);
  return dayToIso(Math.max(ini, fim - 3 * 365));
}

/* ---------- Atualização ---------- */
let pendente = 0;
async function atualizar() {
  const ticket = ++pendente;
  const m = metaSelecionado();
  if (!m) return;
  limitesDatas(m);
  if (!$("f-compra").value || $("f-compra").value < m.inicio || $("f-compra").value > m.fim) $("f-compra").value = compraPadrao(m);
  $("conteudo").classList.add("carregando");
  let serie;
  try {
    serie = await carregarSerie(m.id);
  } catch (err) {
    aviso(`Não foi possível carregar os dados do título: ${err.message}`);
    return;
  }
  if (ticket !== pendente) return;
  $("conteudo").classList.remove("carregando");
  const t = makeTitulo(m.tipo, m.vencimento, { escala: m.escala });
  E.titulo = t; E.serie = serie;

  const alvo = isoToDay($("f-compra").value);
  let iCompra = serie.d.findIndex((d) => d >= alvo);
  if (iCompra < 0) iCompra = serie.d.length - 1;
  const dCompra = serie.d[iCompra];
  $("d-compra").textContent = dCompra !== alvo ? `sem preço nesse dia; usando ${dayToBr(dCompra)}` : `PU de compra ${F.brl(serie.puc[iCompra])}`;
  $("d-taxa").textContent = `do dia: ${F.num(serie.tc[iCompra])}%`;

  const fimInput = $("f-fim").value ? isoToDay($("f-fim").value) : Infinity;
  const dataFim = Math.min(fimInput, isoToDay($("f-fim").max));
  $("d-fim").textContent = $("f-fim").value ? "" : "último dado disponível";
  const taxaManual = $("f-taxa").value === "" ? null : parseFloat($("f-taxa").value.replace(",", "."));
  const valor = Math.max(1, parseFloat($("f-valor").value) || 10000);

  const res = analisar({ titulo: t, serie, vna: E.vna, iCompra, taxaManual, dataFim, valorInvestido: valor });
  E.res = res;
  $("d-valor").textContent = `${F.num(res.compra.qtd, 4)} título(s)`;
  escreverHash();

  const avisos = [];
  if (!(serie.puc[iCompra] > 0)) avisos.push("O Tesouro não publicou PU de compra nessa data. O preço de compra foi calculado pelo modelo.");
  if (res.compra.manual) avisos.push(`Taxa contratada informada manualmente: PU de compra calculado em ${F.brl(res.compra.p0)} (liquidação em ${dayToBr(res.compra.liq)}). O PU do dia era ${F.brl(serie.puc[iCompra])} a ${F.num(serie.tc[iCompra])}%.`);
  if (!res.linhas.length) avisos.push("Não há preços após a liquidação da compra (D+1). Escolha uma data de compra anterior.");
  aviso(avisos.join("<br>"));

  renderCabecalho(t, m);
  renderKPIs(t, res);
  renderGraficos(t, res);
  renderFluxos(t, res);
  renderEventos(res);
  renderETTJ(t, res);
  renderDiaria(t, res);
}

/* ---------- Render: cabeçalho e KPIs ---------- */
function renderCabecalho(t, m) {
  const ano = t.vencimentoIso.slice(0, 4);
  $("nome-titulo").textContent = `${t.tipo} ${ano}`;
  const tags = [t.sigla, `vencimento ${dayToBr(t.vencimento)}`];
  if (t.indexador) tags.push(`indexador ${t.indexador === "SELIC" ? "Selic" : t.indexador === "IGPM" ? "IGP-M" : "IPCA"}`);
  if (t.estrutura === "semestral") tags.push(`cupom ${F.num(t.cupom * 100, 0)}% a.a. (semestral)`);
  if (t.estrutura === "mensal") tags.push(`${t.parcelas} parcelas mensais a partir de ${dayToBr(t.fluxos.d[0])}`);
  if (m.escala !== 1) tags.push(`VNA com data-base própria (fator ${F.num(m.escala, 6)})`);
  $("tags-titulo").innerHTML = tags.map((x) => `<span class="tag">${x}</span>`).join("");
}

function det(pares) {
  return `<div class="det">${pares.filter(Boolean).map(([k, v]) => `<span>${k}</span><span>${v}</span>`).join("")}</div>`;
}

function renderKPIs(t, res) {
  const c = res.compra, r = res.resumo;
  if (!r) { $("kpis").innerHTML = ""; return; }
  const ipcaLike = t.indexador === "IPCA";
  const dataR = dayToBr(r.data);
  const dif = r.valorMercado - r.valorCurva;
  const cards = [
    {
      rot: "Compra", val: `${F.num(c.taxa * 100)}<small>% a.a.${t.indexador ? ` + ${t.indexador === "SELIC" ? "Selic" : t.indexador === "IGPM" ? "IGP-M" : "IPCA"}` : ""}</small>`,
      det: det([["Data da compra", dayToBr(c.d)], ["Liquidação", dayToBr(c.liq)], ["PU de compra", F.brl(c.p0)], ["Quantidade", F.num(c.qtd, 4)], ["Valor investido", F.brl(c.valorInvestido)]]),
    },
    {
      rot: res.vencido ? `Resgatado em ${dataR}` : `Posição em ${dataR}`,
      val: F.brl(r.valorMercado + r.cupons),
      det: det([
        [res.vencido ? "Pagamento final" : "A mercado (venda hoje)", F.brl(r.valorMercado)],
        !res.vencido && ["Na curva", F.brl(r.valorCurva)],
        !res.vencido && ["Mercado − curva", F.brl(dif)],
        !res.vencido && ["Ágio/deságio", F.pctSin(r.agio)],
        [res.vencido ? "Pagamentos anteriores" : "Pagamentos recebidos", F.brl(r.cupons)],
        ["Dias úteis decorridos", F.inteiro(r.duDecorridos)],
        !res.vencido && ["Dias úteis até o vencimento", F.inteiro(r.duRestantes)],
      ]),
    },
    {
      rot: res.vencido ? "Rentabilidade final" : "Rentabilidade a mercado",
      val: `${F.pctSin(r.rM)} <small>${F.pct(r.rMa)} a.a.</small>`,
      det: det([
        ["Na curva", `${F.pctSin(r.rC)} · ${F.pct(r.rCa)} a.a.`],
        ["Selic acumulada", `${F.pctSin(r.selic)} · ${F.pct(r.selicA)} a.a.`],
        ["% da Selic (mercado)", F.pct(r.pctSelic, 1)],
        ["IPCA acumulado", `${F.pctSin(r.ipca)} · ${F.pct(r.ipcaA)} a.a.`],
        ipcaLike && ["Retorno real (mercado)", F.pctSin(r.realM)],
        t.indexador === "IGPM" && ["IGP-M acumulado", F.pctSin(r.igpm)],
      ]),
    },
    {
      rot: res.vencido ? "Risco (até o vencimento)" : "Risco de juros",
      val: res.vencido ? `${F.pct(r.vol)} <small>vol. a.a.</small>` : `${F.num(r.mod)} <small>duration modificada</small>`,
      det: det([
        !res.vencido && ["Duration de Macaulay", F.anos(r.mac)],
        !res.vencido && ["Convexidade", F.num(r.conv)],
        !res.vencido && ["DV01 por título", F.brl(r.dv01)],
        !res.vencido && ["DV01 da posição", F.brl(r.dv01Pos)],
        !res.vencido && ["Taxa de venda atual", F.taxa(r.tv)],
        !res.vencido && ["Volatilidade a.a.", F.pct(r.vol)],
        ["Máximo drawdown", F.pctSin(r.maxDD)],
      ]),
    },
  ];
  $("kpis").innerHTML = cards.map((k) => `<div class="kpi"><div class="rot">${k.rot}</div><div class="val">${k.val}</div>${k.det}</div>`).join("");
}

/* ---------- Render: gráficos ---------- */
const fmtBRL = (v, eixo) => (eixo ? F.num(v, Math.abs(v) >= 1000 ? 0 : 2) : F.brl(v));
const fmtPct = (v, eixo) => (eixo ? F.pct(v, Math.abs(v) >= 1 ? 0 : 1) : F.pctSin(v));
const fmtTaxa = (v) => `${F.num(v)}%`;

function renderGraficos(t, res) {
  if (!window.echarts) { aviso("A biblioteca de gráficos (ECharts) não carregou. Verifique a conexão."); return; }
  const L = res.linhas;
  const ids = ["g-preco", "g-rent", "g-taxa", "g-agio", "g-dur", "g-risco"];
  if (!L.length) { ids.forEach((id) => limpar(id, "Sem dados após a liquidação")); return; }
  const q = E.unid === "posicao" ? res.compra.qtd : 1;
  const negoc = L.filter((l) => !l.resgate);
  const eventos = res.eventos.length <= 60 ? res.eventos.map((e) => ({ x: e.d, nome: `${e.tipo} em ${dayToBr(e.d)}: ${F.brl(e.unit)} por título` })) : [];

  $("t-preco").textContent = E.unid === "posicao" ? "Valor da posição: mercado × curva (R$)" : "Preço unitário: mercado × curva (R$ por título)";
  linhas("g-preco", {
    zoom: true, yFmt: fmtBRL, eventos,
    series: [
      { nome: "Mercado (PU Base)", rotulo: "Mercado", cor: 0, dados: L.map((l) => [l.d, l.mercado * q]) },
      { nome: "Curva (taxa contratada)", rotulo: "Curva", cor: 1, dados: L.map((l) => [l.d, l.curva * q]) },
    ],
  });

  const rent = [
    { nome: "Mercado", cor: 0, dados: L.map((l) => [l.d, l.rM]) },
    { nome: "Curva", cor: 1, dados: L.map((l) => [l.d, l.rC]) },
    { nome: "Selic acumulada", rotulo: "Selic", cor: 2, dados: L.map((l) => [l.d, l.selic]) },
    { nome: "IPCA acumulado", rotulo: "IPCA", cor: 3, dados: L.map((l) => [l.d, l.ipca]) },
  ];
  if (t.indexador === "IGPM") rent.push({ nome: "IGP-M acumulado", rotulo: "IGP-M", cor: 4, dados: L.map((l) => [l.d, l.igpm]) });
  linhas("g-rent", { zoom: true, yFmt: fmtPct, series: rent });

  linhas("g-taxa", {
    yFmt: fmtTaxa,
    series: [
      { nome: "Mercado (taxa de venda)", rotulo: "Mercado", cor: 0, dados: negoc.map((l) => [l.d, l.tv]) },
      { nome: "Contratada", cor: 1, dados: [[negoc[0].d, res.compra.taxa * 100], [negoc[negoc.length - 1].d, res.compra.taxa * 100]] },
    ],
  });

  linhas("g-agio", { yFmt: fmtPct, zero: true, series: [{ nome: "Mercado ÷ curva − 1", rotulo: "Ágio", cor: 0, area: true, dados: negoc.map((l) => [l.d, l.agio]) }] });

  $("explica-dur").textContent = t.codigo === "LFT"
    ? "Na LFT, a duration mede a sensibilidade à taxa (ágio/deságio sobre a Selic), não ao nível dos juros."
    : "Calculada diariamente à taxa de mercado, com prazos em dias úteis/252.";
  linhas("g-dur", {
    yFmt: (v) => F.num(v), series: [
      { nome: "Macaulay", cor: 5, dados: negoc.map((l) => [l.d, l.mac]) },
      { nome: "Modificada", cor: 6, dados: negoc.map((l) => [l.d, l.mod]) },
    ],
  });

  if (E.risco === "dd") {
    $("t-risco").textContent = "Drawdown a mercado";
    $("explica-risco").textContent = "Queda do retorno total a mercado em relação ao pico anterior.";
    linhas("g-risco", { yFmt: fmtPct, series: [{ nome: "Drawdown", cor: 0, area: true, dados: L.map((l) => [l.d, l.dd]) }] });
  } else {
    $("t-risco").textContent = "Volatilidade anualizada (21 dias úteis)";
    $("explica-risco").textContent = "Desvio-padrão móvel dos retornos diários a mercado × √252.";
    const v = L.filter((l) => l.vol21 != null).map((l) => [l.d, l.vol21]);
    if (v.length) linhas("g-risco", { yFmt: (x) => F.pct(x, 1), zero: true, series: [{ nome: "Volatilidade", cor: 0, dados: v }] });
    else limpar("g-risco", "Período curto demais (mínimo de 21 dias úteis)");
  }
}

/* ---------- Render: tabelas ---------- */
function tabela(cab, linhasHtml, rodape) {
  return `<table><thead><tr>${cab.map((c) => `<th>${c}</th>`).join("")}</tr></thead><tbody>${linhasHtml.join("")}</tbody>${rodape ? `<tfoot><tr>${rodape.map((c) => `<td>${c}</td>`).join("")}</tr></tfoot>` : ""}</table>`;
}

function renderFluxos(t, res) {
  const fx = res.fluxos;
  if (!fx) {
    $("t-fluxos").textContent = "Fluxos remanescentes";
    $("tab-fluxos").innerHTML = `<p class="vazio" style="padding:12px">Título resgatado: não há fluxos remanescentes.</p>`;
    return;
  }
  const dRef = res.resumo.data;
  $("t-fluxos").textContent = `Fluxos remanescentes em ${dayToBr(dRef)} (taxa de ${F.num(fx.taxa * 100)}% a.a.)`;
  $("explica-fluxos").textContent = t.indexador
    ? `Valores por título com o VNA de ${dayToBr(dRef)} (${F.brl(valorBase(t, E.vna, dRef), 6)}), sem projetar a inflação futura. A soma da última coluna é a duration de Macaulay.`
    : "Valores por título. A soma da última coluna é a duration de Macaulay.";
  const ls = fx.linhas.map((l) => `<tr><td>${dayToBr(l.d)}</td><td>${F.inteiro(l.du)}</td><td>${F.num(l.anos, 4)}</td><td>${F.brl(l.valor)}</td><td>${F.brl(l.pv)}</td><td>${F.pct(l.peso)}</td><td>${F.num(l.contrib, 4)}</td></tr>`);
  const somaV = fx.linhas.reduce((s, l) => s + l.valor, 0);
  const mac = fx.linhas.reduce((s, l) => s + l.contrib, 0);
  $("tab-fluxos").innerHTML = tabela(["Data", "DU", "Prazo (anos)", "Fluxo", "Valor presente", "Peso", "Prazo × peso"], ls,
    ["Total", "", "", F.brl(somaV), F.brl(fx.total), "100%", `${F.num(mac, 4)} anos`]);
}

function renderEventos(res) {
  if (!res.eventos.length) {
    $("tab-eventos").innerHTML = `<p class="vazio" style="padding:12px">Nenhum pagamento no período.</p>`;
    return;
  }
  const ls = res.eventos.map((e) => `<tr><td>${dayToBr(e.d)}</td><td>${e.tipo}</td><td>${F.brl(e.unit)}</td><td>${F.brl(e.total)}</td></tr>`);
  const tot = res.eventos.reduce((s, e) => s + e.total, 0);
  $("tab-eventos").innerHTML = tabela(["Data", "Evento", "R$ por título", "R$ posição"], ls, ["Total", "", "", F.brl(tot)]);
}

const COLS = [
  ["Data", (l) => dayToBr(l.d), (l) => dayToIso(l.d)],
  ["PU mercado", (l) => F.num(l.mercado), (l) => l.mercado],
  ["PU curva", (l) => F.num(l.curva), (l) => l.curva],
  ["Ágio", (l) => F.pctSin(l.agio), (l) => l.agio],
  ["Taxa venda", (l) => (l.tv == null ? "—" : `${F.num(l.tv)}%`), (l) => l.tv],
  ["Pagamentos acum.", (l) => F.num(l.cupAcum), (l) => l.cupAcum],
  ["Rent. mercado", (l) => F.pctSin(l.rM), (l) => l.rM],
  ["Rent. curva", (l) => F.pctSin(l.rC), (l) => l.rC],
  ["Selic acum.", (l) => F.pctSin(l.selic), (l) => l.selic],
  ["IPCA acum.", (l) => F.pctSin(l.ipca), (l) => l.ipca],
  ["Duration Mac.", (l) => F.num(l.mac, 3), (l) => l.mac],
  ["Duration mod.", (l) => F.num(l.mod, 3), (l) => l.mod],
  ["DV01", (l) => F.num(l.dv01, 4), (l) => l.dv01],
];

function renderDiaria(t, res) {
  const L = res.linhas.slice().reverse();
  const mostrar = E.todas ? L : L.slice(0, 60);
  $("info-tabela").textContent = L.length ? `${mostrar.length} de ${L.length} dias (mais recentes primeiro)` : "";
  $("btn-todas").textContent = E.todas ? "Mostrar só os 60 mais recentes" : "Mostrar todas as linhas";
  $("tab-diaria").innerHTML = L.length
    ? tabela(COLS.map((c) => c[0]), mostrar.map((l) => `<tr>${COLS.map((c) => `<td>${c[1](l)}</td>`).join("")}</tr>`))
    : `<p class="vazio" style="padding:12px">Sem dados.</p>`;
}

function baixarCSV() {
  const res = E.res, t = E.titulo;
  if (!res?.linhas.length) return;
  const n = (x) => (x == null || !Number.isFinite(x) ? "" : String(+x.toFixed(8)).replace(".", ","));
  const head = COLS.map((c) => c[0]).join(";");
  const body = res.linhas.map((l) => COLS.map((c, i) => (i === 0 ? c[2](l) : n(c[2](l)))).join(";"));
  const blob = new Blob([`﻿${head}\n${body.join("\n")}`], { type: "text/csv;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `${t.id}_compra_${dayToIso(res.compra.d)}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/* ---------- Render: ETTJ ---------- */
function renderETTJ(t, res) {
  if (!window.echarts) return;
  const ult = res.resumo?.data;
  const cand = E.ettj.filter((e) => ult == null || e.dia <= ult);
  const e = cand.length ? cand[cand.length - 1] : null;
  if (!e) {
    const primeira = E.ettj[0]?.data;
    $("t-ettj").textContent = "ETTJ";
    $("ettj-resumo").textContent = "";
    const msg = primeira ? `ETTJ disponível a partir de ${dayToBr(isoToDay(primeira))}` : "Histórico da ETTJ ainda vazio";
    limpar("g-ettj", msg); limpar("g-infl", msg);
    return;
  }
  const P = e.params;
  // Do 1º vértice da ANBIMA (126 du = 0,5 ano) ao último (10 anos prefixado, 33 anos IPCA)
  const maxPre = 10, maxIpca = 30;
  const grid = (max) => Array.from({ length: Math.round((max - 0.5) * 10) + 1 }, (_, k) => 0.5 + 0.1 * k);
  const chave = curvaDoTitulo(t);
  $("t-ettj").textContent = `ETTJ ANBIMA em ${dayToBr(e.dia)}`;
  const series = [];
  const iE = E.serie.d.indexOf(e.dia);
  let cmp = null;
  const linhaE = res.linhas.find((l) => l.d === e.dia);
  const macE = linhaE ? linhaE.mac : null;
  // Renda+ longos têm duration acima do último vértice: estende a curva (Svensson extrapolado)
  const maxX = chave === "pre" ? maxPre : Math.max(maxIpca, Math.ceil((macE || 0) + 1));
  if (chave && iE >= 0) {
    const nomeCurva = chave === "pre" ? "Curva prefixada" : "Curva real (IPCA)";
    const max = maxX;
    series.push({ nome: nomeCurva, rotulo: chave === "pre" ? "Prefixada" : "Real", cor: "var(--ink-2)", dados: grid(max).map((x) => [x, svensson(P[chave], x) * 100]) });
    const tvE = E.serie.tv[iE];
    const base = valorBase(t, E.vna, e.dia);
    cmp = compararComETTJ(t, e, base, E.serie.pub[iE], tvE);
    if (macE != null) series.push({ nome: "Título (taxa de venda × duration)", cor: 0, pontos: true, dados: [[macE, tvE]] });
  }
  const tk = getComputedStyle(document.documentElement).getPropertyValue("--ink-2").trim();
  series.forEach((s) => { if (s.cor === "var(--ink-2)") s.cor = tk; });
  if (series.length) {
    linhas("g-ettj", { xTipo: "value", xNome: maxX > 33 ? "prazo (anos; acima de 33 anos a curva é extrapolada)" : "prazo (anos)", xMin: 0, xMax: maxX, xFmt: (x) => F.num(x, 0), yFmt: fmtTaxa, series });
  } else {
    limpar("g-ettj", chave ? "Título sem preço nessa data" : "Não se aplica: a ETTJ da ANBIMA cobre curvas prefixada e IPCA");
  }
  linhas("g-infl", {
    xTipo: "value", xNome: "prazo (anos)", xMin: 0, xMax: maxPre, xFmt: (x) => F.num(x, 0), yFmt: fmtTaxa,
    series: [{ nome: "Inflação implícita", cor: 3, dados: grid(maxPre).map((x) => [x, ((1 + svensson(P.pre, x)) / (1 + svensson(P.ipca, x)) - 1) * 100]) }],
  });
  const partes = [];
  if (cmp) {
    partes.push(`Em ${dayToBr(e.dia)}: PU teórico pela ETTJ ${F.brl(cmp.puTeorico)} × PU Base do Tesouro ${F.brl(E.serie.pub[iE])} (${F.pctSin(cmp.difPU, 3)}). Taxa equivalente da curva: ${F.num(cmp.taxaEquiv, 2)}% a.a. Spread do Tesouro Direto: ${F.num(cmp.spreadBps, 1)} bps.`);
  }
  const va = E.vnaAnbima.find((v) => v.data === e.data);
  if (va && t.indexador) {
    const k = { IPCA: "ntnb", IGPM: "ntnc", SELIC: "lft" }[t.indexador];
    const imp = E.vna.valor(t.indexador, e.dia);
    if (va[k]) partes.push(`VNA ANBIMA ${F.num(va[k], 6)} × VNA implícito ${F.num(imp, 6)} (${F.pctSin(imp / va[k] - 1, 4)}).`);
  }
  $("ettj-resumo").textContent = partes.join(" ");
}

/* ---------- Validação ---------- */
function renderValidacao() {
  const v = E.meta.validacao || {};
  const ordem = E.meta.tipos.map((t) => t.tipo).filter((k) => v[k]);
  const ls = ordem.map((k) => {
    const x = v[k];
    return `<tr><td>${k}</td><td>${F.inteiro(x.linhas)}</td><td>${F.pct(x.pu_base?.exato, 1)}</td><td>${F.pct(x.pu_base?.ate_1_centavo, 1)}</td><td>${F.pct(x.pu_base?.erro_rel_ate_0_01pct, 1)}</td><td>${F.pct(x.pu_compra?.erro_rel_ate_0_01pct, 1)}</td></tr>`;
  });
  $("tab-validacao").innerHTML = tabela(["Tipo", "Linhas", "PU Base idêntico", "PU Base: até R$ 0,01", "PU Base: erro ≤ 0,01%", "PU Compra (D+1): erro ≤ 0,01%"], ls);
}

/* ---------- Tema ---------- */
function temaEfetivo() {
  const t = document.documentElement.dataset.theme;
  if (t) return t;
  return matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}
function alternarTema() {
  const novo = temaEfetivo() === "dark" ? "light" : "dark";
  document.documentElement.dataset.theme = novo;
  localStorage.setItem("tema", novo);
  if (E.res) { renderGraficos(E.titulo, E.res); renderETTJ(E.titulo, E.res); }
}

/* ---------- Inicialização ---------- */
async function init() {
  const tema = localStorage.getItem("tema");
  if (tema) document.documentElement.dataset.theme = tema;
  try {
    const [meta, vna, anbima] = await Promise.all([
      getJSON("data/meta.json"), getJSON("data/vna.json"), getJSON("data/anbima.json").catch(() => ({ vna: [], ettj: [] })),
    ]);
    E.meta = meta; E.vna = new SerieVNA(vna); E.ettj = prepararETTJ(anbima.ettj); E.vnaAnbima = anbima.vna || [];
  } catch (err) {
    aviso(`Não foi possível carregar os dados (${err.message}). Rode <code>python -m pipeline.build_data</code> para gerar a pasta <code>site/data</code>.`);
    $("sub-dados").textContent = "Dados indisponíveis";
    return;
  }
  const dUlt = dayToBr(isoToDay(E.meta.data_ultima));
  $("sub-dados").textContent = `Preços do Tesouro Direto até ${dUlt} · ${E.meta.titulos.length} títulos desde ${dayToBr(isoToDay(E.meta.data_primeira))}`;
  $("rodape-dados").textContent = `Dados: Tesouro Transparente (até ${dUlt}) e ANBIMA (VNA e ETTJ). Gerado em ${E.meta.gerado_em.replace("T", " ").replace("Z", " UTC")}.`;
  const gh = location.hostname.match(/^([^.]+)\.github\.io$/);
  if (gh) $("link-repo").href = `https://github.com/${gh[1]}/${location.pathname.split("/").filter(Boolean)[0] || ""}`;

  preencherTipos();
  renderValidacao();
  const h = lerHash();
  const porCodigo = E.meta.tipos.find((t) => t.codigo === h.t);
  const tipoIni = porCodigo?.tipo || "Tesouro IPCA+ com Juros Semestrais";
  $("f-tipo").value = tipoIni;
  preencherVencimentos(tipoIni, h.v || "2035-05-15");
  if (h.c) $("f-compra").value = h.c;
  if (h.x) $("f-taxa").value = h.x;
  if (h.q) $("f-valor").value = h.q;
  if (h.f) $("f-fim").value = h.f;

  $("f-tipo").addEventListener("change", () => {
    preencherVencimentos($("f-tipo").value);
    $("f-compra").value = ""; $("f-fim").value = ""; $("f-taxa").value = "";
    atualizar();
  });
  $("f-venc").addEventListener("change", () => { $("f-compra").value = ""; $("f-fim").value = ""; $("f-taxa").value = ""; atualizar(); });
  for (const id of ["f-compra", "f-fim"]) $(id).addEventListener("change", atualizar);
  let tmr;
  for (const id of ["f-taxa", "f-valor"]) $(id).addEventListener("input", () => { clearTimeout(tmr); tmr = setTimeout(atualizar, 350); });
  document.querySelectorAll("[data-unid]").forEach((b) => b.addEventListener("click", () => {
    E.unid = b.dataset.unid;
    document.querySelectorAll("[data-unid]").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
    if (E.res) renderGraficos(E.titulo, E.res);
  }));
  document.querySelectorAll("[data-risco]").forEach((b) => b.addEventListener("click", () => {
    E.risco = b.dataset.risco;
    document.querySelectorAll("[data-risco]").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
    if (E.res) renderGraficos(E.titulo, E.res);
  }));
  $("btn-todas").addEventListener("click", () => { E.todas = !E.todas; renderDiaria(E.titulo, E.res); });
  $("btn-csv").addEventListener("click", baixarCSV);
  $("btn-tema").addEventListener("click", alternarTema);
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => { if (E.res && !document.documentElement.dataset.theme) { renderGraficos(E.titulo, E.res); renderETTJ(E.titulo, E.res); } });
  window.addEventListener("resize", () => redimensionar());
  await atualizar();
}

init();
