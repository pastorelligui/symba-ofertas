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
| Variable | `SYMBA_CREATIVE_AI_TIMEOUT_MS` | Opcional, padrão 6000 ms, limitado a 1000–10000 ms |
| Variable | `SYMBA_CREATIVE_AI_MAX_CALLS` | Opcional, padrão 5 tentativas por execução (0–10) |

O endpoint fixo é https://integrate.api.nvidia.com/v1/chat/completions. O modelo padrão foi escolhido por ter modo sem raciocínio e endpoint hospedado disponível no catálogo da NVIDIA: https://build.nvidia.com/nvidia/nemotron-3.5-lightning-30b-a3b. Verifique disponibilidade, créditos e limites da sua conta antes de ativar; este código não garante gratuidade.

A API recebe apenas o título do produto (limpo e limitado), sem preços, links afiliados, imagens, tokens de redes ou dados de clientes. O prompt pede uma única frase de humor cotidiano (ideal de 40–60 caracteres, máximo de 82), com exemplos de trocadilhos e sem alegações comerciais. O validador aceita apenas a normalização de espaços externos, aspas pareadas e negrito que envolva a frase completa; não reescreve, corta ou remove conteúdo interno para forçar aceitação. Continua recusando números, preços, links, urgência, conteúdo fora de formato e outros termos proibidos. O filtro é heurístico: não garante ausência de toda alucinação ou piada inadequada. Faça revisão humana de uma amostra de prévias antes de ativar. Os logs identificam motivos fixos de rejeição (por exemplo, resposta truncada, frase longa, termo comercial, formato inválido, timeout ou status HTTP), sem registrar o texto rejeitado, título, chave, URL, detalhes da resposta ou erros brutos.

Qualquer indisponibilidade, timeout (incluindo leitura da resposta), erro de autenticação ou quota, saída inválida/truncada, falta de chave ou excesso de comprimento faz o fluxo usar a legenda padrão, sem cortar seus campos. Não há retries; erros de transporte/serviço suspendem novas tentativas no mesmo processo. A mesma oferta reutiliza uma frase no mesmo processo, com teto por execução (não um teto diário compartilhado entre workflows). Nenhuma nova tabela ou migração é necessária. Em caso de dúvida, a legenda padrão também é preservada na estimativa conservadora de comprimento do X.

### Testar sem publicar

- Local, sem chave, rede externa ou publicação: `node --test cloud/creative-caption.test.mjs`. Regressão: `node --test cloud/*.test.mjs` e `npm test`.
- Após cadastrar somente a chave e conferir os limites da NVIDIA, selecione Actions > **Symba - gerar previas (sem publicar)** > Run workflow, marque `creative` e selecione a branch de revisão. O workflow consulta ofertas existentes no Supabase somente para leitura e gera o artefato `symba-previas` com as legendas. O resumo no HTML e no log informa quantas legendas criativas foram efetivamente utilizadas em cada canal (por exemplo, instagram: 3/5); o check verde do workflow, sozinho, não significa que a NVIDIA gerou frases aprovadas. Pode consumir créditos NVIDIA; não chama APIs de publicação nem envia rascunhos. Por padrão, `creative` está desmarcado, independentemente da flag de produção.
- Não execute workflows de publicação para testar a criatividade. O workflow de publicação Instagram/Threads já restringe envio real a main; o Buffer X também passa a limitar rascunhos e envio real a main.
- Só após aprovar a prévia, fazer merge e decidir ativar, configure `SYMBA_CREATIVE_AI_ENABLED=true`. Para voltar imediatamente ao padrão, remova/desative a variável. Isso não altera as demais configurações de postagem.

### Tio Symba também na arte do feed (opcional)
A nova configuração `SYMBA_CREATIVE_ART_ENABLED=true` (variável de Actions, ausente/desligada por padrão) habilita a mesma abertura já aprovada na legenda como enunciado da imagem do Instagram feed e do Threads. A configuração depende de `SYMBA_CREATIVE_AI_ENABLED=true`; não realiza outra chamada à NVIDIA, não gera imagens com IA e não modifica a foto oficial. O renderizador local Pillow mantém as cores, marca, preço e aviso originais; reduz ligeiramente a área da foto para incluir a piada em destaque e o nome real do produto em tamanho menor. Assim como na arte anterior, títulos muito longos podem ser abreviados. Emojis e símbolos que não sejam suportados pelo tipo de letra são omitidos da arte (não da legenda); se o texto não couber, não for válido, ou a renderização criativa falhar, usa a arte padrão. Se a flag de arte estiver desligada, mantém o fluxo anterior, inclusive a sequência de criação da arte e da legenda.

A prévia manual com `creative` marcado agora usa o próprio renderizador de publicação para criar os JPEGs locais de Instagram/Threads, incluindo a comparação com a arte padrão e as contagens por canal. Para isso lê a foto de produto de domínio Shopee permitido, sem redirecionamentos, com tamanho e tempo limitados. Se uma imagem não puder ser renderizada, o HTML identifica a prévia que é apenas ilustrativa. Não chama APIs de publicação/storage nem cria rascunhos. Stories, Facebook, X (foto de produto no Buffer), Reels, TikTok e WhatsApp ficam inalterados. Nenhuma alteração de banco, cron ou nova chave é necessária.

Testes offline: `node --test cloud/offer-art.test.mjs` e `python -m unittest discover -s cloud -p 'test_publish_art.py'` (Pillow e fontes DejaVu instalados). Antes de ativar a flag de arte, confira os JPEGs no artefato `symba-previas` produzido na branch de revisão. Após merge e aprovação, ative a variável separada; para retornar ao visual anterior, coloque `SYMBA_CREATIVE_ART_ENABLED=false`. Isso não desliga as legendas criativas.
