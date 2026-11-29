// Formatação pt-BR.
const cache = new Map();
function nf(min, max, extra = {}) {
  const k = `${min}|${max}|${JSON.stringify(extra)}`;
  if (!cache.has(k)) cache.set(k, new Intl.NumberFormat("pt-BR", { minimumFractionDigits: min, maximumFractionDigits: max, ...extra }));
  return cache.get(k);
}
const ok = (x) => x != null && Number.isFinite(x);

export const num = (x, c = 2) => (ok(x) ? nf(c, c).format(x) : "—");
export const brl = (x, c = 2) => (ok(x) ? `R$ ${nf(c, c).format(x)}` : "—");
export const pct = (x, c = 2) => (ok(x) ? `${nf(c, c).format(x * 100)}%` : "—");
export const pctSin = (x, c = 2) => (ok(x) ? `${x > 0 ? "+" : x < 0 ? "−" : ""}${nf(c, c).format(Math.abs(x * 100))}%` : "—");
export const taxa = (x, c = 2) => (ok(x) ? `${nf(c, c).format(x)}% a.a.` : "—");
export const anos = (x, c = 2) => (ok(x) ? `${nf(c, c).format(x)} anos` : "—");
export const inteiro = (x) => (ok(x) ? nf(0, 0).format(x) : "—");
export const compacto = (x) => (ok(x) ? nf(0, 1, { notation: "compact" }).format(x) : "—");
