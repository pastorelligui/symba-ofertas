import crypto from 'node:crypto';
const env=process.env;
const required=k=>{if(!env[k])throw Error('Configuração ausente: '+k);return env[k]};
const base='https://cqhbtygrwughqoxcrspj.supabase.co';
if(new URL(required('SUPABASE_URL')).origin!==base)throw Error('Projeto inesperado');
const key=required('SUPABASE_SERVICE_ROLE_KEY');
const headers={apikey:key,...(key.startsWith('sb_secret_')?{}:{Authorization:'Bearer '+key})};
async function json(url,options={}){
 const r=await fetch(url,{...options,redirect:'error',signal:AbortSignal.timeout(25000)});
 const j=await r.json();
 if(!r.ok||j.error||j.errors?.length)throw Error('HTTP '+r.status+' / código '+(Number(j.error?.code)||'não informado'));
 return j;
}
const db=(table,params)=>json(base+'/rest/v1/'+table+'?'+new URLSearchParams(params),{headers});
async function shopee(query){
 const app=required('SHOPEE_APP_ID'),secret=required('SHOPEE_APP_SECRET'),body=JSON.stringify({query}),t=Math.floor(Date.now()/1000);
 const sig=crypto.createHash('sha256').update(app+t+body+secret).digest('hex');
 return (await json('https://open-api.affiliate.shopee.com.br/graphql',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'SHA256 Credential='+app+', Timestamp='+t+', Signature='+sig},body})).data;
}
let failures=0;
async function check(name,fn){try{await fn()}catch(e){failures++;console.log(name+': FALHA — '+e.message.replace(/https?:\/\/\S+/g,'[URL]').slice(0,160))}}
await check('Shopee SubID',async()=>{
 const offers=await db('symba_offers',{source:'eq.shopee',select:'product_url',order:'observed_at.desc',limit:'20'});
 const url=offers.map(o=>{try{return new URL(o.product_url)}catch{return null}}).find(u=>u&&u.protocol==='https:'&&!u.username&&!u.password&&!u.port&&/(^|\.)shopee\.com\.br$/.test(u.hostname));
 if(!url)throw Error('Nenhuma URL original válida');
 const r=await shopee('mutation{generateShortLink(input:{originUrl:'+JSON.stringify(url.href)+',subIds:["symba","instagram"]}){shortLink}}');
 const link=new URL(r.generateShortLink.shortLink);
 if(link.protocol!=='https:'||link.username||link.password||!['s.shopee.com.br','shope.ee','shp.ee'].includes(link.hostname))throw Error('Host do link inesperado');
 console.log('Shopee SubID: OK — link gerado; não divulgado.');
});
await check('Shopee relatório',async()=>{
 const now=Math.floor(Date.now()/1000);
 const r=await shopee('{conversionReport(purchaseTimeStart:'+(now-7*86400)+',purchaseTimeEnd:'+now+',limit:1){nodes{utmContent} pageInfo{hasNextPage}}}');
 if(!Array.isArray(r?.conversionReport?.nodes))throw Error('Resposta inesperada');
 console.log('Shopee relatório: OK — campo utmContent aceito; nenhum dado pessoal exibido.');
});
const configs=[
 ['instagram','https://graph.facebook.com/v26.0/','INSTAGRAM_ACCESS_TOKEN',['views','reach','likes','comments','shares','saved']],
 ['instagram_reel','https://graph.facebook.com/v26.0/','INSTAGRAM_ACCESS_TOKEN',['views','reach','likes','comments','shares','saved']],
 ['instagram_story','https://graph.facebook.com/v26.0/','INSTAGRAM_ACCESS_TOKEN',['views','reach','replies','shares']],
 ['threads','https://graph.threads.net/v1.0/','THREADS_ACCESS_TOKEN',['views','likes','replies','reposts','quotes','shares']],
 ['facebook','https://graph.facebook.com/v27.0/','FACEBOOK_PAGE_ACCESS_TOKEN',['post_media_view','post_total_media_view_unique','post_reactions_like_total']]
];
for(const [channel,host,tokenName,metrics] of configs){
 await check(channel,async()=>{
 const rows=await db('symba_publications',{channel:'eq.'+channel,status:'eq.published',remote_id:'not.is.null',select:'remote_id,created_at',order:'created_at.desc',limit:'1'});
 if(!rows.length){console.log(channel+': SEM PUBLICAÇÃO — teste pendente');return}
 const id=String(rows[0].remote_id);if(!/^\d+(?:_\d+)?$/.test(id))throw Error('ID inválido');
 const token=required(tokenName);
 for(const metric of metrics){
 await check(channel+' / '+metric,async()=>{
 const r=await json(host+id+'/insights?'+new URLSearchParams({metric}),{headers:{Authorization:'Bearer '+token}});
 const m=r.data?.find(x=>x.name===metric);
 const value=m?.values?.at(-1)?.value??m?.total_value?.value;
 console.log(channel+' / '+metric+': '+(typeof value==='number'?'OK — '+value:'SEM DADO — resposta sem valor numérico'));
 });
 }
 if(channel==='facebook')await check('facebook / interações',async()=>{
 const r=await json(host+id+'?'+new URLSearchParams({fields:'reactions.limit(0).summary(true),comments.limit(0).summary(true),shares'}),{headers:{Authorization:'Bearer '+token}});
 console.log('facebook / interações: '+JSON.stringify({reactions:r.reactions?.summary?.total_count??null,comments:r.comments?.summary?.total_count??null,shares:r.shares?.count??null}));
 });
 });
}
console.log('Diagnóstico terminado. Nenhuma publicação enviada; nenhum registro alterado.');
if(failures)process.exitCode=1;
