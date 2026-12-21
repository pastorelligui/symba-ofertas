# Fase 2 — Threads e WhatsApp (integração preparada, desativada)

Esta branch inclui a Fase 1 e prepara a seleção de importações aprovadas para os canais Threads e WhatsApp. Não faz scraping, não expande links, não gera links de afiliado, não altera cron, não modifica os publicadores de Instagram/Stories/Reels/vitrine. Nenhum envio de ML é realizado sem a ativação específica do canal na main. O workflow de publicação só autoriza envio real a partir da main; o de WhatsApp mantém sua restrição à main.

## 1. Pré-requisitos e migração

Confirme que o Supabase usado pela Central e pelos secrets SUPABASE_URL/SUPABASE_SERVICE_ROLE_KEY dos Actions corresponde ao mesmo projeto, no qual já existem as tabelas `symba_ml_imports`, `symba_publications`, `symba_whatsapp_deliveries`. Não exponha esses secrets; eles devem ficar no GitHub, nunca no frontend. Se forem projetos distintos, não execute a migração até decidir como fazer a ponte.

No SQL Editor desse projeto execute `supabase/symba-ml-phase2.sql`. O script concede ao service_role leitura das importações e cria uma RPC de leitura disponível apenas para service_role que lista ofertas aprovadas, com preço conferido nas últimas 24h, imagem autorizada informada, link de até 230 caracteres e canal selecionado, ainda sem reserva naquele canal. Não altera tabelas ou agendamentos existentes.

Execute separadamente para confirmar (sem envio):
```sql
select id,title,price,checked_at from public.symba_ml_candidates('threads');
select id,title,price,checked_at from public.symba_ml_candidates('whatsapp');
```

## 2. Simulação

GitHub → Actions → Symba - publicar ofertas → Run workflow → branch `feat/central-ml-fase2` → mode SIMULAR. A rotina original de simulação Shopee é mantida, acompanhada de uma consulta somente leitura de ofertas ML. Nenhum token de rede social é usado na consulta ML, nenhuma reserva é criada, nenhum link é publicado, nenhuma sessão WhatsApp é aberta. A branch não permite envio real pelo publicador. Se o GitHub não exibir a execução da branch, não faça merge apenas para simular: use o script `node cloud/ml-preview.mjs` com secrets configurados localmente, ou valide as consultas no SQL Editor.

A simulação confirma candidatos, não comprova entrega real, propriedade do link, disponibilidade atual da imagem, nem funcionamento da API Meta. Confira RLS em sessão não autenticada e autenticada sem autorização antes do merge. Se a oferta passou de 24h, não aparece: registre uma oferta nova conferida. O MVP não permite recadastrar/revalidar uma oferta duplicada; isso deve ser desenvolvido antes de uso recorrente.

## 3. Ativação controlada — não executar até revisão e autorização

Verifique se a distribuição automatizada é permitida pelo programa de afiliados e por cada canal. Em particular, o WhatsApp existente usa Baileys, não uma API oficial de envio a grupos; não habilite sem confirmar autorização aplicável ao seu caso e consentimento dos membros. Como alternativa, mantenha o flag WhatsApp desligado e use a legenda gerada na central manualmente.

**Liberação controlada do Threads:** por decisão do operador, a main pode ler `SYMBA_ML_THREADS_ENABLED=true` em Settings > Secrets and variables > Actions > Variables. Ausente ou `false`, não publica ML. A interpretação da cláusula 1.9 do programa sobre publicação via API oficial da rede social permanece sem confirmação expressa do Mercado Livre; o operador deve avaliar esse risco, usar apenas canais cadastrados e links oficiais intactos, sem tráfego artificial. A legenda identifica o Mercado Livre e a publicidade. **Liberação controlada do WhatsApp:** a main lê `SYMBA_ML_WHATSAPP_ENABLED=true` apenas em `AUTOMATICO`; ausente ou `false`, mantém Shopee. Antes de ligar, confirme que o grupo Symba Ofertas está autorizado pelo programa e que os membros aderiram voluntariamente à divulgação de ofertas; a integração Baileys não é oficial, com risco de interrupção ou suspensão. A opção não cria novos envios nem altera o destino. A variável opcional `SYMBA_ML_PREVIEW_ENABLED=true` habilita consulta ML junto ao modo SIMULAR na main.

A preferência por ML ocorre nas horas locais 02, 06, 10, 14, 18 e 22 (São Paulo), condicionadas aos horários já autorizados de cada canal. WhatsApp mantém a prioridade específica de tecnologia na campanha atual. Entre 18 e 24/12/2026, as janelas elegíveis de ML no grupo são 14h22 e 18h22 (São Paulo), sem adicionar envios; outras janelas respeitam o mix Shopee existente. Não aumenta frequência, não reserva horário novo. Em outros horários, ou quando não há candidato ML válido ou a RPC falha, a seleção Shopee continua. Se o envio já foi reservado ou o resultado é incerto, não reenviar automaticamente. Falha na publicação Threads após reserva pode deixar aquele horário sem postagem, por segurança.

Threads usa a reserva existente `symba_publications(channel,source,external_id)` com source mercadolivre e UUID de importação; WhatsApp usa o mesmo controle de slot existente e ID `ml:<UUID>`. A imagem deve vir do domínio mlstatic.com, com permissão de divulgação; o link original é preservado. Instagram, Stories e vitrine ainda não consomem ML nesta fase.

## 4. Desativação

Configure `SYMBA_ML_THREADS_ENABLED` e/ou `SYMBA_ML_WHATSAPP_ENABLED` como `false` ou remova a variável do canal desejado. A próxima execução desse canal volta ao fluxo Shopee. Se uma publicação já estiver em andamento, o flag não cancela a execução. Registros de reservas são mantidos; não apagar automaticamente. O SQL de leitura não publica por conta própria.

## Testes locais
```sh
node --test cloud/ml-approved.test.mjs
node --check cloud/publish.mjs
node --check servicos/whatsapp/src/symba-pilot.mjs
node --check cloud/ml-preview.mjs
```
