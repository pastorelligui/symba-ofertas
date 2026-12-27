# Symba Ofertas — fase 1: coleta na nuvem
O fork preserva o Pega Oferta original e sua licença MIT. Este módulo independente não inicia WhatsApp, servidor Next ou SQLite. A coleta grava no Supabase e não publica em redes sociais.
 
1. Crie um projeto Supabase dedicado e execute `supabase/symba-init.sql` no SQL Editor.
2. No GitHub, Settings > Secrets and variables > Actions > New repository secret, adicione SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, SHOPEE_APP_ID, SHOPEE_APP_SECRET e opcionalmente ML_ACCESS_TOKEN (token OAuth de acesso, temporário). Nunca faça commit de credenciais. 
3. Actions > Symba - coletar ofertas (sem publicar) > Run workflow. Consulte symba_offers e symba_trends no Table Editor. Os campos da Shopee precisam ser validados contra a API habilitada em sua conta.
4. Quando a coleta estiver validada, crie a variável SYMBA_COLLECTION_ENABLED=true para executar a cada 30 minutos. O workflow não faz postagem. Não há garantia de horários exatos.
 
## Escopo e próximos passos
- Shopee: consulta Top Performance ordenado por vendas, sem nicho fixo, até 150 registros por execução. Compara vendas com a última observação; não equivale a viralização em redes sociais.
- Mercado Livre: coleta os termos de tendências semanais oficiais (não são produtos prontos para postar). Renovação OAuth e resolução para ofertas de afiliado serão implementadas após validação de acesso.
- Score e cobertura dos indicadores são separados. Não usar apenas a nota como prova de tendência.
- Pendentes: histórico durável de observações, seleção de ofertas de alta confiança, autenticação/admin web Netlify, vitrine, fila por canal, renovação OAuth, Buffer, controle de duplicidade de publicação e geração de artes. Nenhuma publicação é habilitada.
- O aplicativo original continua disponível para uso local; este módulo ainda não substitui seu banco SQLite nem suas telas.

## Mercado Livre OAuth
Execute supabase/symba-ml-oauth.sql. Cadastre um Redirect URI HTTPS no DevCenter que você controla, habilite PKCE, read e offline_access. Rode localmente `node cloud/ml-authorize.mjs` e informe credenciais apenas no terminal. O script verifica state e PKCE e grava tokens criptografados no Supabase. Não execute a autorização enquanto o coletor estiver rodando. O workflow renova ao expirar e grava imediatamente o novo refresh token. Se a renovação falhar ou o Client Secret mudar, autorize novamente. A consulta de tendências não gera links de afiliados nem publica produtos.

## Tio Symba — legendas criativas (opcional)

O Tio Symba gera apenas uma abertura curta, com humor de tiozão do pavê em português do Brasil. O texto padrão completo continua abaixo da abertura: produto, preço (inclusive "A partir de"), aviso de publicidade, identificação Mercado Livre e destino/link oficial permanecem exatamente como antes. Não muda a seleção, pontuação, reserva, cron, artes ou regras de publicação.

Canais desta fase: Instagram feed, Threads e X (Buffer, incluindo rascunhos). Stories, Facebook, Reels, TikTok e WhatsApp não mudam. A prévia usa os mesmos formatadores dos três canais, identifica "Tio Symba" ou "Legenda padrão" e permite comparar as duas versões.

### Configuração (somente após revisão; não é necessário alterar o Supabase)

Em Settings > Secrets and variables > Actions:

| Tipo | Nome | Valor |
| --- | --- | --- |
| Secret | `NVIDIA_API_KEY` | Chave NVIDIA NIM (nunca no código, logs ou chat) |
| Variable | `NVIDIA_MODEL` | Opcional; padrão `nvidia/nemotron-3.5-lightning-30b-a3b` |
| Variable | `SYMBA_CREATIVE_AI_ENABLED` | `false` ou ausente inicialmente; `true` apenas depois de aprovar as prévias |
| Variable | `SYMBA_CREATIVE_AI_TIMEOUT_MS` | Opcional, padrão 6000 ms por requisição, limitado a 1000–10000 ms |
| Variable | `SYMBA_CREATIVE_AI_MAX_CALLS` | Opcional, padrão 5 tentativas totais de API por execução (0–10), compartilhadas entre os provedores |

O endpoint fixo é https://integrate.api.nvidia.com/v1/chat/completions. O modelo padrão foi escolhido por ter modo sem raciocínio e endpoint hospedado disponível no catálogo da NVIDIA: https://build.nvidia.com/nvidia/nemotron-3.5-lightning-30b-a3b. Verifique disponibilidade, créditos e limites da sua conta antes de ativar; este código não garante gratuidade.

A API recebe apenas o título do produto (limpo e limitado), sem preços, links afiliados, imagens, tokens de redes ou dados de clientes. O prompt pede uma única frase de humor cotidiano (ideal de 40–60 caracteres, máximo de 82), com exemplos de trocadilhos e sem alegações comerciais. O validador aceita apenas a normalização de espaços externos, aspas pareadas e negrito que envolva a frase completa; não reescreve, corta ou remove conteúdo interno para forçar aceitação. Continua recusando números, preços, links, urgência, conteúdo fora de formato e outros termos proibidos. O filtro é heurístico: não garante ausência de toda alucinação ou piada inadequada. Faça revisão humana de uma amostra de prévias antes de ativar. Os logs identificam motivos fixos de rejeição (por exemplo, resposta truncada, frase longa, termo comercial, formato inválido, timeout ou status HTTP), sem registrar o texto rejeitado, título, chave, URL, detalhes da resposta ou erros brutos.

Sem o fallback Gemini habilitado, indisponibilidade, timeout (incluindo leitura da resposta), erro de autenticação ou quota, saída inválida/truncada, falta de chave ou excesso de comprimento mantêm a legenda padrão, sem cortar seus campos. Não há retries do mesmo provedor; erros HTTP, de transporte e de leitura JSON suspendem novas tentativas desse provedor no mesmo processo. A mesma oferta reutiliza uma frase no mesmo processo, com teto por execução (não um teto diário compartilhado entre workflows). Nenhuma nova tabela ou migração é necessária. Em caso de dúvida, a legenda padrão também é preservada na estimativa conservadora de comprimento do X.

### Testar sem publicar

- Local, sem chave, rede externa ou publicação: `node --test cloud/creative-caption.test.mjs`. Regressão: `node --test cloud/*.test.mjs` e `npm test`.
- Após cadastrar somente a chave e conferir os limites da NVIDIA, selecione Actions > **Symba - gerar previas (sem publicar)** > Run workflow, marque `creative` e selecione a branch de revisão. O workflow consulta ofertas existentes no Supabase somente para leitura e gera o artefato `symba-previas` com as legendas. O resumo no HTML e no log informa quantas legendas criativas foram efetivamente utilizadas em cada canal (por exemplo, instagram: 3/5); o check verde do workflow, sozinho, não significa que a NVIDIA gerou frases aprovadas. Pode consumir créditos NVIDIA; não chama APIs de publicação nem envia rascunhos. Por padrão, `creative` está desmarcado, independentemente da flag de produção.
- Não execute workflows de publicação para testar a criatividade. O workflow de publicação Instagram/Threads já restringe envio real a main; o Buffer X também passa a limitar rascunhos e envio real a main.
- Só após aprovar a prévia, fazer merge e decidir ativar, configure `SYMBA_CREATIVE_AI_ENABLED=true`. Para voltar imediatamente ao padrão, remova/desative a variável. Isso não altera as demais configurações de postagem.

### Tio Symba Multi-IA — fallback Gemini (opcional)

A prioridade continua sendo **NVIDIA Nemotron → Google Gemini 3.5 Flash-Lite → legenda padrão**. O Gemini é uma alternativa exclusivamente textual: ambos recebem o mesmo prompt e apenas o título de produto público, limpo e limitado, sem enviar campos de preço, links, IDs, imagens, conteúdo da outra IA, tokens de redes ou dados de clientes. As duas respostas passam pelo mesmo `inspectHook`; a frase válida é adicionada à legenda padrão inteira. A arte criativa (quando habilitada) reutiliza essa abertura sem nova chamada. Continua sendo um filtro heurístico; confira as piadas, não apenas o status do workflow.

| Tipo | Nome | Valor |
| --- | --- | --- |
| Secret | `GEMINI_API_KEY` | Chave de projeto dedicado do [Google AI Studio](https://aistudio.google.com/api-keys), no plano gratuito sem faturamento |
| Variable | `SYMBA_CREATIVE_GEMINI_ENABLED` | Ausente/`false` por padrão; `true` habilita a segunda tentativa, somente na main e quando a criatividade já está habilitada |

Utiliza o [modelo estável `gemini-3.5-flash-lite`](https://ai.google.dev/gemini-api/docs/models/gemini-3.5-flash-lite) com endpoint fixo `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent`, chave somente no cabeçalho `x-goog-api-key`, uma resposta de texto, até 192 tokens solicitados, raciocínio mínimo e sem ferramentas, buscas, imagens ou histórico de conversas entre chamadas. Conforme [preços da API Gemini](https://ai.google.dev/gemini-api/docs/pricing), a modalidade gratuita tem cotas variáveis e os dados fornecidos nessa modalidade podem ser usados para melhorar produtos Google; não envie informações privadas. Confira a modalidade e os [limites do seu projeto](https://aistudio.google.com/rate-limit) antes de ativar. Não adicione cartão ou habilite faturamento para este teste. Se uma chave pertencer a projeto pago, este código não consegue garantir custo zero.

Se a NVIDIA estiver ausente, com modelo inválido, falhar (incluindo 429, timeout e JSON inválido) ou retornar frase que falhe na validação, tenta Gemini quando habilitado, configurado, disponível e dentro do orçamento de chamadas. Cada provedor tem seu próprio bloqueio até o fim do processo em falhas HTTP/transporte/JSON. Resposta inválida não bloqueia novas ofertas pela mesma API; o fallback de uma oferta é reaproveitado entre canais, inclusive quando nenhum provedor gera abertura válida. Se Gemini também falhar ou estiver desabilitado/sem chave/fora de orçamento, mantém o padrão. Se uma frase válida não couber em determinado canal, usa o padrão nesse canal sem gastar uma nova chamada, para preservar a coerência e o limite. Não há fallback de modelo arbitrário, retentativas no mesmo provedor ou aumento do teto: são **5 tentativas somadas** por job por padrão (não 5 por API); com limite de 1, a primeira tentativa pode consumir todo o orçamento. O timeout de 6s é por tentativa, até 12s para uma oferta com duas chamadas; a configuração existente limita o total por job. Logs sanitizados distinguem `abertura aprovada (NVIDIA)`, `abertura aprovada (Gemini)` e `legenda padrão`; uma abertura aprovada ainda pode não caber em um canal, confira os totais de legendas/artes na prévia.

**Teste real sem publicar e sem ligar a produção:**

1. Crie a chave em projeto gratuito do AI Studio e cadastre somente `GEMINI_API_KEY` em GitHub → Settings → Secrets and variables → Actions → Secrets. Não compartilhe a chave no chat nem substitua `NVIDIA_API_KEY`.
2. Em **Actions → Symba - gerar previas (sem publicar) → Run workflow**, marque `creative` e escolha `provider: gemini`. Essa opção omite a credencial NVIDIA **somente para essa execução de prévia**, exercita o fallback e funciona mesmo com a flag de produção ausente/desligada. Os testes offline rodam antes da geração.
3. Confira nos logs `abertura aprovada (Gemini)` e abra o artifact `symba-previas`; compare as legendas/JPEGs criativos e padrão. Depois teste `provider: cascata`, que prefere NVIDIA e só chama Gemini em falha; `provider: nvidia` (padrão) mantém a prévia anterior. Sem `creative` marcado, nenhuma IA é chamada.
4. Depois de aprovar os resultados reais e do merge manual, crie `SYMBA_CREATIVE_GEMINI_ENABLED=true` em **Variables** para ativar apenas o fallback em Instagram feed, Threads e X. Mantenha `SYMBA_CREATIVE_AI_ENABLED` e `SYMBA_CREATIVE_ART_ENABLED` conforme o estado atual. Para voltar a NVIDIA + padrão, coloque a nova flag em `false`. Para desativar toda criatividade, use a flag criativa original.

Não altera ranking, preço, links, reserva, cron, Supabase, storage, outras redes ou autorização de publicação. O modo de preview nunca publica nem cria rascunhos. Teste offline: `node --test cloud/creative-caption.test.mjs`. O novo secret é lido apenas pelos três workflows já integrados ao Tio Symba, condicionado à ativação do fallback em produção; não existe credencial nova obrigatória. A disponibilidade e a qualidade real do modelo com o projeto do usuário ainda precisam ser verificadas nessa prévia manual.

### Tio Symba também na arte do feed (opcional)
A nova configuração `SYMBA_CREATIVE_ART_ENABLED=true` (variável de Actions, ausente/desligada por padrão) habilita a mesma abertura já aprovada na legenda como enunciado da imagem do Instagram feed e do Threads. A configuração depende de `SYMBA_CREATIVE_AI_ENABLED=true`; não realiza outra chamada a nenhum provedor de IA, não gera imagens com IA e não modifica a foto oficial. O renderizador local Pillow mantém as cores, marca, preço e aviso originais; reduz ligeiramente a área da foto para incluir a piada em destaque e o nome real do produto em tamanho menor. Assim como na arte anterior, títulos muito longos podem ser abreviados. Emojis e símbolos que não sejam suportados pelo tipo de letra são omitidos da arte (não da legenda); se o texto não couber, não for válido, ou a renderização criativa falhar, usa a arte padrão. Se a flag de arte estiver desligada, mantém o fluxo anterior, inclusive a sequência de criação da arte e da legenda.

A prévia manual com `creative` marcado agora usa o próprio renderizador de publicação para criar os JPEGs locais de Instagram/Threads, incluindo a comparação com a arte padrão e as contagens por canal. Para isso lê a foto de produto de domínio Shopee permitido, sem redirecionamentos, com tamanho e tempo limitados. Se uma imagem não puder ser renderizada, o HTML identifica a prévia que é apenas ilustrativa. Não chama APIs de publicação/storage nem cria rascunhos. Stories, Facebook, X (foto de produto no Buffer), Reels, TikTok e WhatsApp ficam inalterados. Nenhuma alteração de banco, cron ou nova chave é necessária.

Testes offline: `node --test cloud/offer-art.test.mjs` e `python -m unittest discover -s cloud -p 'test_publish_art.py'` (Pillow e fontes DejaVu instalados). Antes de ativar a flag de arte, confira os JPEGs no artefato `symba-previas` produzido na branch de revisão. Após merge e aprovação, ative a variável separada; para retornar ao visual anterior, coloque `SYMBA_CREATIVE_ART_ENABLED=false`. Isso não desliga as legendas criativas.

## Motor de Relevância Symba 2.0 — comparação em modo sombra (somente leitura)

A primeira etapa experimenta, em código próprio, a nota explicada por critérios do [Garimpo de Ofertas](https://github.com/thallisribeiro/garimpo-de-ofertas) e a separação entre candidatos, ranking e diversidade descrita em [X Algorithm](https://github.com/xai-org/x-algorithm). Reutiliza a classificação de nichos do próprio Pega Oferta presente em `src/lib/nichos.ts`. Não copia anúncios, não coleta a Biblioteca de Anúncios, não usa pesos/modelo do X e não simula métricas que não temos.

| Sinal já disponível | Peso máximo | Interpretação |
| --- | ---: | --- |
| Volume de vendas | 25 | Contador da loja, normalizado em escala logarítmica |
| Crescimento medido | 25 | Usa somente o sinal válido salvo pelo coletor em observações consecutivas |
| Desconto informado | 15 | Campo da API, não preço verificado na loja |
| Avaliação | 15 | Estrelas válidas acima de zero |
| Comissão informada | 5 | Taxa da API, não ganho garantido |
| Atualidade | 15 | Tempo desde a última observação em uma janela de 24h |

Os pesos são hipóteses iniciais, não estimativas treinadas; totalizam 100 pontos. Sinal sem dado válido contribui com zero pontos; não se reescala o que sobrou para aparentar nota completa. Cobertura dos dados mede o peso dos cinco sinais de produto efetivamente disponíveis (máximo de 85), separado da atualidade. Volume não prova crescimento; desconto informado não prova promoção real. As duas listas usam o mesmo universo atual Shopee, até mil ofertas recentes ordenadas como no publicador, os mesmos filtros de elegibilidade espelhados e os IDs já registrados em cada canal (qualquer status). O ranking atual usa score e vendas conforme seleção existente, com ID como desempate determinístico na simulação. A nota V2 é reordenada com pequenas reduções por repetição de grupo de nicho (5 por anterior, máximo 15), vendedor (4, máximo 12) e título igual normalizado (10, máximo 20). A classificação é heurística por título, usando os nichos existentes agrupados; múltiplas classificações são sinalizadas. Nicho ou vendedor desconhecido não gera falsa penalidade compartilhada. Diversidade se aplica à shortlist simulada, não ao histórico cronológico de publicação.

### Executar a comparação

Depois de integrar o workflow manual, acesse Actions > **Symba - ranking comparativo (sem publicar)**, selecione main e escolha 10, 20 ou 30 ofertas por lista. Ele usa somente GET no Supabase, com os secrets existentes; não faz chamadas à NVIDIA, não acessa sites/links de ofertas, não modifica o banco, não reserva postagem, não envia nada. O artefato `symba-ranking-comparativo` contém `index.html` e `ranking.json`, com os rankings lado a lado, notas, sinais, cobertura, penalidades e as quantidades de nichos, vendedores e títulos distintos. Os links afiliados e URLs de imagens não são incluídos. A execução continua válida quando não há ofertas novas e não equivale a um resultado de engajamento.

Escopo desta rodada: somente os candidatos Shopee de Instagram feed e Threads, excluindo os IDs previamente registrados. Não considera a preferência/fila do Mercado Livre no Threads, as reservas de horário, stories, X, WhatsApp ou outras redes. Não há previsão de cliques, vendas ou viralização; essas métricas reais e a verificação de preço/estoque serão etapas separadas. A coleta, o score atual e todas as automações permanecem inalterados. Não é preciso ativar nenhuma variável ou alterar o Supabase.

Teste local exclusivamente com dados simulados: `node --experimental-strip-types --test cloud/ranking-v2.test.mjs` (Node 22+ com suporte a strip types). Regressão: `node --experimental-strip-types --test cloud/*.test.mjs`. A execução manual no GitHub lê dados reais e não consome IA.

### Sala de Quebra 2.0 — auditoria de preços (Shopee)

Execute manualmente **Actions → Symba - sala de quebra (auditoria) → Run workflow**, escolhendo 10, 20 ou 30 ofertas por ranking e canal (Instagram e Threads, atual e V2). A auditoria une os candidatos por `shopId:itemId` e não consulta a fila do Mercado Livre ou da Awin. Reutiliza as quatro credenciais existentes: `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `SHOPEE_APP_ID`, `SHOPEE_APP_SECRET`. Nenhuma variável adicional é necessária.

A consulta é somente leitura, em duas etapas:

1. **Amostra:** GETs das ofertas/histórico e até três páginas de 50 registros da mesma consulta oficial `productOfferV2` usada pela coleta. Caso ocorra erro HTTP, GraphQL, timeout ou resposta incompleta nessa etapa, a auditoria falha sem apresentar a amostra parcial como válida.
2. **Individual (experimental):** somente para candidatos ausentes da amostra, consulta `productOfferV2(itemId:…, page:1, limit:10)` na mesma API de afiliados. O parâmetro `itemId` é tratado como inteiro positivo de 64 bits, sem convertê-lo em número JS; a resposta precisa conter a dupla exata de IDs da loja e do produto. Uma resposta paginada não permite concluir o resultado. Há no máximo 10 requisições individuais por execução, em série, com pausa de 500 ms e timeout de 8 segundos por chamada. Se houver erro (incluindo HTTP 429, rejeição do filtro, timeout ou schema inesperado), a etapa individual para sem retentativas, preserva os resultados da amostra e indica explicitamente a falha e os itens não consultados. O filtro individual aparece em [documentação de integração externa](https://www.affiliateshopee.com.br/documentacao) e sua compatibilidade com as credenciais da Symba precisa ser confirmada no Actions; não depende desse site nem envia dados para ele.

Não há scraping, alterações no Supabase, publicação, agendamento ou integração ao publicador. A API não é consultada se não houver candidatos; se todos foram encontrados na amostra, não há chamadas individuais.

Baixe o artifact **symba-sala-de-quebra** (retenção de 5 dias) e abra `index.html` ou `validation.json`. O relatório compara preços mínimo e máximo em centavos, informa as origens do candidato nos rankings, observações, diferenças e contagens:

- **Preço confere no catálogo:** ambos os limites da faixa coincidem.
- **Preço ou faixa alterados:** ao menos um limite mudou; mostra as diferenças e, no JSON, a direção.
- **Dados inválidos:** ID ou faixa armazenada/atual ausentes, inválidos ou inconsistentes.
- **Preços conflitantes retornados:** o mesmo ID retornou faixas divergentes.
- **Não confirmado no catálogo (inconclusivo):** ausente na amostra, sem ID exato na busca individual, resposta paginada ou não consultado devido a limite/falha; não indica falta de estoque.

O resumo mostra quantos candidatos tinham preços comparáveis (iguais **ou alterados**) antes e depois da consulta individual, as contagens de falhas e itens não consultados. No JSON, `initial_counts` registra a amostra original, `counts` o resultado final, `individual` a cobertura e o motivo de eventual interrupção; cada oferta registra `initial_status`, `checked_via` e `individual_check`. A consulta individual pode retornar um ID exato com faixa inválida/conflitante: ele entra em IDs encontrados, mas não em faixas verificadas.

A auditoria não valida preço final de checkout, disponibilidade, variante, cupom, frete ou atribuição de afiliado. Não corrige, apaga, bloqueia ou altera o ranking de nenhuma oferta. Avalie a cobertura antes de propor qualquer regra de produção.

Testes offline: `node --experimental-strip-types --test cloud/offer-validation-preview.test.mjs`.

### Seleção V2 e validação de preço no publicador — ativação controlada

O código do publicador mantém o comportamento anterior com as duas novas **Repository Variables** ausentes ou diferentes de `true`. Elas são independentes e só são habilitadas no workflow na branch `main`:

| Variable | Ausente / `false` | `true` |
| --- | --- | --- |
| `SYMBA_RANKING_V2_ENABLED` | Ordem atual da coleta | Shortlist V2 auditada (até 30 candidatos), mesma exclusão por histórico |
| `SYMBA_PRICE_VALIDATION_ENABLED` | Não consulta preço antes da reserva | Exige correspondência exata de preço mínimo e máximo na API Shopee |

**Escopo:** somente seleção Shopee para os feeds Instagram e Threads no `cloud/publish.mjs`. A preferência/fila Mercado Livre no Threads continua intacta e não usa o validador Shopee. Stories (inclusive modo STORY), Facebook (pausa atual preservada), WhatsApp, X, TikTok, Reels, coleta e demais workflows não são alterados. Os pesos e a diversidade da shortlist são os mesmos aprovados na prévia V2: a diversidade influencia a ordem das alternativas dentro da shortlist, não é uma penalidade persistida entre posts ao longo dos dias.

Com a validação ligada, o publicador faz a consulta individual `productOfferV2(itemId:…)` já comprovada na auditoria, conferindo os IDs da loja e do produto e os limites da faixa armazenada em centavos. Faz até 3 tentativas de candidatos por feed e até 6 consultas por execução, com 500 ms entre requisições e timeout de 8 segundos por consulta. **Antes de reservar**, pula candidatos com diferença de preço (para cima ou para baixo), faixa/ID inválidos, respostas conflitantes, paginadas ou sem ID exato. Não altera preço, título, link, imagem, histórico nem score para corrigir candidatos. Se nenhum candidato conferir, não reserva nem publica uma oferta Shopee naquele feed nessa rodada. Se a API falhar (incluindo HTTP 429, timeout ou credenciais), interrompe as consultas individuais de ambos os feeds naquela execução, sem retentativas nem fallback para oferta não verificada; o job real sinaliza falha. Outros fluxos mantêm o comportamento anterior. A conferência é do catálogo no momento da seleção, não garante preço de checkout, estoque, frete, cupom ou que o preço não mude enquanto a arte é preparada.

#### Teste e ativação recomendados

1. Após merge manual, deixe as duas variáveis ausentes ou com valor `false`.
2. Em **Actions → Symba - publicar ofertas → Run workflow**, escolha **`SIMULAR_SELECAO`**. Esse modo compara o ranking atual, V2 e V2 com a validação em ambos os feeds Shopee, independentemente das duas variáveis. Lê ofertas e histórico (GETs), consulta o catálogo Shopee e mostra IDs e motivos no resumo do Actions. Não simula prioridade da fila ML; não reserva, não modifica o banco, não gera arte, não chama a IA e não publica, mesmo se a flag de publicação real for ligada por engano. O modo `SIMULAR` anterior permanece sem a nova consulta.
3. Revise o resumo. Quando desejar ativar somente o ranking, crie `SYMBA_RANKING_V2_ENABLED=true` em Settings → Secrets and variables → Actions → Variables. Observe a operação antes da próxima ativação.
4. Quando desejar exigir confirmação de preços, crie `SYMBA_PRICE_VALIDATION_ENABLED=true` no mesmo local. A partir das próximas execuções reais do publicador, produtos sem confirmação serão pulados nos dois feeds Shopee. Para desativar cada recurso independentemente, volte a variável correspondente para `false`.

O workflow reutiliza os secrets `SHOPEE_APP_ID` e `SHOPEE_APP_SECRET` já cadastrados, sem novos secrets, cron, permissões ou mudanças no Supabase. Não use `PUBLICAR` para testar a seleção; esse modo continua publicando de verdade quando autorizado.

Testes exclusivamente offline: `node --experimental-strip-types --test cloud/publish-selection.test.mjs`. Incluem o entrypoint do publicador com fetch sintético que nunca acessa a rede e uma reserva simulada que sempre retorna false.

### Symba Intelligence — diagnóstico do Motor de Aprendizado (V1)

Abra manualmente **Actions → Symba - motor de aprendizado (diagnostico) → Run workflow**, escolha 7, 30 ou 90 dias. O recorte usa dias completos em America/Sao_Paulo, excluindo hoje. Reutiliza `SUPABASE_URL` e `SUPABASE_SERVICE_ROLE_KEY` já cadastrados e **apenas GETs** nas tabelas existentes. Não altera banco, cron, links, publicador, ranking ou flags e não chama Shopee, Meta ou NVIDIA. Não exige SQL novo, novos secrets ou variáveis.

O artifact `symba-motor-de-aprendizado` (retenção de 5 dias) contém `index.html` e `learning.json`:
- **Publicações:** registros por canal, fonte e status (todos os canais/fonte existentes na tabela); somente `published` conta como entrega. Classificação por nicho apenas para Shopee via título do catálogo atual.
- **Cliques Shopee na vitrine:** eventos agregados por dia, UTM/referrer informado, produto e nicho. Não são usuários únicos, alcance, nem todos os cliques nos links das redes. A contagem existente é aproximada e pode sofrer manipulação; não é atribuição de vendas.
- **Vendas Shopee:** consulta o último registro de sincronização da estrutura existente e lê somente pedidos na interseção da janela com o último intervalo sincronizado. Distingue ausência de sync, sem cobertura, cobertura parcial e janela coberta pelo intervalo registrado. Sinaliza sync com mais de 48h como atrasado (alerta diagnóstico, não bloqueio). A janela registrada não garante que todos os pedidos já apareceram na API. Separa UNPAID, PENDING, COMPLETED e CANCELLED; comissões em centavos são valores reportados de pedidos, não pagamentos confirmados.
- **Produtos e nichos:** compara agregados lado a lado, sem construir um funil. Nichos usam a classificação existente, com ambiguidade e títulos ausentes sinalizados. Vendas vêm com `item_id` sem `shopId` ou canal; a correspondência por item no catálogo é somente indicativa (única, múltipla, ausente ou catálogo indisponível), não atribuição. Não une vendas a um post.
- **Qualidade dos sinais:** distingue dados indisponíveis de zero registros e indica lacunas e próximos pontos de validação. Não calcula CTR, taxa de conversão, comissão/clique, impacto de posts, pesos, previsão ou aprendizado automático porque os denominadores e a atribuição necessários ainda não foram medidos.

Leitura paginada com ordenação pelas chaves, até 20.000 registros e 45 páginas por tabela; não usa totais parciais se uma página falhar, exceder limites ou tiver chaves repetidas. As tabelas são lidas separadamente, não em uma transação única. Cada fonte tem estado explícito de leitura; uma tabela não implantada ou negada não impede as outras de serem analisadas. O relatório agrega os pedidos e omite chaves de pedido, IDs remotos das redes, credenciais e URLs de afiliados/imagens. Top 20 produtos são apenas uma visão de relatório; os totais incluem todos os registros aceitos do recorte.

Teste offline: `node --experimental-strip-types --test cloud/learning-preview.test.mjs`. Depois da primeira execução real, revise a disponibilidade, o recorte e o volume de sinais antes de propor heurísticas V3. Se faltarem dados de vendas, o workflow existente **Symba - vendas Shopee** no modo CHECK permite testar a consulta sem gravar; não execute SYNC automaticamente como parte deste diagnóstico.

### Symba Tracking — diagnóstico de cliques e insights

Em **Actions → Symba - tracking (diagnostico) → Run workflow**, escolha **7 ou 30 dias completos** (fuso America/Sao_Paulo, exclui hoje) e uma **amostra de 5 ou 10 posts por feed**, dos registros publicados mais recentes com pelo menos 48h desde a reserva. Apenas execução manual; nenhum cron ou integração ao publicador. Baixe o artifact `symba-tracking` (retenção de 5 dias), abra `index.html` ou consulte `tracking.json`.

- **Threads:** [insights oficiais da conta](https://developers.facebook.com/documentation/threads/insights), métrica `clicks` com `since` e `until`, agregada por URL compartilhada no intervalo solicitado. Classifica destinos pelo domínio; para links Shopee, associa contagens a produtos somente se a URL original for idêntica à de um único registro do catálogo atual. Diferencia links sem correspondência, ambíguos e catálogo indisponível. As contagens são da conta, não de cada post da amostra. Não segue, encurta, altera nem testa URLs de afiliados.
- **Instagram:** [insights oficiais de mídia](https://developers.facebook.com/documentation/instagram-platform/reference/instagram-media/insights), métricas acumuladas de visualizações, alcance, curtidas, comentários, salvamentos, compartilhamentos e visitas ao perfil, quando disponibilizadas. Consulta separada de `profile_activity` com `breakdown=action_type` para toques `BIO_LINK_CLICKED` associados ao post, somente se retornados explicitamente. Não identifica URL de destino ou clique em afiliado; visitas ao perfil não equivalem a cliques.
- **Threads por post:** amostra de visualizações, curtidas, respostas, republicações, citações e compartilhamentos acumulados. Insights de posts não descrevem os totais de eventos no intervalo, e soma de alcance não é alcance único da conta. O registro local de reserva é apenas aproximação da data de publicação; exclui IDs remotos inválidos ou duplicados no canal.
- **Vitrine:** lê a contagem existente de eventos Shopee por UTM/referrer. Mostra sugestões de URLs **da própria vitrine** (`https://symbaofertas.netlify.app/?utm_source=instagram`, e equivalentes para threads, facebook e whatsapp). Não altera bios, grupos, código da vitrine ou URLs de afiliado. Cliques da vitrine, cliques Threads e toques na bio são sinais distintos e podem se sobrepor; não some os números como conversões.

Reutiliza `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `INSTAGRAM_ACCESS_TOKEN`, `INSTAGRAM_USER_ID` (mesma configuração do publicador) e `THREADS_ACCESS_TOKEN`. **Nenhuma nova variável obrigatória.** Verifica a conta @symbagifts antes de consultar insights; tokens Threads precisam de `threads_basic` e `threads_manage_insights`.

#### Instagram: credencial de insights separada (opcional)

A primeira execução real (27/12/2026) verificou a conta, mas o endpoint de mídia devolveu `graph_10`: acesso ao recurso recusado; o código sozinho não prova qual permissão ou restrição está faltando. A capacidade de publicar não comprova acesso a insights. Para testar sem substituir o token de publicação:

1. Acesse o [Graph API Explorer](https://developers.facebook.com/tools/explorer/), selecione o app Meta correspondente à conta profissional @symbagifts e gere um **Facebook User Access Token** pelo Facebook Login com `instagram_basic`, `instagram_manage_insights` e `pages_read_engagement`, conforme os acessos da conta. Em configurações empresariais específicas a [documentação de insights](https://developers.facebook.com/documentation/instagram-platform/reference/instagram-media/insights) também indica `ads_management` e `ads_read`; não solicite permissões extras indiscriminadamente. Se a permissão não estiver disponível, confira configuração, papéis e nível de acesso do app. Não use token do Instagram Login (host diferente).
2. Em GitHub → Settings → Secrets and variables → Actions → New repository secret, crie `INSTAGRAM_INSIGHTS_ACCESS_TOKEN`. Cole o token somente no secret, nunca em logs, arquivos ou mensagens. **Não edite `INSTAGRAM_ACCESS_TOKEN` e não revogue a credencial atual.**
3. Execute somente **Symba - tracking (diagnostico)** (7 dias, 5 posts). O resumo deve indicar `Credencial para insights: dedicado` e mostrar as métricas realmente retornadas ou o código sanitizado de erro. Não se trata de teste de publicação.

Se o secret estiver ausente/vazio, o diagnóstico continua usando o token existente (fonte `publicador`). Se o token dedicado estiver cadastrado mas for inválido, expirado ou rejeitado, o diagnóstico **não** troca silenciosamente para o token de produção. Os workflows de publicação nunca leem o novo secret. Não regenera/renova tokens, não altera configuração de acesso e não garante que o app já tenha as permissões; revise a cobertura real no Actions. A duração do token depende do tipo e configuração fornecidos pela Meta.

Somente GETs na API oficial e em três tabelas existentes do Supabase. Reaproveita o leitor paginado do diagnóstico de aprendizado (máximo 20.000 linhas/45 páginas por tabela, falha da fonte se leitura incompleta). Sem depender de novas tabelas, SQL ou alterações de RLS. Até 38 consultas Meta por execução (2 verificações de conta + até 6 páginas de cliques Threads + 10 posts Threads + até 20 consultas Instagram); 300 ms entre chamadas, timeout de 10 segundos, sem retentativas ou redirecionamentos. Interrompe a leitura do canal em caso de erro de autenticação, limite HTTP ou falha de transporte/servidor; outras falhas paralisam a consulta afetada. Não interpreta falha, ausência de métrica, resposta incompleta ou ausência de links reportados pela Meta como zero; contabiliza zeros somente se efetivamente retornados, ou uma tabela existente de eventos lida completamente sem registros no recorte. O relatório omite IDs remotos das redes, URLs reportadas pela Meta, URLs de paginação, cursores, credenciais e mensagens brutas de erro.

#### Threads: paginação segura de cliques (V2)

A primeira execução de tracking recebeu `paging.next` na consulta de cliques. A [documentação de paginação da Graph API](https://developers.facebook.com/docs/graph-api/results/) distingue continuação por cursor e navegação temporal. V2 aceita até 6 páginas e 5.000 URLs distintas por consulta de cliques da conta:

- Continuação por `after`: valida host HTTPS oficial Threads e caminho da mesma conta/endpoint, confere métrica e janela, extrai somente o cursor opaco. Reconstrói o GET no host fixo existente (`graph.threads.net`), mantendo `metric=clicks`, `since` e `until`, sem copiar tokens, URLs ou outros parâmetros da resposta. A credencial segue apenas no cabeçalho para a API.
- Navegação temporal: quando `next` especifica explicitamente ambos os limites Unix de uma janela disjunta da solicitada, não consulta esse outro período; totaliza apenas a resposta do recorte solicitado. Não combina janelas sobrepostas/incertas nem aceita offset. Outros formatos de paginação não comprovados ficam indisponíveis, não inferidos.
- Se houver cursor/URL duplicado, página malformada, falha, limite atingido antes da última página ou janela inconclusiva, descarta todos os totais daquela consulta. As métricas independentes dos posts continuam quando não houve erro sistêmico. Métricas por post ainda não totalizam respostas paginadas.

O JSON inclui `account_clicks.pagination` (páginas lidas, páginas solicitadas por cursor, término `complete`, `adjacent_window` ou `incomplete`) e o resumo mostra a cobertura. Se o formato real não se enquadrar nas regras acima, o diagnóstico continua sinalizando indisponibilidade com motivo sanitizado. A compatibilidade de paginação precisa ser confirmada em nova execução manual. 

Não há atribuição a pedidos/comissão, cálculo de CTR/conversão, mudança no ranking, aprendizado, coleta ou publicação. Primeiro valide a cobertura dos sinais antes de usar esses dados para qualquer tomada de decisão. Teste offline: `node --experimental-strip-types --test cloud/tracking-preview.test.mjs` (fetch sintético, sem chamadas externas).
