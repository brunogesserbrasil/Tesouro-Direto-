"""Características e fluxos de caixa dos títulos do Tesouro Direto.

Fórmulas conforme a "Metodologia ANBIMA de Precificação de Títulos Públicos
Federais" (nov/2023) e as regras do Tesouro Direto para o NTN-B1
(Tesouro Renda+ e Tesouro Educa+):

* LTN (Tesouro Prefixado): PU = 1000 / (1 + taxa)^(du/252)
* NTN-F (Prefixado com Juros Semestrais): cupom de 10% a.a. -> (1,10)^(1/2) - 1 por semestre
* NTN-B Principal (IPCA+): PU = VNA x 1 / (1 + taxa)^(du/252)
* NTN-B (IPCA+ com Juros Semestrais): cupom de 6% a.a.; PU = VNA x cotação
* NTN-C (IGP-M+ com Juros Semestrais): cupom de 6% a.a. (12% a.a. no vencimento 2031)
* LFT (Tesouro Selic): PU = VNA x 1 / (1 + taxa)^(du/252)
* NTN-B1 Renda+: 240 parcelas mensais de VNA/240 (dia 15), a última no vencimento
* NTN-B1 Educa+: 60 parcelas mensais de VNA/60 (dia 15), a última no vencimento
"""
from __future__ import annotations

import datetime as dt
from dataclasses import dataclass

import numpy as np

from . import calendario as cal

# tipo (nome no CSV) -> (código, sigla, indexador, estrutura, cupom a.a., nº parcelas)
TIPOS = {
    "Tesouro Prefixado": ("LTN", "LTN", None, "bullet", 0.0, 1),
    "Tesouro Prefixado com Juros Semestrais": ("NTNF", "NTN-F", None, "semestral", 0.10, 0),
    "Tesouro IPCA+": ("NTNBP", "NTN-B Principal", "IPCA", "bullet", 0.0, 1),
    "Tesouro IPCA+ com Juros Semestrais": ("NTNB", "NTN-B", "IPCA", "semestral", 0.06, 0),
    "Tesouro Selic": ("LFT", "LFT", "SELIC", "bullet", 0.0, 1),
    "Tesouro IGPM+ com Juros Semestrais": ("NTNC", "NTN-C", "IGPM", "semestral", 0.06, 0),
    "Tesouro Renda+ Aposentadoria Extra": ("RENDA", "NTN-B1 (Renda+)", "IPCA", "mensal", 0.0, 240),
    "Tesouro Educa+": ("EDUCA", "NTN-B1 (Educa+)", "IPCA", "mensal", 0.0, 60),
}

# Exceções de cupom identificadas na calibração com os preços do Tesouro
CUPOM_EXCECOES = {("NTNC", dt.date(2031, 1, 1)): 0.12}


def add_months(d: dt.date, m: int) -> dt.date:
    y, mo = divmod(d.month - 1 + m, 12)
    return dt.date(d.year + y, mo + 1, d.day)


@dataclass
class Titulo:
    tipo: str
    vencimento: dt.date
    codigo: str
    sigla: str
    indexador: str | None
    estrutura: str
    cupom: float
    parcelas: int

    @property
    def id(self) -> str:
        return f"{self.codigo}_{self.vencimento.isoformat()}"

    @property
    def valor_base(self) -> float:
        """Valor nominal de referência (R$ 1.000 para prefixados)."""
        return 1000.0

    def fluxos(self, desde: dt.date = dt.date(2000, 1, 1)):
        """Datas (dias desde 1970) e valores por unidade de VN/VNA."""
        venc = self.vencimento
        if self.estrutura == "bullet":
            datas = [venc]
            valores = [1.0]
        elif self.estrutura == "semestral":
            c = (1.0 + self.cupom) ** 0.5 - 1.0
            datas = []
            k = 0
            while True:
                d = add_months(venc, -6 * k)
                if d < desde:
                    break
                datas.append(d)
                k += 1
            datas = datas[::-1]
            valores = [c] * len(datas)
            valores[-1] += 1.0
        elif self.estrutura == "mensal":
            n = self.parcelas
            datas = [add_months(venc, -k) for k in range(n)][::-1]
            valores = [1.0 / n] * n
        else:  # pragma: no cover
            raise ValueError(self.estrutura)
        return (np.array([cal.to_day(d) for d in datas], dtype=np.int64),
                np.array(valores, dtype=float))


def make_titulo(tipo: str, vencimento: dt.date) -> Titulo | None:
    spec = TIPOS.get(tipo)
    if spec is None:
        return None
    codigo, sigla, idx, estrutura, cupom, parcelas = spec
    cupom = CUPOM_EXCECOES.get((codigo, vencimento), cupom)
    return Titulo(tipo, vencimento, codigo, sigla, idx, estrutura, cupom, parcelas)


def cotacao(t: Titulo, liq, asof, taxa):
    """Cotação (por unidade de VN/VNA), duration de Macaulay e convexidade.

    liq, asof: arrays de datas (dias) de liquidação e de referência;
    taxa: array de taxas em forma decimal (0,1234 = 12,34% a.a.).
    Fluxos com data <= liquidação já foram pagos e são excluídos.
    """
    liq = np.atleast_1d(np.asarray(liq, dtype=np.int64))
    asof = np.atleast_1d(np.asarray(asof, dtype=np.int64))
    taxa = np.atleast_1d(np.asarray(taxa, dtype=float))
    fd, fv = t.fluxos()
    keep = fd > liq.min()
    fd, fv = fd[keep], fv[keep]
    if fd.size == 0:
        z = np.zeros(liq.shape)
        return z, z, z
    n_du = cal.du(liq[:, None], fd[None, :], asof[:, None]).astype(float)
    vivo = fd[None, :] > liq[:, None]
    anos = n_du / 252.0
    um_mais = 1.0 + taxa[:, None]
    pv = np.where(vivo, fv[None, :] * um_mais ** (-anos), 0.0)
    cot = pv.sum(axis=1)
    with np.errstate(invalid="ignore", divide="ignore"):
        mac = (pv * anos).sum(axis=1) / cot
        conv = (pv * anos * (anos + 1.0)).sum(axis=1) / cot / (1.0 + taxa) ** 2
    return cot, mac, conv
