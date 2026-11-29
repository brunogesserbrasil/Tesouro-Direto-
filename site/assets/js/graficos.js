// Gráficos (Apache ECharts) com tokens de cor lidos do CSS (tema claro/escuro).
// Regras: um eixo y por gráfico, linhas de 2px, grade em linha fina, legenda
// para 2+ séries, rótulo direto só no fim da linha, tooltip com crosshair.

const instancias = new Map();
const MS = 86400000;

export function tokens() {
  const cs = getComputedStyle(document.documentElement);
  const v = (n) => cs.getPropertyValue(n).trim();
  return {
    ink: v("--ink"), ink2: v("--ink-2"), muted: v("--muted"), grid: v("--grid"),
    axis: v("--axis"), surface: v("--surface"), font: v("--font"),
    s: [1, 2, 3, 4, 5, 6, 7].map((i) => v(`--s${i}`)),
  };
}

const dataBr = (ms) => {
  const d = new Date(ms);
  return `${String(d.getUTCDate()).padStart(2, "0")}/${String(d.getUTCMonth() + 1).padStart(2, "0")}/${d.getUTCFullYear()}`;
};

function instancia(id) {
  const el = document.getElementById(id);
  let ch = instancias.get(id);
  if (!ch || ch.getDom() !== el) {
    ch = window.echarts.init(el, null, { renderer: "canvas" });
    instancias.set(id, ch);
  }
  return ch;
}

export function redimensionar() {
  for (const ch of instancias.values()) ch.resize();
}

export function limpar(id, mensagem) {
  const ch = instancia(id);
  const T = tokens();
  ch.setOption({
    title: { text: mensagem, left: "center", top: "middle", textStyle: { color: T.muted, fontSize: 13, fontWeight: 400, fontFamily: T.font } },
    series: [], xAxis: [], yAxis: [], legend: { show: false }, dataZoom: [], tooltip: { show: false },
  }, true);
}

/**
 * Gráfico de linhas.
 * series: [{nome, cor (índice 0..6 ou cor), dados: [[x, y], ...], area?, pontos?, degrau?}]
 * xTipo: "time" (x em dias) | "value"; yFmt(y) -> texto; xFmt para eixo "value".
 */
export function linhas(id, { series, yFmt, xTipo = "time", xFmt, xNome, xMin, xMax, zoom = false, eventos = [], zero = false, rotulosFim = true, yMin }) {
  const T = tokens();
  const ch = instancia(id);
  const cor = (c) => (typeof c === "number" ? T.s[c] : c);
  const conv = (x) => (xTipo === "time" ? x * MS : x);
  const multi = series.length > 1;
  const estreito = ch.getDom().clientWidth < 560;
  const opt = {
    animation: false,
    textStyle: { fontFamily: T.font, color: T.ink2 },
    grid: { left: 8, right: rotulosFim ? (estreito ? 76 : 96) : 16, top: multi ? (estreito && series.length > 2 ? 62 : 36) : 14, bottom: zoom ? 54 : 8, containLabel: true },
    legend: multi ? {
      top: 0, left: 0, icon: "roundRect", itemWidth: 14, itemHeight: 4, itemGap: 16,
      textStyle: { color: T.ink2, fontSize: 12.5 }, data: series.filter((s) => !s.semLegenda).map((s) => s.nome),
    } : { show: false },
    tooltip: {
      trigger: "axis", confine: true,
      backgroundColor: T.surface, borderColor: T.axis, borderWidth: 1,
      textStyle: { color: T.ink, fontSize: 12.5 }, padding: [8, 10],
      axisPointer: { type: "line", lineStyle: { color: T.muted, width: 1 } },
      formatter: (ps) => {
        if (!ps.length) return "";
        const x = ps[0].axisValue;
        const cab = xTipo === "time" ? dataBr(x) : (xFmt ? xFmt(x) : x);
        const ls = ps.filter((p) => p.value && p.value[1] != null).map((p) =>
          `<div style="display:flex;gap:12px;justify-content:space-between"><span>${p.marker}${p.seriesName}</span><b style="font-variant-numeric:tabular-nums">${yFmt(p.value[1])}</b></div>`);
        return `<div style="font-weight:600;margin-bottom:4px">${cab}</div>${ls.join("")}`;
      },
    },
    xAxis: {
      type: xTipo, name: xNome, nameLocation: "middle", nameGap: 26, nameTextStyle: { color: T.muted, fontSize: 12 },
      axisLine: { lineStyle: { color: T.axis } }, axisTick: { show: false },
      axisLabel: { color: T.muted, fontSize: 11.5, hideOverlap: true, formatter: xTipo === "time" ? undefined : xFmt },
      splitLine: { show: false },
      ...(xTipo === "time" ? {} : { min: xMin ?? "dataMin", max: xMax ?? "dataMax" }),
    },
    yAxis: {
      type: "value", scale: !zero, min: yMin,
      axisLine: { show: false }, axisTick: { show: false },
      axisLabel: { color: T.muted, fontSize: 11.5, formatter: (v) => yFmt(v, true) },
      splitLine: { lineStyle: { color: T.grid, width: 1 } },
    },
    dataZoom: zoom ? [
      { type: "inside", filterMode: "none", zoomOnMouseWheel: "ctrl", moveOnMouseWheel: false, moveOnMouseMove: true },
      { type: "slider", height: 20, bottom: 8, borderColor: T.grid, fillerColor: "rgba(127,127,127,0.12)",
        dataBackground: { lineStyle: { color: T.axis }, areaStyle: { color: T.grid } },
        handleStyle: { color: T.surface, borderColor: T.muted }, textStyle: { color: T.muted, fontSize: 11 },
        labelFormatter: (v) => (xTipo === "time" ? dataBr(v) : v) },
    ] : [],
    series: series.map((s, k) => ({
      name: s.nome, type: s.pontos ? "scatter" : "line",
      data: s.dados.map(([x, y]) => [conv(x), y]),
      showSymbol: !!s.pontos, symbol: "circle", symbolSize: s.pontos ? 10 : 8,
      step: s.degrau ? "end" : undefined,
      lineStyle: { width: s.largura ?? 2, color: cor(s.cor) },
      itemStyle: { color: cor(s.cor), borderColor: T.surface, borderWidth: s.pontos ? 2 : 0 },
      areaStyle: s.area ? { color: cor(s.cor), opacity: 0.10 } : undefined,
      emphasis: { focus: "none", lineStyle: { width: s.largura ?? 2 } },
      z: s.z ?? 2 + k,
      endLabel: rotulosFim && !s.pontos && !s.semRotulo ? {
        show: true, color: T.ink2, fontSize: 12, distance: 6,
        formatter: (p) => `${s.rotulo ?? s.nome}\n${yFmt(p.value[1])}`,
      } : undefined,
      labelLayout: { moveOverlap: "shiftY" },
      markLine: k === 0 && (eventos.length || zero) ? {
        silent: false, symbol: "none", animation: false,
        label: { show: false },
        lineStyle: { color: T.axis, width: 1, type: "solid" },
        tooltip: { show: true, formatter: (p) => p.name },
        data: [
          ...(zero ? [{ yAxis: 0, lineStyle: { color: T.muted, width: 1 } }] : []),
          ...eventos.map((e) => ({ xAxis: conv(e.x), name: e.nome })),
        ],
      } : undefined,
    })),
  };
  ch.setOption(opt, true);
  return ch;
}
