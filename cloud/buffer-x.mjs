const env=process.env;
const required=k=>{if(!env[k])throw Error('Configuração ausente: '+k);return env[k]};
async function graph(query){
 const r=await fetch('https://api.buffer.com',{method:'POST',headers:{Authorization:'Bearer '+required('BUFFER_API_KEY'),'Content-Type':'application/json'},body:JSON.stringify({query}),redirect:'error',signal:AbortSignal.timeout(25000)});
 if(!r.ok)throw Error('Buffer HTTP '+r.status);
 const j=await r.json();if(j.errors?.length||!j.data)throw Error('Buffer rejeitou a consulta GraphQL; verificar autorização ou schema');
 return j.data;
}
async function run(){
 const mode=env.SYMBA_BUFFER_MODE||'CHECK';if(!['CHECK','DRAFT','LIVE','AUTOMATICO'].includes(mode))throw Error('Modo inválido');
 const live=mode==='LIVE'||mode==='AUTOMATICO';
 if(live&&env.SYMBA_X_ENABLED!=='true'){console.log('Publicação X pausada: SYMBA_X_ENABLED');return}
 const hour=Number(new Intl.DateTimeFormat('en-GB',{timeZone:'America/Sao_Paulo',hour:'2-digit',hourCycle:'h23'}).format(new Date()));
 if(mode==='AUTOMATICO'&&(hour<8||hour>22)){console.log('Fora do horário autorizado');return}
 const orgs=(await graph('{account{organizations{id name}}}')).account.organizations;
 const channels=[];
 for(const org of orgs){
  const r=await graph('{channels(input:{organizationId:'+JSON.stringify(org.id)+'}){id name service}}');
  channels.push(...r.channels.map(c=>({...c,organizationId:org.id})));
 }
 const xs=channels.filter(c=>['twitter','x'].includes(String(c.service).toLowerCase()));
 console.log('Canais X conectados: '+xs.length);
 for(const c of xs)console.log('X: '+JSON.stringify({id:c.id,name:c.name,service:c.service}));
 if(mode==='CHECK'){console.log('CHECK: nenhuma publicação ou rascunho criado.');return}
 const id=required('BUFFER_X_CHANNEL_ID');
 const channel=xs.find(c=>c.id===id && c.name.replace(/^@/,'')==='blogui_news');
 if(!channel)throw Error('Canal X não confirmado');
 const base=new URL(required('SUPABASE_URL'));if(base.origin!=='https://cqhbtygrwughqoxcrspj.supabase.co')throw Error('Projeto inesperado');
 const key=required('SUPABASE_SERVICE_ROLE_KEY');
 const q=new URLSearchParams({source:'eq.shopee',observed_at:'gte.'+new Date(Date.now()-86400000).toISOString(),select:'external_id,title,price,price_max,affiliate_url,image_url',order:'score.desc.nullslast',limit:'100'});
 const r=await fetch(base.origin+'/rest/v1/symba_offers?'+q,{headers:{apikey:key,...(key.startsWith('sb_secret_')?{}:{Authorization:'Bearer '+key})},redirect:'error',signal:AbortSignal.timeout(20000)});
 if(!r.ok)throw Error('Supabase HTTP '+r.status);
 const offers=await r.json();
 const db=async(path,method='GET',body,prefer)=>{const response=await fetch(base.origin+'/rest/v1/'+path,{method,headers:{apikey:key,...(key.startsWith('sb_secret_')?{}:{Authorization:'Bearer '+key}),'Content-Type':'application/json',...(prefer?{Prefer:prefer}:{})},body:body===undefined?undefined:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(20000)});if(!response.ok)throw Error('Registro X: HTTP '+response.status);return response.status===204?null:response.json()};
 if(live){const since=new Date(Math.floor(Date.now()/3600000)*3600000).toISOString();const slots=await db('symba_x_publications?'+new URLSearchParams({created_at:'gte.'+since,select:'external_id',limit:'1'}));if(slots.length){console.log('Já houve uma tentativa de publicação nesta hora.');return}}
 let seen=new Set();if(live){for(let offset=0;;offset+=1000){const rows=await db('symba_x_publications?'+new URLSearchParams({select:'external_id',order:'external_id.asc',limit:'1000',offset:String(offset)}));for(const row of rows)seen.add(row.external_id);if(rows.length<1000)break;}}
 const o=offers.find(o=>{try{const u=new URL(o.affiliate_url),img=new URL(o.image_url);return (!live||(o.external_id&&!seen.has(o.external_id)))&&img.protocol==='https:'&&!img.username&&!img.password&&!img.port&&/(^|\.)(susercontent\.com|shopee\.com\.br|shopeemobile\.com)$/.test(img.hostname)&& u.protocol==='https:'&&u.hostname==='s.shopee.com.br'&&!u.username&&!u.password&&!u.port&&Number(o.price)>0&&o.title?.trim()}catch{return false}});
 if(!o&&mode==='AUTOMATICO'){console.log('Sem oferta nova elegível; nenhum envio.');return}
 if(!o)throw Error('Nenhuma oferta recente válida com imagem de domínio Shopee permitido; ofertas consultadas: '+offers.length);
 const price=(Number(o.price_max)>Number(o.price)?'A partir de ':'')+Number(o.price).toLocaleString('pt-BR',{style:'currency',currency:'BRL'});
 const text='Achadinho Symba 🛍️\n'+Array.from(o.title.trim().replace(/\s+/g,' ')).slice(0,95).join('')+'\n'+price+'\n'+o.affiliate_url+'\nPublicidade: posso receber comissão. Preço sujeito a alteração.';
 const image=await fetch(o.image_url,{redirect:'error',signal:AbortSignal.timeout(20000)});
 if(!image.ok)throw Error('Imagem HTTP '+image.status);
 const mime=(image.headers.get('content-type')||'').split(';')[0].toLowerCase();
 const ext={'image/jpeg':'jpg','image/png':'png','image/webp':'webp'}[mime];
 if(!ext)throw Error('Formato de imagem não suportado');
 const chunks=[];let size=0;for await(const chunk of image.body){size+=chunk.length;if(size>5*1024*1024)throw Error('Imagem acima de 5 MB');chunks.push(chunk)}
 if(!size)throw Error('Imagem vazia');
 const b64=s=>Buffer.from(s).toString('base64');
 const upload=await fetch('https://uploads.buffer.com/uploads',{method:'POST',headers:{Authorization:'Bearer '+required('BUFFER_API_KEY'),'Tus-Resumable':'1.0.0','Content-Type':'application/offset+octet-stream','Upload-Length':String(size),'Upload-Metadata':'filename '+b64('symba-oferta.'+ext)+',organizationId '+b64(channel.organizationId)},body:Buffer.concat(chunks),redirect:'error',signal:AbortSignal.timeout(30000)});
 if(!upload.ok)throw Error('Buffer upload HTTP '+upload.status+'; confira assets:write');
 const asset=await upload.json();if(asset.status!=='ready'||asset.type!=='image'||!asset.id)throw Error('Buffer não confirmou imagem pronta');
 console.log('Imagem recebida pelo Buffer.');
 if(live){const reserved=await db('symba_x_publications?on_conflict=external_id','POST',{external_id:o.external_id,status:'uncertain'},'resolution=ignore-duplicates,return=representation');if(!reserved.length){console.log('Oferta já reservada; nenhum envio.');return}}
 const result=await graph('mutation{createPost(input:{text:'+JSON.stringify(text)+',channelId:'+JSON.stringify(id)+',schedulingType:automatic,mode:'+(live?'shareNow':'addToQueue')+',saveToDraft:'+(!live)+',assets:[{image:{id:'+JSON.stringify(asset.id)+'}}]}){... on PostActionSuccess{post{id assets{id mimeType}}} ... on MutationError{message}}}');
 if(!result.createPost?.post?.id||!result.createPost.post.assets?.length)throw Error('Buffer não confirmou a criação do rascunho');
 if(live){await db('symba_x_publications?'+new URLSearchParams({external_id:'eq.'+o.external_id}),'PATCH',{status:'submitted',remote_id:result.createPost.post.id},'return=minimal');console.log('Envio imediato solicitado ao Buffer: '+result.createPost.post.id+'. Confirme o status Sent no Buffer.');}else console.log('Rascunho criado no Buffer: '+result.createPost.post.id+'. Nenhuma publicação enviada.');
}
run().catch(e=>{console.error(e.message);process.exitCode=1});
