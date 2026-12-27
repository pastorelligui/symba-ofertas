import {randomUUID} from 'node:crypto';
import {createCreativeCaptioner,standardSocialCaption as caption} from './creative-caption.mjs';
import {getApprovedML,asPublication,preferMercadoLivre,eligibleML} from './ml-approved.mjs';
import {artHeadline,renderOfferArt} from './offer-art.mjs';
const creativeCaption=createCreativeCaptioner();
const env=process.env;
const required=k=>{if(!env[k])throw Error('Secret ausente: '+k);return env[k]};
const base=new URL(required('SUPABASE_URL'));
if(base.protocol!=='https:'||!base.hostname.endsWith('.supabase.co')||base.username||base.password)throw Error('Supabase URL invalida');
const key=required('SUPABASE_SERVICE_ROLE_KEY');
const headers={apikey:key,...(key.startsWith('sb_secret_')?{}:{Authorization:'Bearer '+key})};
async function request(url,options={},label='API'){
 let r;try{r=await fetch(url,{...options,redirect:'error',signal:AbortSignal.timeout(30000)})}catch{throw Error(label+' falha de conexao')}
 if(!r.ok){let code='';try{const j=await r.json();if(Number.isInteger(j.error?.code))code=' codigo '+j.error.code}catch{}throw Error(label+' HTTP '+r.status+code)}
 return r;
}
async function db(path,method='GET',body,extra={}){
 const r=await request(new URL('/rest/v1/'+path,base),{method,headers:{...headers,'Content-Type':'application/json',...extra},body:body===undefined?undefined:JSON.stringify(body)},'Supabase');
 return r.status===204?null:r.json();
}
function valid(o){
 let u,a;try{u=new URL(o.image_url);a=new URL(o.affiliate_url)}catch{return false}
 return o.source==='shopee'&&String(o.title||'').trim()&&u.protocol==='https:'&&!u.username&&!u.password&&/(^|\.)susercontent\.com$|(^|\.)shopee\.com\.br$|(^|\.)shopeemobile\.com$/i.test(u.hostname)&&a.protocol==='https:'&&a.hostname==='s.shopee.com.br'&&!a.username&&!a.password&&a.href.length<230&&Number(o.price)>0&&Number.isFinite(Number(o.price))&&Number(o.sales)>0&&o.score!=null&&Number.isFinite(Number(o.score))&&Date.parse(o.observed_at)>=Date.now()-86400000&&Date.parse(o.observed_at)<=Date.now()+60000;
}
async function art(o,story=false,headline=null){
 const r=await request(o.image_url,{},'Imagem');
 if(!r.headers.get('content-type')?.startsWith('image/'))throw Error('Imagem invalida');
 const chunks=[];let size=0;for await(const c of r.body){size+=c.length;if(size>10000000){throw Error('Imagem grande demais')}chunks.push(c)}
 const image=renderOfferArt(Buffer.concat(chunks),o,{story,headline});
 const path='symba-publications/'+randomUUID()+'.jpg';
 await request(new URL('/storage/v1/object/'+path,base),{method:'POST',headers:{...headers,'Content-Type':'image/jpeg','x-upsert':'false'},body:image},'Storage');
 return new URL('/storage/v1/object/public/'+path,base).href;
}
function api(channel,token){
 const host=channel==='facebook'?'https://graph.facebook.com/v27.0/':channel.startsWith('instagram')?'https://graph.facebook.com/v26.0/':'https://graph.threads.net/v1.0/';
 return async(path,params=null)=>{
 const r=await request(host+path,{method:params?'POST':'GET',headers:{Authorization:'Bearer '+token,...(params?{'Content-Type':'application/x-www-form-urlencoded'}:{})},body:params?new URLSearchParams(params):undefined},channel);
 return r.json();
 };
}
async function facebookAccount(){
 const id=required('FACEBOOK_PAGE_ID');
 if(id!=='101473678061664')throw Error('ID da pagina Facebook inesperado');
 const call=api('facebook',required('FACEBOOK_PAGE_ACCESS_TOKEN'));
 const account=await call('me?fields=id,name');
 if(String(account.id)!==id||account.name?.trim().toLowerCase()!=='symba gifts')throw Error('Token nao corresponde a pagina Symba Gifts');
 return {call,id};
}
async function publish(channel,o,mark){
 if(channel==='facebook'){
 const {call,id}=await facebookAccount();
 const url=await art(o);
 await mark('uncertain');
 const post=await call(id+'/photos',{url,caption:caption(o,channel),published:'true'});
 const remote=String(post.post_id||post.id||'');
 if(!/^\d+(?:_\d+)?$/.test(remote))throw Error('Facebook sem ID de publicacao');
 await mark('published',remote);
 console.log('facebook: publicado, ID '+remote);
 return;
 }
 const story=channel==='instagram_story', ig=channel.startsWith('instagram'), token=required(ig?'INSTAGRAM_ACCESS_TOKEN':'THREADS_ACCESS_TOKEN'), id=ig?required('INSTAGRAM_USER_ID'):'me';
 if(ig&&!/^\d+$/.test(id))throw Error('ID Instagram invalido');
 const call=api(channel,token);
 const account=await call(id+'?fields=id,username');
 if(account.username?.toLowerCase()!=='symbagifts'||(ig&&String(account.id)!==id))throw Error('Conta inesperada');
 let image_url,text;
 if(!story&&env.SYMBA_CREATIVE_ART_ENABLED==='true'){
  const standard=caption(o,channel);
  text=await creativeCaption(o,channel,standard);
  image_url=await art(o,story,artHeadline(channel,standard,text));
 }else{
  // Preserve the original sequence when the separate art flag is off.
  image_url=await art(o,story);
  text=story?undefined:await creativeCaption(o,channel,caption(o,channel));
 }
 const container=await call(id+(ig?'/media':'/threads'),ig?(story?{image_url,media_type:'STORIES'}:{image_url,caption:text}):{image_url,text,media_type:'IMAGE'});
 if(!/^\d+$/.test(String(container.id)))throw Error('Container sem ID');
 let ready=false;
 for(let i=0;i<18;i++){
 const result=await call(container.id+'?fields='+ (ig?'status_code':'status'));
 const status=ig?result.status_code:result.status;
 if(status==='FINISHED'){ready=true;break}
 if(['ERROR','EXPIRED','PUBLISHED'].includes(status))throw Error('Container '+status);
 await new Promise(r=>setTimeout(r,5000));
 }
 if(!ready)throw Error('Container nao ficou pronto');
 if(o.source==='mercadolivre'&&!eligibleML(o,'threads'))throw Error('Oferta ML expirou antes da publicação');
 await mark('uncertain');
 const post=await call(id+(ig?'/media_publish':'/threads_publish'),{creation_id:String(container.id)});
 if(!/^\d+$/.test(String(post.id)))throw Error('Publicacao sem ID');
 await mark('published',String(post.id));
 console.log(channel+': publicado, ID '+post.id);
}
// Same per-channel history for the existing publisher and read-only preview.
async function readSeen(channel){
 const seen=new Set();
 for(let offset=0;;offset+=1000){
  const records=await db('symba_publications?'+new URLSearchParams({channel:'eq.'+channel,select:'external_id',source:'eq.shopee',order:'external_id.asc',limit:'1000',offset:String(offset)}));
  for(const row of records)seen.add(row.external_id);
  if(records.length<1000)break;
 }
 return seen;
}
async function run(){
 if(env.SYMBA_FACEBOOK_CHECK==='true'){await facebookAccount();console.log('Facebook: pagina Symba Gifts confirmada. Nenhuma publicacao enviada.');return}
 const q=new URLSearchParams({source:'eq.shopee',select:'*',observed_at:'gte.'+new Date(Date.now()-86400000).toISOString(),order:'score.desc.nullslast,sales.desc.nullslast',limit:'1000'});
 const offers=(await db('symba_offers?'+q)).filter(valid);
 console.log('Ofertas elegiveis: '+offers.length);
 // Explicit preview always returns before any reservation, even if the
 // real-publication flag is also set by mistake. Existing SIMULAR stays cheap.
 if(env.SYMBA_SELECTION_PREVIEW==='true'){
  const {previewFeedSelection,createLivePriceGuard}=await import('./publish-selection.mjs');
  const result=await previewFeedSelection({offers,readSeen,guard:createLivePriceGuard()});
  console.log(result.summary);
  if(env.GITHUB_STEP_SUMMARY){
   const {appendFileSync}=await import('node:fs');
   appendFileSync(env.GITHUB_STEP_SUMMARY,'## Seleção de feeds (somente leitura)\n\n'+result.summary.split('\n').map(line=>'- '+line).join('\n')+'\n');
  }
  return;
 }
 if(env.SYMBA_REAL_PUBLISH!=='true'){console.log('Simulacao: nenhuma publicacao enviada.');return}
 const useV2=env.SYMBA_RANKING_V2_ENABLED==='true';
 const validatePrice=env.SYMBA_PRICE_VALIDATION_ENABLED==='true';
 let feedSelector,priceGuard;
 let errors=0;
 // Pausa temporaria solicitada: token Facebook precisa ser renovado.
 const facebookPaused=true;
 if(facebookPaused&&env.SYMBA_FACEBOOK_ONLY==='true'){console.log('Facebook: publicacoes temporariamente pausadas.');return}
 const channels=env.SYMBA_FACEBOOK_ONLY==='true'?['facebook']:env.SYMBA_STORY_ONLY==='true'?['instagram_story']:['threads','instagram',...(env.SYMBA_STORIES_ENABLED==='true'?['instagram_story']:[]),...(!facebookPaused&&env.SYMBA_FACEBOOK_ENABLED==='true'?['facebook']:[])];
 if(facebookPaused)console.log('Facebook: publicacoes temporariamente pausadas.');
 for(const channel of channels){
 try{
 const seen=await readSeen(channel);
 let candidates=offers;
 if(channel==='instagram_story'){
 const recent=await db('symba_publications?'+new URLSearchParams({channel:'eq.threads',source:'eq.shopee',status:'eq.published',created_at:'gte.'+new Date(Date.now()-86400000).toISOString(),select:'external_id',order:'created_at.desc',limit:'24'}));
 const byId=new Map(offers.map(o=>[o.external_id,o]));
 candidates=recent.map(r=>byId.get(r.external_id)).filter(Boolean);
 }
 let o;
 if(channel==='threads'&&env.SYMBA_ML_THREADS_ENABLED==='true'&&preferMercadoLivre()){
  try{
   const ml=await getApprovedML(db,'threads');
   if(ml.length)o=asPublication(ml[0]);
  }catch(e){console.log('Não foi possível consultar fila ML. Mantendo Shopee.');}
 }
 // Do not consult Shopee if the normal ML preference already chose an offer.
 // Stories, Facebook and all other workflows keep their existing selection.
 if(!o&&['threads','instagram'].includes(channel)&&(useV2||validatePrice)){
  feedSelector??=await import('./publish-selection.mjs');
  if(validatePrice)priceGuard??=feedSelector.createLivePriceGuard();
  const selection=await feedSelector.selectShopeeFeed({offers:candidates,seen,channel,useV2,validatePrice,guard:priceGuard});
  console.log(feedSelector.selectionSummary(selection));
  o=selection.offer;
  if(!o){
   console.log(channel+': nenhuma seleção Shopee após avaliação; sem reserva.');
   if(selection.attempts.some(a=>a.status==='api_indisponivel'))errors++;
   continue;
  }
 }else o??=candidates.find(x=>!seen.has(x.external_id));
 if(!o){console.log(channel+': sem oferta nova elegivel');continue}
 if(!await db('rpc/symba_reserve_publication','POST',{p_channel:channel,p_source:o.source,p_external_id:o.external_id})){console.log(channel+': limite, horario ou duplicidade');continue}
 let uncertain=false;
 const mark=async(status,remote_id=null)=>{
 if(status==='uncertain')uncertain=true;
 await db('symba_publications?'+new URLSearchParams({channel:'eq.'+channel,source:'eq.'+o.source,external_id:'eq.'+o.external_id}),'PATCH',{status,remote_id},{Prefer:'return=minimal'});
 };
 try{await publish(channel,o,mark)}catch(e){if(!uncertain)await mark('failed');throw e}
 }catch(e){errors++;console.error(channel+': '+e.message)}
 }
 if(errors)process.exitCode=1;
}
run().catch(e=>{console.error(e.message);process.exitCode=1});

