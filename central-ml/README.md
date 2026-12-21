# Central Symba Ofertas — Mercado Livre (fase 1)

Painel de curadoria **isolado**: importação individual ou em lote, confirmação manual de autoria e preço, deduplicação por link exato/código MLB, prévia de legenda, revisão e seleção indicativa dos canais. Aprovar **não** publica e não move a oferta para `symba_offers`. Nenhum workflow, agenda, integração, token ou tabela da operação atual é modificado.

## Configurar ambiente de teste

1. Crie um projeto Supabase **de teste**, separado da produção. No SQL Editor execute `supabase/symba-ml-imports.sql` integralmente. O script só cria objetos `symba_ml_*`. Não execute contra a produção nesta fase.
2. Em Authentication > Users, crie o usuário administrador com e-mail e uma senha exclusiva da central. Desative cadastro público se o projeto for exclusivo. Copie o UUID do usuário e execute no SQL Editor:
   ```sql
   insert into public.symba_ml_admins(user_id)
   values ('UUID_DO_USUARIO'::uuid) on conflict do nothing;
   ```
3. Em Project Settings > API Keys, copie a URL do projeto e sua chave **Publishable** (ou a chave legada anon). Não use service_role, secret key, senha do Mercado Livre ou token OAuth.
4. Na Netlify, crie um projeto separado conectado à branch deste PR. No Continuous deployment > Build settings, mantenha a base no root e configure a package directory como `central-ml`. Build command: `cd central-ml && node build.mjs`; publish directory: `central-ml/dist`. Configure as variáveis de build públicas:
   - `SYMBA_PUBLIC_SUPABASE_URL` (https://…supabase.co)
   - `SYMBA_PUBLIC_SUPABASE_KEY` (sb_publishable_… ou anon)
   O build falha se receber uma chave privilegiada. A chave pública é incluída no frontend; acesso às tabelas é controlado por JWT + RLS e lista de UUIDs. Não marcar a chave pública como um segredo Netlify que não pode ser incluído nos arquivos publicados.
5. Faça deploy de teste e entre com o administrador. Confirme que uma conta autenticada não autorizada falha no acesso e um usuário sem sessão não consulta a tabela. Nenhum link será publicado.

## Uso
Cole o endereço do gerador oficial exatamente como foi emitido. Não há consulta automática ao painel, expansão de redirecionamentos, geração de tags ou scraping. O sistema verifica o formato, **não comprova titularidade nem comissão**; cabe ao administrador confirmar. Use somente imagens autorizadas, se informar uma URL. Os formatos aceitos são meli.la, /sec/ do Mercado Livre e links longos com matt_word + matt_tool; se um link genuíno for recusado, revise o formato antes de ampliar a lista.

Importação em lote: uma oferta por linha no formato `link | nome | preço | código MLB (opcional) | imagem (opcional)`. Até 50 registros por lote; se qualquer link/código duplicar outro, o lote inteiro não é gravado. O código MLB é opcional; informá-lo ajuda a detectar o mesmo produto em links diferentes. A conferência é registrada pelo banco no momento da importação; aprovação bloqueada após 24h. Nesta fase a mesma oferta não pode ser reimportada com preço novo (deduplicação permanente); atualização/revalidação auditável será necessária antes da operação recorrente. O painel lista as últimas 500 ofertas e contagens desse recorte. A sessão fica apenas em memória, e recarregar a página exige novo login.

## Verificação local
```sh
node --test central-ml/tests/*.test.mjs
node --check central-ml/public/app.mjs
SYMBA_PUBLIC_SUPABASE_URL=https://example.supabase.co SYMBA_PUBLIC_SUPABASE_KEY=sb_publishable_test_only node central-ml/build.mjs
```
O build de exemplo não conecta a um projeto real. Para testes ponta a ponta use o projeto de teste configurado acima. A tabela e regras RLS devem ser verificadas nele antes de qualquer merge/ativação. Próxima fase: adaptar validadores, RPCs e seleção da publicação por origem, confirmar regras de canais e testar com simulação.
