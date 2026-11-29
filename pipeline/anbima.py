"""Coleta diária do VNA e da ETTJ (curva zero) publicados pela ANBIMA.

A ANBIMA disponibiliza apenas os últimos 5 dias úteis nessas consultas.
Por isso este script roda todo dia (GitHub Actions) e acumula o histórico em
``data/anbima/vna.csv`` e ``data/anbima/ettj.json``.

Uso:  python -m pipeline.anbima [--dias 5]
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import sys
from pathlib import Path

import pandas as pd
import requests

from . import calendario as cal

ROOT = Path(__file__).resolve().parents[1]
ANBIMA_DIR = ROOT / "data" / "anbima"
VNA_URL = "https://www.anbima.com.br/informacoes/vna/vna-down.asp"
ETTJ_URL = "https://www.anbima.com.br/informacoes/est-termo/CZ-down.asp"
HEADERS = {"User-Agent": "Mozilla/5.0 (compatible; tesouro-direto-analytics)"}


def _num(s: str):
    s = s.strip()
    if not s:
        return None
    return float(s.replace(".", "").replace(",", "."))


def fetch_vna(d: dt.date) -> dict | None:
    data = {"Data": d.strftime("%d%m%Y"), "escolha": "2", "Idioma": "PT",
            "saida": "csv", "Inicio": d.strftime("%d/%m/%Y")}
    r = requests.post(VNA_URL, data=data, headers=HEADERS, timeout=60)
    r.raise_for_status()
    return parse_vna(r.content.decode("latin-1"), d)


def parse_vna(txt: str, d: dt.date) -> dict | None:
    rec = {"data": d.isoformat()}
    for line in txt.splitlines():
        p = line.split(";")
        if len(p) >= 3 and p[0] in ("NTN-B", "NTN-C", "LFT"):
            k = p[0].replace("-", "").lower()
            rec[k] = _num(p[2])
            if len(p) >= 5 and p[4].strip():
                rec[k + "_ref"] = p[4].strip()  # F = índice fechado, P = projeção
    return rec if "ntnb" in rec else None


def fetch_ettj(d: dt.date) -> dict | None:
    data = {"Idioma": "PT", "Dt_Ref": d.strftime("%d/%m/%Y"), "saida": "csv"}
    r = requests.post(ETTJ_URL, data=data, headers=HEADERS, timeout=60)
    r.raise_for_status()
    return parse_ettj(r.content.decode("latin-1"), d)


def parse_ettj(txt: str, d: dt.date) -> dict | None:
    if not txt.strip():
        return None
    lines = [l.strip() for l in txt.splitlines()]
    rec = {"data": d.isoformat(), "params": {}, "vertices": []}
    keys = ["b1", "b2", "b3", "b4", "l1", "l2"]
    sec = None
    for line in lines:
        p = line.split(";")
        if p[0] in ("PREFIXADOS", "IPCA") and len(p) == 7 and sec is None:
            rec["params"]["pre" if p[0] == "PREFIXADOS" else "ipca"] = dict(
                zip(keys, (_num(x) for x in p[1:])))
            continue
        if line.startswith("Vertices;ETTJ IPCA"):
            sec = "vert"
            continue
        if sec == "vert":
            if not line or not p[0].replace(".", "").isdigit():
                sec = "fim"
                continue
            du = int(p[0].replace(".", ""))
            vals = [_num(x) if i < len(p) else None for i, x in enumerate(p[1:4], 1)]
            vals += [None] * (3 - len(vals))
            rec["vertices"].append([du] + vals)  # du, IPCA real, prefixado, inflação implícita
    if "pre" not in rec["params"] or "ipca" not in rec["params"]:
        return None
    return rec


def ultimos_dias_uteis(n: int, hoje: dt.date | None = None) -> list[dt.date]:
    hoje = hoje or (dt.datetime.now(dt.timezone.utc) - dt.timedelta(hours=3)).date()
    d = cal.to_day(hoje)
    while not cal.is_business_day(d):
        d -= 1
    out = [d]
    while len(out) < n:
        d -= 1
        if cal.is_business_day(d):
            out.append(d)
    return [cal.from_day(x) for x in sorted(out)]


def atualizar(dias: int = 5) -> int:
    ANBIMA_DIR.mkdir(parents=True, exist_ok=True)
    vna_path, ettj_path = ANBIMA_DIR / "vna.csv", ANBIMA_DIR / "ettj.json"
    vna = pd.read_csv(vna_path) if vna_path.exists() else pd.DataFrame(columns=["data"])
    ettj = json.loads(ettj_path.read_text(encoding="utf-8")) if ettj_path.exists() else []
    ja_vna, ja_ettj = set(vna["data"].astype(str)), {e["data"] for e in ettj}
    novos = 0
    for d in ultimos_dias_uteis(dias):
        iso = d.isoformat()
        if iso not in ja_vna:
            try:
                rec = fetch_vna(d)
                if rec:
                    vna = pd.concat([vna, pd.DataFrame([rec])], ignore_index=True)
                    novos += 1
                    print(f"VNA {iso}: {rec}")
            except requests.RequestException as exc:
                print(f"VNA {iso}: falhou ({exc})")
        if iso not in ja_ettj:
            try:
                rec = fetch_ettj(d)
                if rec:
                    ettj.append(rec)
                    novos += 1
                    print(f"ETTJ {iso}: {len(rec['vertices'])} vértices")
            except requests.RequestException as exc:
                print(f"ETTJ {iso}: falhou ({exc})")
    cols = ["data", "ntnb", "ntnb_ref", "ntnc", "ntnc_ref", "lft"]
    vna = vna.reindex(columns=cols).drop_duplicates("data").sort_values("data")
    vna.to_csv(vna_path, index=False)
    ettj = sorted({e["data"]: e for e in ettj}.values(), key=lambda e: e["data"])
    ettj_path.write_text(json.dumps(ettj, ensure_ascii=False, separators=(",", ":")),
                         encoding="utf-8")
    print(f"{novos} registros novos da ANBIMA")
    return novos


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--dias", type=int, default=5)
    args = ap.parse_args(argv)
    atualizar(args.dias)
    return 0


if __name__ == "__main__":
    sys.exit(main())
