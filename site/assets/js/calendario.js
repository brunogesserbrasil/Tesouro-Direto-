// Calendário de dias úteis (feriados nacionais ANBIMA) com contagem "as-of".
// Espelha pipeline/calendario.py. Datas = inteiros (dias desde 1970-01-01, UTC).
//
// O feriado de 20/11 (Lei 14.759/2023) só passou a entrar nos preços do
// Tesouro Direto em 26/12/2023. Para cálculos com data de referência anterior,
// os dias 20/11 de 2024 em diante contam como dias úteis.

const MS_DIA = 86400000;

export function toDay(y, m, d) {
  return Math.round(Date.UTC(y, m - 1, d) / MS_DIA);
}

export function fromDay(n) {
  const dt = new Date(n * MS_DIA);
  return { y: dt.getUTCFullYear(), m: dt.getUTCMonth() + 1, d: dt.getUTCDate() };
}

export function isoToDay(s) {
  const [y, m, d] = s.split("-").map(Number);
  return toDay(y, m, d);
}

export function dayToIso(n) {
  const { y, m, d } = fromDay(n);
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

export function dayToBr(n) {
  const { y, m, d } = fromDay(n);
  return `${String(d).padStart(2, "0")}/${String(m).padStart(2, "0")}/${y}`;
}

export function addMonths(day, k) {
  const { y, m, d } = fromDay(day);
  const t = m - 1 + k;
  const yy = y + Math.floor(t / 12);
  const mm = ((t % 12) + 12) % 12 + 1;
  return toDay(yy, mm, d);
}

export function easter(y) {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100;
  const d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4), k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return toDay(y, month, day);
}

export function nationalHolidays(y, nov20 = true) {
  const e = easter(y);
  const h = [
    toDay(y, 1, 1), e - 48, e - 47, e - 2, toDay(y, 4, 21), toDay(y, 5, 1), e + 60,
    toDay(y, 9, 7), toDay(y, 10, 12), toDay(y, 11, 2), toDay(y, 11, 15), toDay(y, 12, 25),
  ];
  if (nov20 && y >= 2024) h.push(toDay(y, 11, 20));
  return h;
}

export const START = toDay(1990, 1, 1);
export const END = toDay(2101, 1, 1);
export const SWITCH = toDay(2023, 12, 26);

function build(nov20) {
  const n = END - START;
  const bd = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const wd = (START + i + 3) % 7; // 0 = segunda
    bd[i] = wd < 5 ? 1 : 0;
  }
  for (let y = 1990; y < 2101; y++) {
    for (const h of nationalHolidays(y, nov20)) bd[h - START] = 0;
  }
  const cum = new Int32Array(n + 1);
  for (let i = 0; i < n; i++) cum[i + 1] = cum[i] + bd[i];
  return { bd, cum };
}

const OLD = build(false);
const NEW = build(true);
const cal = (asof) => (asof >= SWITCH ? NEW : OLD);

/** Dias úteis em [a, b): a inclusive, b exclusive. */
export function du(a, b, asof = a) {
  const c = cal(asof).cum;
  return c[b - START] - c[a - START];
}

export function isBD(d, asof = d) {
  return cal(asof).bd[d - START] === 1;
}

/** n-ésimo dia útil estritamente após d. */
export function nextBD(d, asof = d, n = 1) {
  if (!Number.isInteger(d) || d < START || d >= END) throw new RangeError(`data fora do calendário: ${d}`);
  const bd = cal(asof).bd;
  let i = d - START, k = 0;
  while (k < n && i < bd.length) {
    i++;
    if (bd[i]) k++;
  }
  return i + START;
}

/** d se for dia útil, senão o próximo dia útil. */
export function adjFollowing(d, asof = d) {
  return isBD(d, asof) ? d : nextBD(d, asof);
}
