# Concatenador de Planilhas — engine

Emenda N planilhas de **mesmo layout** numa só (relatórios da SEFAZ de NF-e e de CT-e, ou planilhas genéricas). O primeiro bloco entra inteiro
(linha de título + cabeçalho + dados); dos seguintes entram apenas as linhas de
dados, sem linha em branco entre os blocos.

Engine standalone em Node.js (`xlsx` para ler `.xls`/`.xlsx`/`.csv`, `exceljs`
para escrever). Consumida pelo `apps/worker-concatenador-planilhas`.

## Uso

```bash
node cli.mjs --input "parte 2.xlsx" "parte 1.xlsx" --output "Planilha Unificada.xlsx"
npm run smoke   # roda com os arquivos de exemplo/01
npm test        # node --test (fixtures sintéticas geradas no diretório temporário)
```

## Tipo do documento

Cada arquivo é classificado **antes** do alinhamento de colunas:

| Sinal | Regra |
|-------|-------|
| Chave de acesso (forte) | coluna `Chave Acesso`/`Chave de Acesso`/`Chave` (ou a coluna com >90% de células de 44 dígitos). Só conta **texto** com exatamente 44 dígitos; modelo = posições 21-22: `55`/`65` → NF-e, `57`/`67` → CT-e. NF-e e CT-e no mesmo arquivo é **erro** |
| Cabeçalho (fraco) | só sem chave utilizável: `UF Emitente` sem `Valor Total` → CT-e; `Valor Total` + `Base Calculo Icms` → NF-e |
| Nome (fraco) | depois do cabeçalho: `_CTEs_` / `_NFEs_`. Se o nome contradiz a chave, vale a chave e sai aviso |
| Nenhum | genérico |

Regra do lote: só NF-e/genérico → caminho de **Notas** (o de sempre); só CT-e →
caminho **CT-e**; CT-e com qualquer outro tipo → **erro** (mensagem resumida com
a contagem por tipo).

## Regras — Notas (NF-e) e genérico

| Etapa | Comportamento |
|-------|---------------|
| Aba lida | apenas a **primeira** de cada arquivo |
| Cabeçalho | primeira linha com 2+ células preenchidas (pula títulos isolados como `NFEs Emitidas` em A1) |
| Ordem dos blocos | menor valor da coluna `#` de cada arquivo; se algum arquivo não tiver `#` numérico, todos caem para ordem natural do nome |
| Coluna `#` | **preservada** como veio — furos e repetições viram aviso, nunca reescrita |
| Colunas | alinhadas por nome (ordem diferente é remapeada); cabeçalho divergente é **erro**, não aviso |
| Linhas em branco | descartadas, dentro e entre blocos |
| Texto | colunas majoritariamente textuais (chave de acesso, CNPJ com zero à esquerda) recebem formato `@` |

A coluna de sequência é detectada por nome: `#`, `nº`, `num`, `numero`, `seq`,
`sequencia`, `item` ou `linha` (sem acento, minúsculas).

A regra "`#` preservada" vale **só para Notas**: lá a `#` é contínua entre as
partes do relatório (1..2000, 2001..).

## Regras — CT-e

No relatório de CT-e da SEFAZ cada página **recomeça a `#` em 1**, então ela não
serve para ordenar.

| Etapa | Comportamento |
|-------|---------------|
| Ordem dos blocos | maior data de emissão do bloco, da mais recente para a mais antiga; empate → menor data; depois o sufixo do download (`x.xlsx` = 0, `x (1).xlsx` = 1…) e o nome. Lotes com dois períodos (01-15 e 16-30, cada um com seu `(n)`) saem certos |
| Data | texto `dd/mm/aaaa` (com ou sem hora) ou célula de data do Excel |
| Conferência das datas | entre blocos vizinhos, maior data do seguinte ≤ menor data do anterior (a mesma data pode fechar uma página e abrir a outra). Cruzamento → aviso. Sufixo discordando das datas (dentro do mesmo download) → vale a data, com aviso. Páginas inteiras com o mesmo dia → desempate pelo sufixo, com aviso |
| Auditoria por arquivo | `#` original tem de ser 1..n em cada página; todas as páginas de um download menos a última com 2000 linhas; última com 2000 → aviso de possível página faltando |
| Chaves repetidas | **nada é removido**; aviso com a contagem e até 3 exemplos. Arquivo cujas chaves já estão todas em outro → aviso forte de download em dobro |
| Coluna `#` | **renumerada** 1..N na saída |
| Colunas novas | `Arquivo de origem` e `# original` no fim |
| Planilha já juntada | entrada que já tem `Arquivo de origem` e `# original` é reconhecida: os valores antigos são preservados, as colunas não duplicam e ela pode ser juntada com uma página nova de 7 colunas |

Nos dois caminhos: soma das linhas de entrada (sem as em branco) = linhas de
saída, senão é erro. O título em A1 sai como veio (o Comparador depende de
exatamente uma linha antes do cabeçalho). `.csv` é lido cru (tudo texto), para a
chave não virar notação científica nem `05/11` virar `11/05`.

## Protocolo stdout

Uma linha = um evento JSON.

```json
{"kind":"progress","value":42}
{"kind":"done","output":"...","arquivos":2,"linhas":3683,"ordem":["parte 1.xlsx","parte 2.xlsx"],"criterio":"coluna #","avisos":[],"tipo":"nfe","porArquivo":[{"nome":"parte 1.xlsx","linhas":2000,"tipo":"nfe"},{"nome":"parte 2.xlsx","linhas":1683,"tipo":"nfe"}]}
{"kind":"error","message":"Cabeçalho de \"x.xlsx\" não bate com o de \"y.xlsx\" (...)"}
```

`avisos` é informativo (o worker registra em log); só `error` derruba o job.
`tipo` é o do lote (`nfe` | `cte` | `generico`); `porArquivo` segue a ordem final.
No CT-e, `criterio` é `"datas de emissão (CT-e)"`.

## Exemplo

`exemplo/01` traz duas exportações reais da SEFAZ do mesmo período — a parte 1
cobre `#1..2000` e a parte 2 cobre `#2001..3683`. O `smoke` passa a parte 2
primeiro de propósito: a saída correta tem 3683 linhas em sequência contínua.

## Testes

`test/*.test.mjs` gera as fixtures em tempo de teste (chaves sintéticas com DV
módulo 11, CNPJ fictício). `test/referencia-regressao.json` guarda a saída do
caminho de Notas gravada com a versão anterior ao caminho CT-e (`done` + hash
das células): a regressão exige saída idêntica.
