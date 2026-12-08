import fs from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
const env=process.env;
const real=env.SYMBA_REEL_REAL==='true';
const v2=env.SYMBA_REEL_RENDERER==='v2';
const tiktok=env.SYMBA_TIKTOK_AUTO==='true';
if(tiktok&&real)throw Error('TikTok: somente previa');
const required=k=>{if(!env[k])throw Error('Secret ausente: '+k);return env[k]};
const base=new URL(required('SUPABASE_URL'));
if(base.protocol!=='https:'||!base.hostname.endsWith('.supabase.co')||base.username||base.password)throw Error('Supabase URL invalida');
const key=required('SUPABASE_SERVICE_ROLE_KEY');
const headers={apikey:key,...(key.startsWith('sb_secret_')?{}:{Authorization:'Bearer '+key})};
async function req(url,opts={},label='API'){
 let r;try{r=await fetch(url,{...opts,redirect:'error',signal:AbortSignal.timeout(60000)})}catch{throw Error(label+' falha de conexao')}
 if(!r.ok){let code='';try{const j=await r.json();if(Number.isInteger(j.error?.code))code=' codigo '+j.error.code}catch{}throw Error(label+' HTTP '+r.status+code)}
 return r;
}
async function db(path,method='GET',body){
 const r=await req(new URL('/rest/v1/'+path,base),{method,headers:{...headers,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)},'Supabase');
 return r.status===204?null:r.json();
}
function valid(o){
 try{const u=new URL(o.image_url),a=new URL(o.affiliate_url);
 return o.source==='shopee'&&o.title?.trim()&&u.protocol==='https:'&&!u.username&&!u.password&&/(^|\.)susercontent\.com$|(^|\.)shopee\.com\.br$|(^|\.)shopeemobile\.com$/i.test(u.hostname)&&a.protocol==='https:'&&a.hostname==='s.shopee.com.br'&&!a.username&&!a.password&&Number(o.price)>0&&Number.isFinite(Number(o.price))&&Number(o.sales)>0&&o.score!=null&&Number.isFinite(Number(o.score))&&Date.parse(o.observed_at)>=Date.now()-86400000&&Date.parse(o.observed_at)<=Date.now()+60000;
 }catch{return false}
}
const query=o=>new URLSearchParams(o);
const money=n=>Number(n).toLocaleString('pt-BR',{style:'currency',currency:'BRL'});
async function run(){
 if(tiktok){const hour=Number(new Intl.DateTimeFormat('en-GB',{timeZone:'America/Sao_Paulo',hour:'2-digit',hourCycle:'h23'}).format(new Date()));if(![12,20].includes(hour)){console.log('Fora da janela TikTok');return}}
 const since=new Date(Date.now()-86400000).toISOString();
 const offers=(await db('symba_offers?'+query({source:'eq.shopee',select:'*',observed_at:'gte.'+since,order:'score.desc.nullslast,sales.desc.nullslast',limit:'1000'}))).filter(valid);
 const recent=await db('symba_publications?'+query({channel:'eq.threads',source:'eq.shopee',status:'eq.published',created_at:'gte.'+since,select:'external_id',limit:'100'}));
 const linked=new Set(recent.map(x=>x.external_id));
 const seen=new Set();
 if(tiktok){for(let offset=0;;offset+=1000){const rows=await db('symba_tiktok_drafts?'+query({select:'external_id',order:'external_id.asc',limit:'1000',offset:String(offset)}));rows.forEach(x=>seen.add(String(x.external_id)));if(rows.length<1000)break;}}
 else {
 for(let offset=0;;offset+=1000){
 const rows=await db('symba_publications?'+query({channel:'eq.instagram_reel',source:'eq.shopee',select:'external_id',order:'external_id.asc',limit:'1000',offset:String(offset)}));
 rows.forEach(x=>seen.add(x.external_id));if(rows.length<1000)break;
 }
 }
 const o=tiktok?offers.find(x=>x.external_id&&!seen.has(String(x.external_id))):offers.find(x=>linked.has(x.external_id)&&!seen.has(x.external_id))||(v2&&!real?offers.find(x=>linked.has(x.external_id))||offers[0]:undefined);
 if(!o){if(tiktok){console.log('Sem oferta inédita TikTok');return}if(!real)throw Error('Nenhuma oferta recente com link publicado no Threads e sem Reel anterior.');console.log('Sem oferta nova elegivel');return}
 const title=Array.from(o.title.trim().replace(/\s+/g,' ')).slice(0,140).join('');
 const price=(Number(o.price_max)>Number(o.price)?'A partir de ':'')+money(o.price);
 const caption='Achadinho Symba 🛍️\n'+title+'\n'+price+'\nConfira esta oferta na vitrine: symbaofertas.netlify.app. Busque pelo nome do produto.\nPublicidade: posso receber comissão. Preço e disponibilidade sujeitos a alteração.\n#achadinhos #ofertas #shopee';
 await fs.mkdir('reel-preview',{recursive:true});
 const img=await req(o.image_url,{},'Imagem');
 if(!img.headers.get('content-type')?.startsWith('image/'))throw Error('Imagem invalida');
 const chunks=[];let size=0;for await(const c of img.body){size+=c.length;if(size>10000000)throw Error('Imagem grande demais');chunks.push(c)}
 const input='/tmp/symba-reel-'+randomUUID();
 await fs.writeFile(input,Buffer.concat(chunks));
 const output='reel-preview/symba-reel.mp4';
 try{
 const result=spawnSync('python3',[v2?'cloud/reel-art-v2.py':'cloud/reel-art.py',input,JSON.stringify({title,price}),output],{timeout:180000,stdio:'inherit'});
 if(result.status!==0)throw Error('Falha ao renderizar Reel');
 }finally{await fs.unlink(input)}
 await fs.writeFile('reel-preview/legenda.txt',caption+'\n');
 if(tiktok)await fs.writeFile('reel-preview/tiktok-offer.json',JSON.stringify({external_id:String(o.external_id),title,price}));
 if(!real){console.log('Previa gerada. Nenhuma publicacao enviada.');return}
 const id=required('INSTAGRAM_USER_ID'), token=required('INSTAGRAM_ACCESS_TOKEN');
 if(id!=='17841427934480357')throw Error('ID Instagram inesperado');
 async function api(path,params){
 const r=await req('https://graph.facebook.com/v26.0/'+path,{method:params?'POST':'GET',headers:{Authorization:'Bearer '+token,...(params?{'Content-Type':'application/x-www-form-urlencoded'}:{})},body:params?new URLSearchParams(params):undefined},'Instagram Reel');return r.json();
 }
 const account=await api(id+'?fields=id,username');
 if(String(account.id)!==id||account.username?.toLowerCase()!=='symbagifts')throw Error('Conta Instagram inesperada');
 if(!await db('rpc/symba_reserve_reel','POST',{p_external_id:o.external_id})){console.log('Limite diario ou duplicidade');return}
 const filter='symba_publications?'+query({channel:'eq.instagram_reel',source:'eq.shopee',external_id:'eq.'+o.external_id});
 let uncertain=false;
 const path='symba-reels/'+randomUUID()+'.mp4';
 try{
 const body=await fs.readFile(output);
 if(body.length>15000000)throw Error('Video grande demais');
 await req(new URL('/storage/v1/object/'+path,base),{method:'POST',headers:{...headers,'Content-Type':'video/mp4','x-upsert':'false'},body},'Storage Reel');
 const video_url=new URL('/storage/v1/object/public/'+path,base).href;
 const container=await api(id+'/media',{media_type:'REELS',video_url,caption,share_to_feed:'true'});
 if(!/^\d+$/.test(String(container.id)))throw Error('Container sem ID');
 let ready=false;
 for(let i=0;i<36;i++){const s=await api(container.id+'?fields=status_code');if(s.status_code==='FINISHED'){ready=true;break}if(['ERROR','EXPIRED','PUBLISHED'].includes(s.status_code))throw Error('Container '+s.status_code);await new Promise(r=>setTimeout(r,5000))}
 if(!ready)throw Error('Container nao ficou pronto');
 await db(filter,'PATCH',{status:'uncertain'});uncertain=true;
 const post=await api(id+'/media_publish',{creation_id:String(container.id)});
 if(!/^\d+$/.test(String(post.id)))throw Error('Reel sem ID');
 await db(filter,'PATCH',{status:'published',remote_id:String(post.id)});
 console.log('Instagram Reel publicado: '+post.id);
 }catch(e){if(!uncertain)await db(filter,'PATCH',{status:'failed'});throw e}
 finally{try{await req(new URL('/storage/v1/object/symba-reels',base),{method:'DELETE',headers:{...headers,'Content-Type':'application/json'},body:JSON.stringify({prefixes:[path.split('/')[1]]})},'Limpeza Storage')}catch{console.warn('Nao foi possivel limpar o video temporario')}}
}
run().catch(e=>{console.error(e.message);process.exitCode=1});
