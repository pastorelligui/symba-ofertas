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
