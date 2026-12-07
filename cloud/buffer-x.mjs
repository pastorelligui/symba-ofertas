const env=process.env;
const required=k=>{if(!env[k])throw Error('Configuração ausente: '+k);return env[k]};
async function graph(query){
 const r=await fetch('https://api.buffer.com',{method:'POST',headers:{Authorization:'Bearer '+required('BUFFER_API_KEY'),'Content-Type':'application/json'},body:JSON.stringify({query}),redirect:'error',signal:AbortSignal.timeout(25000)});
 if(!r.ok)throw Error('Buffer HTTP '+r.status);
 const j=await r.json();if(j.errors?.length||!j.data)throw Error('Buffer rejeitou a consulta GraphQL; verificar autorização ou schema');
 return j.data;
}
async function run(){
 const mode=env.SYMBA_BUFFER_MODE||'CHECK';if(!['CHECK','DRAFT'].includes(mode))throw Error('Modo inválido');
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
 const q=new URLSearchParams({source:'eq.shopee',observed_at:'gte.'+new Date(Date.now()-86400000).toISOString(),select:'title,price,price_max,affiliate_url',order:'score.desc.nullslast',limit:'20'});
 const r=await fetch(base.origin+'/rest/v1/symba_offers?'+q,{headers:{apikey:key,...(key.startsWith('sb_secret_')?{}:{Authorization:'Bearer '+key})},redirect:'error',signal:AbortSignal.timeout(20000)});
 if(!r.ok)throw Error('Supabase HTTP '+r.status);
 const offers=await r.json();
 const o=offers.find(o=>{try{const u=new URL(o.affiliate_url);return u.protocol==='https:'&&u.hostname==='s.shopee.com.br'&&!u.username&&!u.password&&!u.port&&Number(o.price)>0&&o.title?.trim()}catch{return false}});
 if(!o)throw Error('Nenhuma oferta recente válida');
 const price=(Number(o.price_max)>Number(o.price)?'A partir de ':'')+Number(o.price).toLocaleString('pt-BR',{style:'currency',currency:'BRL'});
 const text='Achadinho Symba 🛍️\n'+Array.from(o.title.trim().replace(/\s+/g,' ')).slice(0,95).join('')+'\n'+price+'\n'+o.affiliate_url+'\nPublicidade: posso receber comissão. Preço sujeito a alteração.';
 const result=await graph('mutation{createPost(input:{text:'+JSON.stringify(text)+',channelId:'+JSON.stringify(id)+',schedulingType:automatic,mode:addToQueue,saveToDraft:true}){... on PostActionSuccess{post{id}} ... on MutationError{message}}}');
 if(!result.createPost?.post?.id)throw Error('Buffer não confirmou a criação do rascunho');
 console.log('Rascunho criado no Buffer: '+result.createPost.post.id+'. Nenhuma publicação enviada.');
}
run().catch(e=>{console.error(e.message);process.exitCode=1});
