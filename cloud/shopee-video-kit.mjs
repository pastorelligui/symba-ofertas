import fs from 'node:fs/promises';
const env=process.env;
const required=k=>{if(!env[k])throw Error('Configuração ausente: '+k);return env[k]};
function safeUrl(value,affiliate=false){
 try{const u=new URL(value);return u.protocol==='https:'&&!u.username&&!u.password&&!u.port&&(affiliate?u.hostname==='s.shopee.com.br':/(^|\.)shopee\.com\.br$/.test(u.hostname))?u.href:null}catch{return null}
}
function valid(o){return /^\d+:\d+$/.test(String(o.external_id))&&o.title?.trim()&&safeUrl(o.product_url)&&safeUrl(o.affiliate_url,true)&&Number.isFinite(Number(o.price))&&Number(o.price)>0&&Date.parse(o.observed_at)>=Date.now()-86400000&&Date.parse(o.observed_at)<=Date.now()+60000}
const clean=s=>String(s).replace(/[\r\n\t]+/g,' ').trim().slice(0,180);
function kit(o,index){
 const [shop,item]=String(o.external_id).split(':');
 const title=clean(o.title);
 const modes=[
 ['Problema e solução','Mostre uma situação real em que o produto pode ser útil.','Mostre como o produto funciona de verdade, sem prometer resultado não verificado.','Mostre um detalhe relevante da solução.'],
 ['Demonstração prática','Mostre o produto em ação, começando pelo movimento ou detalhe mais interessante.','Grave dois ângulos da função realmente observada.','Mostre o acabamento ou resultado real, sem exageros.'],
 ['O que observar antes de comprar','Apresente uma característica verificável do produto.','Mostre o tamanho, detalhe ou comparação real com um objeto comum.','Explique uma limitação ou cuidado que você verificou.']
 ];
 const [format,hook,body,detail]=modes[index%modes.length];
 const price=(Number(o.price_max)>Number(o.price)?'A partir de ':'')+Number(o.price).toLocaleString('pt-BR',{style:'currency',currency:'BRL'});
 return `# ${title}\n\nFormato sugerido: ${format}\nProduto: ${safeUrl(o.product_url)}\nLink de afiliado externo (referência): ${safeUrl(o.affiliate_url,true)}\nID da loja: ${shop}\nID do produto: ${item}\nPreço observado: ${price} (confirme na hora de postar)\n\n## Roteiro de 20–25 segundos\n- 0–3s: ${hook}\n- 3–12s: ${body}\n- 12–19s: ${detail}\n- 19–25s: “Confira o produto vinculado ao vídeo.”\n\n## Legenda\nAchadinho Symba: ${title}. Confira os detalhes no produto marcado. Publicidade: posso receber comissão. #achadinhos #shopee\n\n## Antes de postar\n- Grave imagens próprias em movimento; não use montagem de fotos estáticas nem vídeo de terceiros.\n- Se não tiver acesso ao produto ou a uma demonstração original legítima, escolha outro item. Não alegue uso pessoal fictício.\n- Confira o preço e a disponibilidade. Use o carrinho da Shopee para marcar exatamente o item acima.\n- Publique pelo aplicativo Shopee > Live e Vídeo > +.\n`;
}
async function run(){
 const base=new URL(required('SUPABASE_URL'));if(base.origin!=='https://cqhbtygrwughqoxcrspj.supabase.co')throw Error('Projeto inesperado');
 const key=required('SUPABASE_SERVICE_ROLE_KEY');
 const limit=3,terms=(env.SYMBA_SHOPEE_VIDEO_KEYWORD||'').trim().toLocaleLowerCase('pt-BR').split(/\s+/).filter(Boolean);
 const params=new URLSearchParams({source:'eq.shopee',observed_at:'gte.'+new Date(Date.now()-86400000).toISOString(),select:'external_id,title,product_url,affiliate_url,price,price_max,observed_at,score',order:'score.desc.nullslast',limit:'1000'});
 const r=await fetch(base.origin+'/rest/v1/symba_offers?'+params,{headers:{apikey:key,...(key.startsWith('sb_secret_')?{}:{Authorization:'Bearer '+key})},redirect:'error',signal:AbortSignal.timeout(20000)});
 if(!r.ok)throw Error('Supabase HTTP '+r.status);
 const rows=await r.json();
 const seen=new Set();const offers=rows.filter(o=>valid(o)&&terms.every(t=>o.title.toLocaleLowerCase('pt-BR').includes(t))).filter(o=>{if(seen.has(o.external_id))return false;seen.add(o.external_id);return true}).slice(0,limit);
 await fs.mkdir('shopee-video-kit',{recursive:true});
 if(!offers.length){await fs.writeFile('shopee-video-kit/LEIA-ME.txt','Nenhuma oferta recente encontrada para o filtro. Tente outro produto.\n');console.log('Nenhuma oferta elegível.');return}
 await fs.writeFile('shopee-video-kit/LEIA-ME.txt','Escolha apenas uma oferta que você possa demonstrar de forma original. Os roteiros são sugestões; não são vídeos prontos. Nenhuma publicação foi enviada.\n');
 for(let i=0;i<offers.length;i++)await fs.writeFile('shopee-video-kit/oferta-'+(i+1)+'.md',kit(offers[i],i));
 console.log('Kit Shopee Vídeo preparado: '+offers.length+' roteiros. Nenhuma publicação enviada.');
}
run().catch(e=>{console.error(e.message);process.exitCode=1});
