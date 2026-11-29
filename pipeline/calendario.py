"""Calendário de dias úteis (feriados nacionais ANBIMA) com contagem "as-of".

O Tesouro Direto conta dias úteis com o calendário de feriados nacionais
(o mesmo da ANBIMA). O feriado de 20/11 (Dia da Consciência Negra) virou
feriado nacional pela Lei 14.759/2023. Os preços do Tesouro passaram a
considerá-lo a partir de 26/12/2023. Antes disso, os dias 20/11 de 2024 em
diante contavam como dias úteis nos preços publicados. Para reproduzir os
preços históricos, a contagem de dias úteis depende da data de referência
(``asof``) do cálculo.

As datas são representadas como inteiros: dias desde 1970-01-01.
"""
from __future__ import annotations

import datetime as dt

import numpy as np

EPOCH = dt.date(1970, 1, 1)
CAL_START = dt.date(1990, 1, 1)
CAL_END = dt.date(2101, 1, 1)
NOV20_SWITCH = dt.date(2023, 12, 26)


def to_day(d: dt.date) -> int:
    return (d - EPOCH).days


def from_day(n: int) -> dt.date:
    return EPOCH + dt.timedelta(days=int(n))


START_DAY = to_day(CAL_START)
END_DAY = to_day(CAL_END)
SWITCH_DAY = to_day(NOV20_SWITCH)


def easter(y: int) -> dt.date:
    """Domingo de Páscoa (algoritmo de Meeus/Jones/Butcher)."""
    a = y % 19
    b, c = divmod(y, 100)
    d, e = divmod(b, 4)
    f = (b + 8) // 25
    g = (b - f + 1) // 3
    h = (19 * a + b - d - g + 15) % 30
    i, k = divmod(c, 4)
    l_ = (32 + 2 * e + 2 * i - h - k) % 7
    m = (a + 11 * h + 22 * l_) // 451
    month = (h + l_ - 7 * m + 114) // 31
    day = (h + l_ - 7 * m + 114) % 31 + 1
    return dt.date(y, month, day)


def national_holidays(year: int, include_nov20: bool = True) -> set[dt.date]:
    e = easter(year)
    hol = {
        dt.date(year, 1, 1),    # Confraternização Universal
        e - dt.timedelta(48),   # Carnaval (segunda)
        e - dt.timedelta(47),   # Carnaval (terça)
        e - dt.timedelta(2),    # Sexta-feira Santa
        dt.date(year, 4, 21),   # Tiradentes
        dt.date(year, 5, 1),    # Dia do Trabalho
        e + dt.timedelta(60),   # Corpus Christi
        dt.date(year, 9, 7),    # Independência
        dt.date(year, 10, 12),  # N. Sra. Aparecida
        dt.date(year, 11, 2),   # Finados
        dt.date(year, 11, 15),  # Proclamação da República
        dt.date(year, 12, 25),  # Natal
    }
    if include_nov20 and year >= 2024:
        hol.add(dt.date(year, 11, 20))  # Consciência Negra (Lei 14.759/2023)
    return hol


def _build(include_nov20: bool):
    n = END_DAY - START_DAY
    days = np.arange(START_DAY, END_DAY)
    weekday = (days + 3) % 7  # 1970-01-01 foi quinta-feira -> 0 = segunda
    is_bd = weekday < 5
    for y in range(CAL_START.year, CAL_END.year):
        for h in national_holidays(y, include_nov20):
            is_bd[to_day(h) - START_DAY] = False
    cum = np.zeros(n + 1, dtype=np.int64)
    cum[1:] = np.cumsum(is_bd)
    return is_bd, cum


_BD_OLD, _CUM_OLD = _build(False)
_BD_NEW, _CUM_NEW = _build(True)


def du(a, b, asof=None):
    """Dias úteis em [a, b) (a inclusive, b exclusive), vetorizado.

    ``asof`` é a data de referência do cálculo e escolhe o calendário
    (com ou sem 20/11). Por padrão ``asof = a``.
    """
    a = np.asarray(a, dtype=np.int64)
    b = np.asarray(b, dtype=np.int64)
    asof = a if asof is None else np.asarray(asof, dtype=np.int64)
    ia, ib = a - START_DAY, b - START_DAY
    new = _CUM_NEW[ib] - _CUM_NEW[ia]
    old = _CUM_OLD[ib] - _CUM_OLD[ia]
    return np.where(asof >= SWITCH_DAY, new, old)


def is_business_day(d: int, asof: int | None = None) -> bool:
    asof = d if asof is None else asof
    arr = _BD_NEW if asof >= SWITCH_DAY else _BD_OLD
    return bool(arr[d - START_DAY])


def next_business_day(d: int, asof: int | None = None, n: int = 1) -> int:
    """n-ésimo dia útil após ``d`` (estritamente posterior)."""
    asof = d if asof is None else asof
    arr = _BD_NEW if asof >= SWITCH_DAY else _BD_OLD
    i = d - START_DAY
    k = 0
    while k < n:
        i += 1
        if arr[i]:
            k += 1
    return i + START_DAY


def adjust_following(d: int, asof: int | None = None) -> int:
    """``d`` se for dia útil, senão o próximo dia útil."""
    return d if is_business_day(d, asof) else next_business_day(d, asof)
