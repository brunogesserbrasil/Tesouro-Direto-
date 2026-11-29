"""Testes do pipeline: calendário, precificação, VNA implícito e parsers da ANBIMA.

Rodar na raiz do repositório:  python -m pytest -q
"""
import datetime as dt
from pathlib import Path

import numpy as np
import pytest

from pipeline import anbima
from pipeline import build_data as b
from pipeline import calendario as cal
from pipeline.titulos import cotacao, make_titulo

FIX = Path(__file__).parent / "fixtures"
D = cal.to_day


# ---------------------------------------------------------------- calendário
def test_feriados_moveis_2026():
    h = cal.national_holidays(2026)
    assert dt.date(2026, 2, 16) in h and dt.date(2026, 2, 17) in h  # Carnaval
    assert dt.date(2026, 4, 3) in h  # Sexta-feira Santa
    assert dt.date(2026, 6, 4) in h  # Corpus Christi
    assert dt.date(2026, 11, 20) in h  # Consciência Negra


def test_dias_uteis_conhecidos():
    # LTN 01/01/2029 em 27/11/2026: 523 dias úteis (PU Base do Tesouro = 763,98 a 13,85%)
    assert cal.du(D(dt.date(2026, 11, 27)), D(dt.date(2029, 1, 1))) == 523
    assert cal.next_business_day(D(dt.date(2026, 11, 13))) == D(dt.date(2026, 11, 16))


def test_calendario_as_of_20_de_novembro():
    a, b_ = D(dt.date(2023, 12, 22)), D(dt.date(2029, 1, 1))
    antes = cal.du(a, b_, asof=D(dt.date(2023, 12, 22)))
    depois = cal.du(a, b_, asof=D(dt.date(2023, 12, 26)))
    assert antes - depois == 4  # 20/11 de 2024, 2025, 2026 e 2028 (2027 cai num sábado)


# ---------------------------------------------------------------- precificação
def test_ltn_pu_base():
    t = make_titulo("Tesouro Prefixado", dt.date(2029, 1, 1))
    d0 = D(dt.date(2026, 11, 27))
    cot, mac, _ = cotacao(t, [d0], [d0], [0.1385])
    assert b.trunc2(1000 * cot[0]) == 763.98  # o Tesouro trunca o PU em 2 casas
    assert mac[0] == pytest.approx(523 / 252)


def test_fluxos_ntnb_e_renda():
    t = make_titulo("Tesouro IPCA+ com Juros Semestrais", dt.date(2035, 5, 15))
    d, v = t.fluxos()
    assert cal.from_day(d[-1]) == dt.date(2035, 5, 15)
    assert v[0] == pytest.approx(1.06 ** 0.5 - 1)
    assert v[-1] == pytest.approx(1.06 ** 0.5)
    r = make_titulo("Tesouro Renda+ Aposentadoria Extra", dt.date(2084, 12, 15))
    d, v = r.fluxos()
    assert len(d) == 240 and cal.from_day(d[0]) == dt.date(2065, 1, 15)
    assert v.sum() == pytest.approx(1.0)
    assert make_titulo("Tesouro IGPM+ com Juros Semestrais", dt.date(2031, 1, 1)).cupom == 0.12


@pytest.fixture(scope="module")
def amostra():
    df = b.price_rows(b.load_csv(FIX / "amostra_tesouro.csv"))
    datas = np.array(sorted(df["bd"].unique()), dtype=np.int64)
    vna, escalas = b.infer_vna(df, datas)
    return df, datas, vna, escalas


def test_vna_implicito_bate_com_anbima(amostra):
    _, datas, vna, _ = amostra
    i = list(datas).index(D(dt.date(2026, 11, 27)))
    # VNA publicado pela ANBIMA em 27/11/2026
    assert vna["IPCA"][i] == pytest.approx(4779.490091, rel=1e-5)
    assert vna["SELIC"][i] == pytest.approx(20386.524165, rel=1e-5)


def test_validacao_reproduz_pu_base(amostra):
    df, datas, vna, escalas = amostra
    res = b.validate(df, datas, vna, escalas)
    for tipo in ["Tesouro Prefixado", "Tesouro Prefixado com Juros Semestrais"]:
        assert res[tipo]["pu_base"]["exato"] >= 0.98, tipo
    for tipo in ["Tesouro IPCA+", "Tesouro IPCA+ com Juros Semestrais",
                 "Tesouro Renda+ Aposentadoria Extra", "Tesouro Educa+"]:
        assert res[tipo]["pu_base"]["ate_1_centavo"] >= 0.98, tipo
    assert res["Tesouro Selic"]["pu_base"]["erro_rel_ate_0_01pct"] >= 0.9


# ---------------------------------------------------------------- download
def test_usa_copia_versionada_quando_o_tesouro_recusa(monkeypatch):
    def recusa(*a, **k):
        raise RuntimeError("Connection reset by peer")

    reserva = FIX / "amostra_tesouro.csv"
    monkeypatch.setattr(b, "download_csv", recusa)
    monkeypatch.setattr(b, "CSV_RESERVA", reserva)
    monkeypatch.setattr(b, "ROOT", FIX.parent.parent)
    assert b.obter_csv() == reserva


def test_sem_copia_versionada_falha(monkeypatch, tmp_path):
    monkeypatch.setattr(b, "download_csv", lambda *a, **k: (_ for _ in ()).throw(RuntimeError("x")))
    monkeypatch.setattr(b, "CSV_RESERVA", tmp_path / "nao_existe.csv")
    with pytest.raises(SystemExit):
        b.obter_csv()


# ---------------------------------------------------------------- ANBIMA
def test_parse_vna_anbima():
    txt = (FIX / "anbima_vna_2026-11-27.csv").read_bytes().decode("latin-1")
    rec = anbima.parse_vna(txt, dt.date(2026, 11, 27))
    assert rec["ntnb"] == pytest.approx(4779.490091)
    assert rec["ntnc"] == pytest.approx(6844.943569)
    assert rec["lft"] == pytest.approx(20386.524165)
    assert rec["ntnb_ref"] == "P"


def test_parse_ettj_e_svensson():
    txt = (FIX / "anbima_ettj_2026-11-27.csv").read_bytes().decode("latin-1")
    rec = anbima.parse_ettj(txt, dt.date(2026, 11, 27))
    p = rec["params"]["pre"]
    t = 1.0
    e1, e2 = np.exp(-p["l1"] * t), np.exp(-p["l2"] * t)
    f1 = (1 - e1) / (p["l1"] * t)
    r = p["b1"] + p["b2"] * f1 + p["b3"] * (f1 - e1) + p["b4"] * ((1 - e2) / (p["l2"] * t) - e2)
    vert = {v[0]: v for v in rec["vertices"]}
    assert r * 100 == pytest.approx(vert[252][2], abs=1e-3)  # 13,5898% a.a.
    assert len(rec["vertices"]) > 60
