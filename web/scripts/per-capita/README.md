# Gasto por morador
- Ano fechado de 2025: RREO Anexo 02 (6º bimestre), despesas liquidadas sem intraorçamentárias / população estimada IBGE de 01/07/2025.
- Para municípios sem o RREO padrão, o coletor consulta o RREO Simplificado, mantendo Anexo 02, 6º bimestre, entidade, período e coluna idênticos.
- As funções e todos os totais são independentes de SIOPE, com diferenças preservadas. Casos sem valor confiável ficam fora do ranking.
- A parcela estadual de uma cidade é um rateio, não execução localizada. A composição municipal de idades de 2022 é ajustada à estimativa de 2025 sem mudar o total.
- A simulação particular só calcula uma diferença líquida com despesa anual evitável, custos adicionais, alunos da mesma etapa e preço por aluno informados.

## Coleta e reprodução
Use Python 3 no Linux. Os dois arquivos gzip de produção são instantâneos em `data/per-capita`.
`python scripts/per-capita/national.py POP2025_20260828.ods /tmp/cache-2025 --output /tmp/national-2025.json` valida e guarda cada resposta. Para apenas recombinar o cache, acrescente `--export-only`.
`python scripts/per-capita/ages.py /tmp/sidra-9514.json /tmp/age-2022.json` valida as 7 categorias do IBGE por município. A URL está em `ages.py`.
Use `gzip -n -9 -c` para empacotar cada JSON.

Em produção, uma tarefa limitada usa o mesmo volume das contas municipais, mas escreve em um subdiretório separado e só troca o resultado após fechar um lote:
```sh
D="${MUNICIPAL_REFRESH_DIR:-/data/municipal-accounts-refresh}"
python3 scripts/per-capita/national.py /dev/null "$D/per-capita-cache" --live --limit 240 --output "$D/per-capita-2025-extra.json"
```
A tarefa usa um bloqueio exclusivo, limita o tráfego da API e retenta falhas depois de 24 horas. O site mantém a última coleta íntegra e também aproveita os demonstrativos de 2025 já validados pelo coletor municipal existente.

## Radar de divergências (Notícias)
O supervisor confere até oito municípios a cada 30 minutos, começando pelos dois casos já conferidos no exercício de 2025 e seguindo com prioridade de ranking e rodízio. A rotina compara o acumulado liquidado de Saúde e Educação do RREO (6º bimestre) com a DCA (I-E), sem intraorçamentárias. Só publica com duas linhas inequívocas e comparáveis quando a diferença for de pelo menos R$ 1 milhão e 20% do maior valor. Isso é um critério editorial, não uma classificação do Tesouro. Não altera o ranking. O mesmo município/exercício conserva a URL e não gera segunda notícia; uma correção da fonte atualiza a matéria. Ausências e erros não viram notícias.

O feed JSON é `/api/news-feed?category=fiscal&limit=20`; para uma automação que aceita RSS use `/api/news-feed?category=fiscal&limit=20&format=rss`. O publicador externo deve deduplicar pelo ID/GUID persistente e restringir a entrega às contas do Politica007. O feed não envia mensagens por si só. Para desligar apenas o coletor, use `FISCAL_NEWS_DISABLED=1`. A opção `FISCAL_NEWS_YEAR` troca o exercício encerrado; o padrão inicial é 2025.

### Distribuição direta via Yoapy, sem navegador
Use uma credencial Yoapy dedicada, cujas conexões retornadas em `GET /connections` sejam exclusivamente a página Facebook Política 007 e o Instagram `politica007combr`. No serviço de produção, configure `FISCAL_SOCIAL_YOAPY_KEY_ID`, `FISCAL_SOCIAL_YOAPY_SECRET_HEX`, `FISCAL_SOCIAL_FACEBOOK_ID` e `FISCAL_SOCIAL_INSTAGRAM_ID` como variáveis privadas de runtime. Valide primeiro com `node scripts/fiscal-social.mjs --check`, que não cria posts. Só depois habilite `FISCAL_SOCIAL_ENABLED=1`. Não transfira a chave compartilhada da Webav, nem envie segredos por chat ou Git. Cada notícia tem um recibo por rede no SQLite persistente. Um envio de resultado incerto jamais é repetido até conciliar; o worker consulta o histórico, não presume que uma resposta HTTP 200 represente postagem ao vivo. Publicação orgânica no feed usa só a arte pública do artigo e nunca troca perfis, publica Story ou gera anúncio. Desative o repetidor por navegador e não configure simultaneamente outro disparo do feed.
