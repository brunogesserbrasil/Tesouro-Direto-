# Tesouro Direto Analytics

Site estático para analisar títulos do Tesouro Direto. Você escolhe o **tipo de título**, o **vencimento** e a **data de compra**. O site calcula, dia a dia desde a liquidação:

- a **evolução do preço a mercado** (PU Base do Tesouro) frente ao **valor na curva** (o título precificado à taxa contratada);
- a **rentabilidade acumulada e anualizada** (a mercado e na curva), com cupons/parcelas, comparada à Selic e ao IPCA acumulados;
- a **duration de Macaulay**, a **duration modificada**, a **convexidade** e o **DV01** da posição;
- o **ágio/deságio** da marcação a mercado, a **volatilidade** e o **drawdown**;
- os **fluxos remanescentes** (decomposição da duration) e os **pagamentos recebidos**;
- a comparação com a **ETTJ da ANBIMA**: preço teórico pela curva zero, spread em bps e inflação implícita.

Também aceita uma **taxa contratada informada à mão** e um **valor investido**. O estado fica na URL, então cada análise pode ser compartilhada por link.

![Prévia do site](docs/preview.jpg)

## Como funciona

```
Tesouro Transparente (CSV diário) ──┐
                                    ├─► pipeline/ (Python) ─► site/data/*.json ─► site/ (HTML + JS) ─► GitHub Pages
ANBIMA: VNA e ETTJ (5 dias úteis) ──┘        ▲                                        │
                                             └── GitHub Actions, 2x por dia útil ─────┘
```

1. `pipeline/build_data.py` baixa o [CSV de preços e taxas do Tesouro Direto](https://www.tesourotransparente.gov.br/ckan/dataset/df56aa42-484a-4a59-8184-7676580c81e3/resource/796d2059-14e9-44e3-80c9-2d9e30b405c1/download/precotaxatesourodireto.csv). Ele infere o VNA (IPCA, IGP-M e Selic) implícito nos preços, valida o motor de precificação e grava um JSON por título.
2. `pipeline/anbima.py` coleta o [VNA](https://www.anbima.com.br/pt_br/informar/valor-nominal-atualizado.htm) e a [ETTJ](https://www.anbima.com.br/informacoes/est-termo/CZ.asp) da ANBIMA. Como a ANBIMA só mantém 5 dias úteis, o histórico é acumulado em `data/anbima/` e versionado no repositório.
3. O site (`site/`) é HTML + JavaScript puro, sem build. Todos os cálculos (curva, duration, retornos) rodam no navegador, então trocar um input recalcula na hora.
4. O workflow `.github/workflows/atualizar-e-publicar.yml` roda de segunda a sexta às 9h e às 20h30 (Brasília). Ele atualiza os dados, roda os testes e publica no GitHub Pages.

## O que a calibração com o histórico revelou

O motor foi calibrado contra as 179 mil linhas do CSV. Estas convenções não estão óbvias na documentação:

| Convenção | Evidência |
|---|---|
| **PU Compra** liquida em **D+1** à taxa de compra | ~99% das LTN reproduzidas com D+1 |
| **PU Base** é o valor em **D0** à taxa de venda (= PU Venda desde set/2021; antes o PU Venda era D+1) | 99,8% das LTN idênticas |
| O PU publicado é **truncado** em 2 casas, não arredondado | ~100% de acerto truncando × ~50% arredondando |
| O feriado de **20/11** só entrou na contagem de dias úteis em **26/12/2023** | antes disso a LTN 2029 tinha 4 dias úteis a mais |
| **Renda+**: 240 parcelas mensais de VNA/240; **Educa+**: 60 parcelas de VNA/60 | VNA implícito idêntico ao das NTN-B |
| **NTN-C 2031** paga cupom de **12% a.a.** (as demais NTN-C, 6% a.a.) | dispersão do VNA implícito cai a zero |
| **NTN-C 2006** tem data-base de VNA própria (fator 1,0491) | razão constante ao longo da vida do título |

O VNA implícito bate com o publicado pela ANBIMA: 4.779,4867 × 4.779,4901 (NTN-B) em 27/11/2026. A tabela completa de validação está na seção *Metodologia* do site.

## Rodando localmente

Requer Python 3.10+.

```powershell
pip install -r requirements.txt
python -m pipeline.anbima        # opcional: atualiza o histórico de VNA/ETTJ da ANBIMA
python -m pipeline.build_data    # baixa o CSV (~15 MB) e gera site/data
python -m http.server 8000 --directory site
```

Depois abra <http://localhost:8000>.

## Testes

```powershell
python -m pytest -q          # calendário, precificação, VNA implícito e parsers da ANBIMA
node --test tests/js/        # motor JS × Python (1.200 casos) e invariantes da análise
```

`build_data --fixtures tests/fixtures/casos.json` gera os casos usados para conferir o motor JavaScript contra o Python.

## Publicando no GitHub Pages

1. Envie o repositório para o GitHub (branch `main`).
2. Em **Settings → Pages → Build and deployment → Source**, escolha **GitHub Actions**.
3. Em **Actions → Atualizar dados e publicar site**, clique em **Run workflow**. Pushes futuros e o agendamento publicam sozinhos.

O site fica em `https://<seu-usuario>.github.io/<nome-do-repositorio>/`.

## Estrutura

```
pipeline/
  calendario.py     dias úteis ANBIMA com contagem "as-of" (regra do 20/11)
  titulos.py        fluxos de caixa e cotação de LTN, NTN-F, NTN-B, NTN-B Principal, NTN-C, LFT, Renda+, Educa+
  build_data.py     CSV do Tesouro -> VNA implícito, validação e JSON do site
  anbima.py         coleta diária de VNA e ETTJ (Svensson)
site/
  index.html        página única
  assets/js/        calendario.js, titulos.js (espelham o Python), analise.js, ettj.js, graficos.js, app.js
  data/             gerado pelo pipeline (não versionado)
data/anbima/        histórico acumulado de VNA e ETTJ da ANBIMA
tests/              pytest + node:test, com amostras do CSV e respostas da ANBIMA
```

## Metodologia (resumo)

- **Preço (ANBIMA)**: PU = VN ou VNA × Σ fluxoₖ / (1 + taxa)^(duₖ/252), com cupons semestrais de (1,10)^½ − 1 (NTN-F) e (1,06)^½ − 1 (NTN-B/NTN-C).
- **Curva**: Curva(t) = VNA(t) × Cotação(t; taxa contratada). **Mercado**: PU Base(t).
- **Rentabilidade**: [Valor(t) + Σ pagamentos] / PU de compra − 1. Anualizada por (1 + R)^(252/du) − 1. Bruta: sem IR, sem custódia B3 e sem reinvestir cupons.
- **Duration de Macaulay** = Σ tₖ·VPₖ/PU. **Modificada** = D/(1 + y). **Convexidade** = Σ tₖ(tₖ+1)·VPₖ/[PU·(1+y)²]. **DV01** = MD × PU × 0,0001.
- **Selic e IPCA acumulados** vêm do próprio VNA implícito (LFT e NTN-B), sem dependência externa.
- **ETTJ**: modelo de Svensson com os parâmetros da ANBIMA. O preço teórico desconta cada fluxo pela taxa zero do seu prazo.

## Limitações

- O histórico da ETTJ e do VNA oficial da ANBIMA começa em 23/11/2026, porque a ANBIMA só disponibiliza 5 dias úteis. Para datas anteriores, o site usa o VNA implícito nos preços do Tesouro.
- Os preços são os da manhã, como publicados. Alguns dias isolados do CSV têm inconsistências da fonte, por exemplo o último dia da NTN-C 2008.
- Ferramenta educacional, sem recomendação de investimento.

## Referências

- ASSAF NETO, A. *Mercado Financeiro*. 14. ed. São Paulo: Atlas, 2018. Cap. 9.15 (títulos públicos) e cap. 10 (duration, volatilidade, duration modificada e convexidade).
- ANBIMA. [Metodologia ANBIMA de Precificação de Títulos Públicos Federais](https://www.anbima.com.br/data/files/A0/02/CC/70/8FEFC8104606BDC8B82BA2A8/Metodologias%20ANBIMA%20de%20Precificacao%20Titulos%20Publicos.pdf), nov/2023.
- Tesouro Nacional. [Taxas dos títulos ofertados pelo Tesouro Direto](https://www.tesourotransparente.gov.br/ckan/dataset/taxas-dos-titulos-ofertados-pelo-tesouro-direto).
