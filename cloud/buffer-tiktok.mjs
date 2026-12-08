import fs from 'node:fs/promises';
const env=process.env;
const need=k=>{if(!env[k])throw Error('Configuração ausente: '+k);return env[k]};
const mode=env.SYMBA_TIKTOK_MODE||'CHECK';
const q=JSON.stringify;
async function graph(query){
 const r=await fetch('https://api.buffer.com',{method:'POST',headers:{Authorization:'Bearer '+need('BUFFER_API_KEY'),'Content-Type':'application/json'},body:q({query}),redirect:'error',signal:AbortSignal.timeout(30000)});
 if(!r.ok)throw Error('Buffer HTTP '+r.status);
 const j=await r.json();if(j.errors?.length||!j.data)throw Error('Buffer rejeitou consulta GraphQL');return j.data;
}
async function run(){
 if(!['CHECK','DRAFT','AUTOMATICO'].includes(mode))throw Error('Modo inválido');
 const auto=mode==='AUTOMATICO';
 let meta=null,db=null;
 if(auto){if(env.SYMBA_TIKTOK_ENABLED!=='true'){console.log('TikTok pausado');return}try{meta=JSON.parse(await fs.readFile('reel-preview/tiktok-offer.json','utf8'))}catch(e){if(e.code==='ENOENT'){console.log('Nenhum vídeo novo para rascunho');return}throw e}if(!meta.external_id)throw Error('Oferta sem ID');const base=new URL(need('SUPABASE_URL'));if(base.origin!=='https://cqhbtygrwughqoxcrspj.supabase.co')throw Error('Projeto inesperado');const key=need('SUPABASE_SERVICE_ROLE_KEY');db=async(path,method='GET',body,prefer)=>{const r=await fetch(base.origin+'/rest/v1/'+path,{method,headers:{apikey:key,...(key.startsWith('sb_secret_')?{}:{Authorization:'Bearer '+key}),'Content-Type':'application/json',...(prefer?{Prefer:prefer}:{})},body:body===undefined?undefined:q(body),redirect:'error',signal:AbortSignal.timeout(20000)});if(!r.ok)throw Error('Registro TikTok HTTP '+r.status);return r.status===204?null:r.json()};const since=new Date(Math.floor(Date.now()/3600000)*3600000).toISOString();if((await db('symba_tiktok_drafts?'+new URLSearchParams({created_at:'gte.'+since,select:'external_id',limit:'1'}))).length){console.log('Já houve tentativa nesta hora');return}}
 const orgs=(await graph('{account{organizations{id}}}')).account.organizations;
 const channels=[];
 for(const org of orgs){
  const r=await graph('{channels(input:{organizationId:'+q(org.id)+'}){id name service}}');
  channels.push(...r.channels.filter(c=>String(c.service).toLowerCase()==='tiktok').map(c=>({...c,organizationId:org.id})));
 }
 console.log('Canais TikTok conectados: '+channels.length);
 for(const c of channels)console.log('TikTok: '+q({id:c.id,name:c.name,service:c.service}));
 if(mode==='CHECK'){console.log('CHECK: nenhum rascunho ou publicação criado.');return}
 const id=need('BUFFER_TIKTOK_CHANNEL_ID');
 const channel=channels.find(c=>c.id===id&&c.name.replace(/^@/,'').toLowerCase()==='symbaofertas');
 if(!channel)throw Error('Canal TikTok não confirmado');
 const file=await fs.readFile('reel-preview/symba-reel.mp4');
 if(!file.length||file.length>15000000)throw Error('Vídeo vazio ou acima de 15 MB');
 const b64=s=>Buffer.from(s).toString('base64');
 const upload=await fetch('https://uploads.buffer.com/uploads',{method:'POST',headers:{Authorization:'Bearer '+need('BUFFER_API_KEY'),'Tus-Resumable':'1.0.0','Content-Type':'application/offset+octet-stream','Upload-Length':String(file.length),'Upload-Metadata':'filename '+b64('symba-tiktok.mp4')+',organizationId '+b64(channel.organizationId)},body:file,redirect:'error',signal:AbortSignal.timeout(90000)});
 if(!upload.ok)throw Error('Buffer upload HTTP '+upload.status+'; confira assets:write');
 let asset=await upload.json();if(!asset.id)throw Error('Buffer não retornou ID de vídeo');
 for(let delay=5;asset.status==='processing'&&delay<=40;delay*=2){
  await new Promise(r=>setTimeout(r,delay*1000));
  const d=await graph('{assets(input:{organizationId:'+q(channel.organizationId)+',ids:['+q(asset.id)+']}){edges{node{id status type}}}}');
  asset=d.assets.edges[0]?.node||{};if(!asset.id)throw Error('Vídeo não localizado');
 }
 if(asset.status!=='ready'||asset.type!=='video')throw Error('Buffer não confirmou vídeo pronto');
 console.log('Vídeo recebido pelo Buffer.');
 const text='Achadinho Symba! Confira na vitrine: symbaofertas.netlify.app. Publicidade: posso receber comissão. #achadinhos #ofertas #shopee';
 if(auto){const rows=await db('symba_tiktok_drafts?on_conflict=external_id','POST',{external_id:meta.external_id,status:'uncertain'},'resolution=ignore-duplicates,return=representation');if(!rows.length){console.log('Oferta já reservada');return}}
 const dueAt=auto?new Date(Date.now()+5*60000).toISOString():null;
 const scheduling=auto?'mode:customScheduled,dueAt:'+q(dueAt)+',saveToDraft:false':'mode:addToQueue,saveToDraft:true';
 const result=await graph('mutation{createPost(input:{text:'+q(text)+',channelId:'+q(id)+',schedulingType:notification,'+scheduling+',assets:[{video:{id:'+q(asset.id)+',metadata:{thumbnailOffset:2000}}}]}){... on PostActionSuccess{post{id dueAt assets{id mimeType}}} ... on MutationError{message}}}');
 const post=result.createPost?.post;
 if(!post?.id||!post.assets?.length)throw Error('Buffer não confirmou envio de vídeo');
 // Status draft is the legacy database marker for a prepared, not automatically published post.
 if(auto)await db('symba_tiktok_drafts?'+new URLSearchParams({external_id:'eq.'+meta.external_id}),'PATCH',{status:'draft',remote_id:post.id},'return=minimal');
 console.log(auto?'Notificação TikTok agendada: '+post.id+' para '+(post.dueAt||dueAt)+'. Finalize manualmente no TikTok com divulgação comercial.':'Rascunho TikTok criado: '+post.id+'. Nenhuma publicação enviada.');
}
run().catch(e=>{console.error(e.message);process.exitCode=1});
