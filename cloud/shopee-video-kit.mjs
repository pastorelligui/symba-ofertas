import fs from 'node:fs/promises';
const env=process.env;
const required=k=>{if(!env[k])throw Error('Configuração ausente: '+k);return env[k]};
function safeUrl(value,affiliate=false){
 try{const u=new URL(value);return u.protocol==='https:'&&!u.username&&!u.password&&!u.port&&(affiliate?u.hostname==='s.shopee.com.br':/(^|\.)shopee\.com\.br$/.test(u.hostname))?u.href:null}catch{return null}
}
function valid(o){return /^\d+:\d+$/.test(String(o.external_id))&&o.title?.trim()&&safeUrl(o.product_url)&&safeUrl(o.affiliate_url,true)&&Number.isFinite(Number(o.price))&&Number(o.price)>0&&Date.parse(o.observed_at)>=Date.now()-86400000&&Date.parse(o.observed_at)<=Date.now()+60000}
const clean=s=>String(s).replace(/[\r\n\t]+/g,' ').trim().slice(0,180);
function prompt(o,index){
 const title=clean(o.title);
 const approaches=['Comece com um problema cotidiano plausível e apresente o produto em uma cena ilustrativa, sem simular resultado comprovado.','Comece com uma revelação cinematográfica do produto e dois ângulos distintos, focando apenas nos detalhes visíveis.','Crie uma cena de escolha de compra: destaque o contexto e os detalhes visuais que o comprador pode conferir no anúncio.'];
 return `Crie um vídeo publicitário ORIGINAL para a Symba Ofertas, sobre o produto: ${title}. Use a imagem real do anúncio que estou anexando como referência obrigatória. Formato vertical nativo 9:16, 1080x1920, duração 8–10 segundos, movimento contínuo, cortes naturais e cenas variadas. ${approaches[index%approaches.length]} Preserve rigorosamente embalagem, marca, modelo, cores e proporções da referência; não invente características, quantidades, desempenho, preço, desconto, estoque, avaliações ou uso pessoal. Se houver dúvida, mostre apenas a aparência do produto. Identidade visual Symba: amarelo #ffca28 e preto #211d18, discreta, estética limpa e comercial. Sem narração, trilha instrumental original suave. Sem logotipos de plataformas, sem marcas d'água adicionadas, sem texto aleatório. Texto final: “Confira o produto marcado no vídeo”. Identifique discretamente “Cena ilustrativa gerada por IA” e “Publicidade”. Não represente uma demonstração real comprovada. Não use montagem de fotos estáticas.\n`;
}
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
 return `# ${title}\n\nFormato sugerido: ${format}\nProduto: ${safeUrl(o.product_url)}\nLink de afiliado externo (referência): ${safeUrl(o.affiliate_url,true)}\nID da loja: ${shop}\nID do produto: ${item}\nPreço observado: ${price} (confirme na hora de postar)\n\n## Roteiro de 20–25 segundos\n- 0–3s: ${hook}\n- 3–12s: ${body}\n- 12–19s: ${detail}\n- 19–25s: “Confira o produto vinculado ao vídeo.”\n\n## Prompt para Gemini\n${prompt(o,index)}\n## Legenda\nAchadinho Symba: ${title}. Confira os detalhes no produto marcado. Cena ilustrativa gerada por IA. Publicidade: posso receber comissão. #achadinhos #shopee\n\n## Antes de postar\n- Use gravação original ou geração por IA com contribuição criativa própria. Não use montagem estática nem vídeo de terceiros sem autorização.\n- Anexe ao Gemini a imagem real do anúncio, confira a fidelidade visual e não alegue uso pessoal fictício.\n- Confira o preço e a disponibilidade. Use o carrinho da Shopee para marcar exatamente o item acima.\n- Publique pelo aplicativo Shopee > Live e Vídeo > +.\n`;
}
async function run(){
 const base=new URL(required('SUPABASE_URL'));if(base.origin!=='https://cqhbtygrwughqoxcrspj.supabase.co')throw Error('Projeto inesperado');
 const key=required('SUPABASE_SERVICE_ROLE_KEY');
 const limit=3,terms=(env.SYMBA_SHOPEE_VIDEO_KEYWORD||'').trim().toLocaleLowerCase('pt-BR').split(/\s+/).filter(Boolean);
 const params=new URLSearchParams({source:'eq.shopee',observed_at:'gte.'+new Date(Date.now()-86400000).toISOString(),select:'external_id,title,product_url,affiliate_url,image_url,price,price_max,observed_at,score',order:'score.desc.nullslast',limit:'1000'});
 const r=await fetch(base.origin+'/rest/v1/symba_offers?'+params,{headers:{apikey:key,...(key.startsWith('sb_secret_')?{}:{Authorization:'Bearer '+key})},redirect:'error',signal:AbortSignal.timeout(20000)});
 if(!r.ok)throw Error('Supabase HTTP '+r.status);
 const rows=await r.json();
 const seen=new Set();const offers=rows.filter(o=>valid(o)&&terms.every(t=>o.title.toLocaleLowerCase('pt-BR').includes(t))).filter(o=>{if(seen.has(o.external_id))return false;seen.add(o.external_id);return true}).slice(0,limit);
 await fs.mkdir('shopee-video-kit',{recursive:true});
 if(!offers.length){await fs.writeFile('shopee-video-kit/LEIA-ME.txt','Nenhuma oferta recente encontrada para o filtro. Tente outro produto.\n');console.log('Nenhuma oferta elegível.');return}
 await fs.writeFile('shopee-video-kit/LEIA-ME.txt','Escolha uma oferta, abra o anúncio, anexe a imagem real no Gemini e cole o prompt correspondente. Revise o resultado antes de publicar. Nenhuma publicação foi enviada.\n');
 for(let i=0;i<offers.length;i++){
 const o=offers[i],dir='shopee-video-kit/oferta-'+(i+1);await fs.mkdir(dir,{recursive:true});
 await fs.writeFile(dir+'/produto.md',kit(o,i));
 await fs.writeFile(dir+'/prompt-gemini.txt',prompt(o,i));
 await fs.writeFile(dir+'/legenda.txt','Achadinho Symba: '+clean(o.title)+'. Confira o produto marcado no vídeo. Cena ilustrativa gerada por IA. Publicidade: posso receber comissão. #achadinhos #shopee\n');
 }
 console.log('Kit Shopee Vídeo preparado: '+offers.length+' roteiros. Nenhuma publicação enviada.');
}
run().catch(e=>{console.error(e.message);process.exitCode=1});
