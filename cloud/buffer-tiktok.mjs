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
 if(!['CHECK','DRAFT'].includes(mode))throw Error('Modo inválido');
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
 const channel=channels.find(c=>c.id===id);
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
 const result=await graph('mutation{createPost(input:{text:'+q(text)+',channelId:'+q(id)+',schedulingType:notification,mode:addToQueue,saveToDraft:true,assets:[{video:{id:'+q(asset.id)+',metadata:{thumbnailOffset:2000}}}]}){... on PostActionSuccess{post{id assets{id mimeType}}} ... on MutationError{message}}}');
 const post=result.createPost?.post;
 if(!post?.id||!post.assets?.length)throw Error('Buffer não confirmou rascunho com vídeo');
 console.log('Rascunho TikTok criado: '+post.id+'. Nenhuma publicação enviada. Configure divulgação comercial antes de publicar.');
}
run().catch(e=>{console.error(e.message);process.exitCode=1});
