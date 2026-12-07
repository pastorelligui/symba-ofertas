# Vitrine Symba
1. Execute supabase/symba-vitrine.sql no SQL Editor do projeto existente.
2. Netlify: importe pastorelligui/symba-ofertas, branch main, base directory `vitrine`, build command `node build.mjs`, publish directory `.`. Desative o plugin Next.js Runtime em Project configuration > Developer settings > Build plugins, se estiver instalado. Defina SYMBA_PUBLIC_KEY como a chave publishable (sb_publishable_) do projeto. Nunca copie service_role.
3. Deploy. Verifique as ofertas e um clique. Use a URL publicada com ?utm_source=instagram na bio, ?utm_source=threads no Threads, ?utm_source=facebook no Facebook e ?utm_source=whatsapp no WhatsApp. Não é necessário alterar os workflows.
4. Consulte os cliques agregados no SQL Editor:
```sql
select day, channel, sum(clicks) as cliques
from public.symba_vitrine_clicks
group by day, channel order by day desc, cliques desc;
```
Contagens são estimativas de interações do navegador, não usuários únicos, vendas ou atribuição comprovada. A origem é inferida por UTM/referrer. O navegador reduz repetições por sessão; chamadas anônimas podem ser manipuladas. O link original de afiliado é aberto diretamente, mesmo se a contagem falhar.
