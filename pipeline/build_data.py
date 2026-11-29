"""Gera os dados estáticos do site a partir do CSV do Tesouro Transparente.

Uso (na raiz do repositório):

    python -m pipeline.build_data              # baixa o CSV e gera site/data
    python -m pipeline.build_data --csv x.csv  # usa um CSV local

Etapas:
1. lê o histórico de taxas e preços (Tesouro Direto, manhã);
2. infere o VNA (IPCA, IGP-M e Selic) implícito nos PUs Base: VNA = PU / cotação;
3. valida o motor de precificação, comparando o PU recalculado com o publicado;
4. grava um JSON por título, a série de VNA e os metadados em ``site/data``.
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import sys
import time
from pathlib import Path

import numpy as np
import pandas as pd
import requests

from . import calendario as cal
from .titulos import TIPOS, cotacao, make_titulo

CSV_URL = (
    "https://www.tesourotransparente.gov.br/ckan/dataset/"
    "df56aa42-484a-4a59-8184-7676580c81e3/resource/"
    "796d2059-14e9-44e3-80c9-2d9e30b405c1/download/precotaxatesourodireto.csv"
)
ROOT = Path(__file__).resolve().parents[1]
SITE_DATA = ROOT / "site" / "data"
ANBIMA_DIR = ROOT / "data" / "anbima"
# Cópia do CSV versionada no repositório. O servidor do Tesouro recusa conexões
# vindas de fora do Brasil (como os servidores do GitHub Actions), então a
# atualização local (scripts/atualizar_local.ps1) baixa o CSV e o envia para cá.
CSV_RESERVA = ROOT / "data" / "tesouro" / "precotaxatesourodireto.csv"
CABECALHO = "Tipo Titulo;Data Vencimento;Data Base;"

# Incerteza de arredondamento: taxas com 2 casas (±0,005 p.p.) e PU truncado em 2 casas
# (o PU publicado pelo Tesouro é truncado: o valor verdadeiro está em [PU, PU + 0,01))
SIG_TAXA = 0.00005 / np.sqrt(3)
SIG_PU = 0.01 / np.sqrt(12)
MEIO_CENTAVO = 0.005


def trunc2(x):
    return np.floor(np.asarray(x) * 100 + 1e-7) / 100


def log(msg: str) -> None:
    print(msg, flush=True)


def download_csv(dest: Path, url: str = CSV_URL, retries: int = 3) -> Path:
    """Baixa o CSV para um arquivo temporário, confere e só então substitui ``dest``."""
    headers = {"User-Agent": "tesouro-direto-analytics"}
    tmp = dest.with_name(dest.name + ".tmp")
    dest.parent.mkdir(parents=True, exist_ok=True)
    ultimo_erro = None
    for attempt in range(1, retries + 1):
        try:
            with requests.get(url, headers=headers, timeout=120, stream=True) as r:
                r.raise_for_status()
                with open(tmp, "wb") as f:
                    for chunk in r.iter_content(1 << 20):
                        f.write(chunk)
            with open(tmp, encoding="latin-1") as f:
                cab = f.readline()
                n = 1 + sum(1 for _ in f)
            if not cab.startswith(CABECALHO) or n < 100_000:
                raise ValueError(f"arquivo inesperado ({n} linhas; cabeçalho: {cab[:60]!r})")
            tmp.replace(dest)
            log(f"CSV baixado: {dest.stat().st_size / 1e6:.1f} MB, {n} linhas")
            return dest
        except (requests.RequestException, ValueError) as exc:
            ultimo_erro = exc
            log(f"Falha ao baixar o CSV (tentativa {attempt}/{retries}): {exc}")
            if attempt < retries:
                time.sleep(5 * attempt)
    tmp.unlink(missing_ok=True)
    raise RuntimeError(f"Não foi possível baixar o CSV do Tesouro Transparente: {ultimo_erro}")


def obter_csv() -> Path:
    """CSV mais recente: baixa do Tesouro; se for recusado, usa a cópia do repositório."""
    try:
        return download_csv(ROOT / "build" / "precotaxatesourodireto.csv")
    except RuntimeError as exc:
        if not CSV_RESERVA.exists():
            raise SystemExit(str(exc))
        log(f"AVISO: {exc}")
        log(f"Usando a cópia versionada em {CSV_RESERVA.relative_to(ROOT)} "
            "(enviada pela atualização local, scripts/atualizar_local.ps1).")
        return CSV_RESERVA


def load_csv(path: Path) -> pd.DataFrame:
    df = pd.read_csv(path, sep=";", decimal=",", encoding="latin-1")
    df.columns = ["tipo", "venc_s", "base_s", "tc", "tv", "puc", "puv", "pub"]
    df["tipo"] = df["tipo"].str.strip()
    venc = pd.to_datetime(df["venc_s"], format="%d/%m/%Y")
    base = pd.to_datetime(df["base_s"], format="%d/%m/%Y")
    epoch = pd.Timestamp("1970-01-01")
    df["vd"] = (venc - epoch).dt.days.astype(np.int64)
    df["bd"] = (base - epoch).dt.days.astype(np.int64)
    df["venc"] = venc.dt.date
    for c in ["tc", "tv", "puc", "puv", "pub"]:
        df[c] = pd.to_numeric(df[c], errors="coerce")
    n0 = len(df)
    df = df[(df["pub"] > 0) & df["tv"].notna()].copy()
    df = df.drop_duplicates(["tipo", "vd", "bd"], keep="last")
    desconhecidos = sorted(set(df["tipo"]) - set(TIPOS))
    if desconhecidos:
        log(f"AVISO: tipos sem modelo de precificação (ignorados): {desconhecidos}")
        df = df[df["tipo"].isin(TIPOS)]
    log(f"{len(df)} linhas válidas de {n0} ({df['bd'].min()}..{df['bd'].max()})")
    return df.sort_values(["tipo", "vd", "bd"]).reset_index(drop=True)


def price_rows(df: pd.DataFrame) -> pd.DataFrame:
    """Cotação e duration de cada linha (liquidação D0, taxa de venda)."""
    partes = []
    for (tipo, venc), g in df.groupby(["tipo", "venc"], sort=False):
        t = make_titulo(tipo, venc)
        g = g.copy()
        cot, mac, _ = cotacao(t, g["bd"].values, g["bd"].values, g["tv"].values / 100)
        g["cot"] = cot
        g["mod"] = mac / (1 + g["tv"].values / 100)
        g["id"] = t.id
        g["idx"] = t.indexador
        partes.append(g)
    return pd.concat(partes, ignore_index=True)


def infer_vna(df: pd.DataFrame, datas: np.ndarray):
    """VNA por indexador e fator de escala por título.

    Para cada título indexado: VNA_i = PU_base / cotação(taxa de venda).
    Em cada data, o VNA do indexador é a média ponderada pela precisão
    (inverso da variância do erro de arredondamento) dos títulos que não
    destoam da mediana. Títulos com data-base de VNA diferente (ex.: NTN-C
    2006) recebem um fator de escala constante.
    """
    out, escalas = {}, {}
    for idx in ["IPCA", "IGPM", "SELIC"]:
        d = df[(df["idx"] == idx) & (df["cot"] > 0)].copy()
        d["v"] = (d["pub"] + MEIO_CENTAVO) / d["cot"]  # PU truncado -> ponto médio
        d["s"] = np.sqrt((d["mod"] * SIG_TAXA) ** 2 + (SIG_PU / d["pub"]) ** 2)
        # 1) escala por título
        med = d.groupby("bd")["v"].transform("median")
        ratio = (d["v"] / med).groupby(d["id"]).median()
        for tid, r in ratio.items():
            escalas[tid] = 1.0 if abs(r - 1) < 1e-3 else float(r)
        d["v"] = d["v"] / d["id"].map(escalas)
        # 2) mediana robusta e 3) média ponderada dos consistentes
        med = d.groupby("bd")["v"].transform("median")
        ok = (d["v"] / med - 1).abs() <= np.maximum(6 * d["s"], 3e-4)
        d = d[ok]
        w = 1.0 / d["s"] ** 2
        num = (w * d["v"]).groupby(d["bd"]).sum()
        den = w.groupby(d["bd"]).sum()
        serie = (num / den).reindex(datas)
        # preenche lacunas por interpolação log-linear
        s = np.log(serie)
        s = s.interpolate(limit_area="inside")
        out[idx] = np.exp(s).values
        log(f"VNA {idx}: {serie.notna().sum()} datas; último = {out[idx][-1]:.6f}")
    return out, escalas


def validate(df: pd.DataFrame, datas: np.ndarray, vna: dict, escalas: dict) -> dict:
    """Compara PU Base e PU Compra recalculados com os publicados."""
    pos = {int(d): i for i, d in enumerate(datas)}
    res = {}
    for tipo, g in df.groupby("tipo"):
        n = len(g)
        base_mod = np.full(n, 1000.0)
        base_d1 = np.full(n, 1000.0)
        d1 = np.array([cal.next_business_day(int(b)) for b in g["bd"].values])
        ok_d1 = np.ones(n, dtype=bool)
        idx = g["idx"].iloc[0]
        if idx:
            esc = g["id"].map(escalas).values
            ii = np.array([pos[int(b)] for b in g["bd"].values])
            base_mod = vna[idx][ii] * esc
            nxt = np.minimum(ii + 1, len(datas) - 1)
            ok_d1 = datas[nxt] == d1
            base_d1 = vna[idx][nxt] * esc
        pu_base = trunc2(base_mod * g["cot"].values)
        e_base = np.abs(pu_base - g["pub"].values)
        # PU de compra: liquidação em D+1 à taxa de compra
        cot_c = np.zeros(n)
        for tid, h in g.groupby("id"):
            t = make_titulo(tipo, h["venc"].iloc[0])
            loc = g.index.get_indexer(h.index)
            c, _, _ = cotacao(t, d1[loc], h["bd"].values, h["tc"].values / 100)
            cot_c[loc] = c
        pu_c = trunc2(base_d1 * cot_c)
        mc = (g["puc"].values > 0) & ok_d1
        e_c = np.abs(pu_c - g["puc"].values)[mc]
        r_base = e_base / g["pub"].values
        r_c = e_c / g["puc"].values[mc]

        def resumo(e, r):
            if e.size == 0:
                return None
            return {"exato": round(float((e < 0.005).mean()), 4),
                    "ate_1_centavo": round(float((e <= 0.0101).mean()), 4),
                    "erro_rel_ate_0_01pct": round(float((r <= 1e-4).mean()), 4),
                    "erro_rel_mediano": float(f"{np.median(r):.3g}"),
                    "erro_rel_p99": float(f"{np.quantile(r, 0.99):.3g}")}

        res[tipo] = {"linhas": int(n), "pu_base": resumo(e_base, r_base),
                     "pu_compra": resumo(e_c, r_c)}
        log(f"  {tipo:<42} PU base: {res[tipo]['pu_base']['exato']:.2%} idêntico, "
            f"{res[tipo]['pu_base']['erro_rel_ate_0_01pct']:.2%} até 0,01% | PU compra: "
            f"{(res[tipo]['pu_compra'] or {}).get('erro_rel_ate_0_01pct', 0):.2%} até 0,01%")
    return res


def _num(x, nd=2):
    return None if x is None or not np.isfinite(x) or x <= 0 else round(float(x), nd)


def write_outputs(df: pd.DataFrame, datas: np.ndarray, vna: dict, escalas: dict,
                  validacao: dict, out_dir: Path) -> None:
    (out_dir / "titulos").mkdir(parents=True, exist_ok=True)
    titulos = []
    for (tipo, venc), g in df.groupby(["tipo", "venc"], sort=False):
        t = make_titulo(tipo, venc)
        g = g.sort_values("bd")
        serie = {
            "d": g["bd"].astype(int).tolist(),
            "tc": [round(float(x), 2) for x in g["tc"]],
            "tv": [round(float(x), 2) for x in g["tv"]],
            "puc": [_num(x) for x in g["puc"]],
            "puv": [_num(x) for x in g["puv"]],
            "pub": [_num(x) for x in g["pub"]],
        }
        with open(out_dir / "titulos" / f"{t.id}.json", "w", encoding="utf-8") as f:
            json.dump(serie, f, separators=(",", ":"))
        titulos.append({
            "id": t.id, "tipo": tipo, "codigo": t.codigo, "sigla": t.sigla,
            "indexador": t.indexador, "estrutura": t.estrutura, "cupom": t.cupom,
            "parcelas": t.parcelas, "vencimento": venc.isoformat(),
            "inicio": cal.from_day(int(g["bd"].iloc[0])).isoformat(),
            "fim": cal.from_day(int(g["bd"].iloc[-1])).isoformat(),
            "n": int(len(g)), "escala": round(escalas.get(t.id, 1.0), 8),
        })
    titulos.sort(key=lambda x: (list(TIPOS).index(x["tipo"]), x["vencimento"]))
    vna_json = {"d": [int(x) for x in datas]}
    for k, v in vna.items():
        vna_json[k] = [None if not np.isfinite(x) else round(float(x), 6) for x in v]
    with open(out_dir / "vna.json", "w", encoding="utf-8") as f:
        json.dump(vna_json, f, separators=(",", ":"))
    meta = {
        "gerado_em": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "data_ultima": cal.from_day(int(datas[-1])).isoformat(),
        "data_primeira": cal.from_day(int(datas[0])).isoformat(),
        "fonte": CSV_URL,
        "nov20_switch": cal.NOV20_SWITCH.isoformat(),
        "tipos": [{"tipo": k, "codigo": v[0], "sigla": v[1], "indexador": v[2],
                   "estrutura": v[3]} for k, v in TIPOS.items()
                  if any(t["tipo"] == k for t in titulos)],
        "titulos": titulos,
        "validacao": validacao,
    }
    with open(out_dir / "meta.json", "w", encoding="utf-8") as f:
        json.dump(meta, f, ensure_ascii=False, indent=1)
    log(f"{len(titulos)} títulos gravados em {out_dir}")


def write_anbima(out_dir: Path) -> None:
    """Copia o histórico acumulado de VNA e ETTJ da ANBIMA para o site."""
    payload = {"vna": [], "ettj": []}
    vna_csv = ANBIMA_DIR / "vna.csv"
    if vna_csv.exists():
        v = pd.read_csv(vna_csv)
        payload["vna"] = v.where(v.notna(), None).to_dict(orient="records")
    ettj_json = ANBIMA_DIR / "ettj.json"
    if ettj_json.exists():
        payload["ettj"] = json.loads(ettj_json.read_text(encoding="utf-8"))
    with open(out_dir / "anbima.json", "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, separators=(",", ":"))
    log(f"ANBIMA: {len(payload['vna'])} datas de VNA, {len(payload['ettj'])} de ETTJ")


def write_fixtures(df: pd.DataFrame, path: Path, n: int = 600) -> None:
    """Casos de teste para conferir o motor JavaScript contra o Python."""
    rng = np.random.default_rng(42)
    amostra = df.iloc[rng.choice(len(df), size=min(n, len(df)), replace=False)]
    casos = []
    for r in amostra.itertuples():
        t = make_titulo(r.tipo, r.venc)
        liq = cal.next_business_day(int(r.bd))
        for liq_, taxa in ((int(r.bd), r.tv / 100), (liq, r.tc / 100)):
            cot, mac, conv = cotacao(t, [liq_], [int(r.bd)], [taxa])
            casos.append({"tipo": r.tipo, "vencimento": r.venc.isoformat(),
                          "liq": liq_, "asof": int(r.bd), "taxa": taxa,
                          "cot": float(cot[0]), "mac": float(mac[0]),
                          "conv": float(conv[0])})
    du_casos = []
    for _ in range(300):
        a = int(rng.integers(cal.to_day(dt.date(2004, 1, 1)), cal.to_day(dt.date(2027, 1, 1))))
        b = a + int(rng.integers(1, 365 * 40))
        du_casos.append({"a": a, "b": b, "du": int(cal.du(a, b, a))})
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        json.dump({"precificacao": casos, "dias_uteis": du_casos}, f, ensure_ascii=False)
    log(f"{len(casos)} casos de teste gravados em {path}")


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--csv", type=Path, help="CSV local (senão baixa do Tesouro Transparente)")
    ap.add_argument("--out", type=Path, default=SITE_DATA)
    ap.add_argument("--fixtures", type=Path, help="grava casos de teste para o motor JS")
    ap.add_argument("--apenas-baixar", action="store_true",
                    help=f"só baixa o CSV para {CSV_RESERVA.relative_to(ROOT)} (atualização local)")
    args = ap.parse_args(argv)
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")

    if args.apenas_baixar:
        try:
            download_csv(CSV_RESERVA)
        except RuntimeError as exc:
            raise SystemExit(str(exc))
        ultima = cal.from_day(int(load_csv(CSV_RESERVA)["bd"].max()))
        log(f"DATA_ULTIMA={ultima.isoformat()}")
        return 0

    csv_path = args.csv or obter_csv()
    df = load_csv(csv_path)
    df = price_rows(df)
    datas = np.array(sorted(df["bd"].unique()), dtype=np.int64)
    vna, escalas = infer_vna(df, datas)
    fora = {k: v for k, v in escalas.items() if v != 1.0}
    if fora:
        log(f"Títulos com data-base de VNA distinta (fator de escala): {fora}")
    log("Validação do motor de precificação (PU recalculado x publicado):")
    validacao = validate(df, datas, vna, escalas)
    write_outputs(df, datas, vna, escalas, validacao, args.out)
    write_anbima(args.out)
    if args.fixtures:
        write_fixtures(df, args.fixtures)
    return 0


if __name__ == "__main__":
    sys.exit(main())
