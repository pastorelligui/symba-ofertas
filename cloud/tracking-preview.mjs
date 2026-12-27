// Symba Tracking: read-only Meta insights + existing storefront click counts.
// No redirects, visits to reported URLs, link rewrites, publication or DB writes.
import fs from 'node:fs';
import {pathToFileURL} from 'node:url';
import {setTimeout as sleep} from 'node:timers/promises';
import {reportWindow,readClient,readAll,aggregateClicks} from './learning-preview.mjs';

const HOURS=3600000, MIN_AGE_HOURS=48, DELAY=300, MAX_CLICK_PAGES=6, MAX_CLICK_LINKS=5000;
const VITRINE='https://symbaofertas.netlify.app/';
const FEEDS=['instagram','threads'];
const METRICS={
 instagram:['views','reach','likes','comments','saved','shares','profile_visits'],
 threads:['views','likes','replies','reposts','quotes','shares'],
};
const LABELS={instagram:'Instagram',threads:'Threads',views:'Visualizações',reach:'Alcance estimado',likes:'Curtidas',comments:'Comentários',saved:'Salvamentos',shares:'Compartilhamentos',profile_visits:'Visitas ao perfil',replies:'Respostas',reposts:'Republicações',quotes:'Citações',bio_link_clicks:'Toques no link da bio'};
const LINK_TYPES={shopee:'Domínio Shopee afiliados',mercadolivre:'Domínio Mercado Livre',vitrine:'Vitrine Symba',other:'Outros destinos',invalid:'Endereço não reconhecido'};
const safeId=v=>typeof v==='string'&&/^[1-9]\d{0,30}$/.test(v)&&v===v.trim();
const productId=v=>typeof v==='string'&&v.split(':').length===2&&v.split(':').every(safeId);
const textOk=v=>typeof v==='string'&&v.trim()!==''&&v.length<=2000;
const count=v=>{
 if(typeof v!=='number'&&!(typeof v==='string'&&/^\d+$/.test(v)))return null;
 const n=Number(v);return Number.isSafeInteger(n)&&n>=0?n:null;
};
const add=(a,b)=>{const n=a+b;if(!Number.isSafeInteger(n))throw new TrackingError('invalid_data');return n;};
const pair=(...a)=>a.every(textOk)?JSON.stringify(a):null;
const epoch=d=>Math.floor(Date.parse(d)/1000);
const iso=ms=>new Date(ms).toISOString();
class TrackingError extends Error{constructor(code){super(code);this.code=code;}}
const allowedCode=e=>{
 const code=e?.code;
 return typeof code==='string'&&/^(?:http_(?:[1-5]\d\d|unknown)|graph_\d{1,9}|transport|invalid_response|invalid_data|safe_limit|duplicate_or_invalid_key|credentials|account_mismatch|unexpected|paginated|pagination_invalid|pagination_window|pagination_loop|duplicate_link)$/.test(code)?code:'invalid_data';
};
const systemic=code=>/^http_5\d\d$/.test(code)||['transport','credentials','account_mismatch','http_401','http_403','http_429','graph_10','graph_190','graph_200','graph_4','graph_17','graph_32','graph_613'].includes(code);
async function readDataset(load,process){
 try{const rows=await load();return {state:'ok',rows:rows.length,...process(rows)};}
 catch(e){return {state:'indisponivel',reason:allowedCode(e),rows:null};}
}

// Keep the same official hosts and API versions as the publisher; optional
// dedicated Instagram credential only for this diagnostic. Never fetch provider
// paging URLs (which may contain tokens), redirects, or shared link URLs.
const instagramCredential=env=>env.INSTAGRAM_INSIGHTS_ACCESS_TOKEN?{token:env.INSTAGRAM_INSIGHTS_ACCESS_TOKEN,source:'dedicado'}:
 env.INSTAGRAM_ACCESS_TOKEN?{token:env.INSTAGRAM_ACCESS_TOKEN,source:'publicador'}:{token:null,source:'ausente'};
function graphClient(channel,env,fetchImpl,sleepImpl){
 const instagram=channel==='instagram';
 const root=instagram?'https://graph.facebook.com/v26.0/':'https://graph.threads.net/v1.0/';
 const token=instagram?instagramCredential(env).token:env.THREADS_ACCESS_TOKEN;
 let requests=0;
 return {stats:()=>requests,get:async(path,params)=>{
  if(!token)throw new TrackingError('credentials');
  if(!/^(?:me|[1-9]\d{0,30})(?:\/(?:insights|threads_insights))?$/.test(path)||path!==path.trim())throw new TrackingError('invalid_data');
  const url=new URL(path,root);url.search=new URLSearchParams(params);
  if(requests)await sleepImpl(DELAY);
  requests++;
  let response;
  try{response=await fetchImpl(url,{method:'GET',headers:{Authorization:'Bearer '+token},redirect:'error',signal:AbortSignal.timeout(10000)});}
  catch{throw new TrackingError('transport');}
  let body;
  try{body=await response.json();}catch{if(response.ok)throw new TrackingError('invalid_response');}
  const code=body?.error?.code;
  if(!response.ok||body?.error){
   // Explicit HTTP throttling/auth status takes precedence; never copy raw errors.
   if([401,403,429].includes(response.status))throw new TrackingError('http_'+response.status);
   if(Number.isInteger(code)&&code>=0&&code<=999999999)throw new TrackingError('graph_'+code);
   if(!response.ok)throw new TrackingError(Number.isInteger(response.status)&&response.status>=100&&response.status<=599?'http_'+response.status:'http_unknown');
   throw new TrackingError('invalid_response');
  }
  if(!body||typeof body!=='object'||Array.isArray(body))throw new TrackingError('invalid_response');
  return body;
 }};
}
async function verifyAccount(channel,client,env){
 const id=channel==='instagram'?env.INSTAGRAM_USER_ID:'me';
 if(channel==='instagram'&&!safeId(id))throw new TrackingError('credentials');
 const account=await client.get(id,{fields:'id,username'});
 if(typeof account.username!=='string'||account.username.toLowerCase()!=='symbagifts'||!safeId(account.id)||
  (channel==='instagram'&&account.id!==id))throw new TrackingError('account_mismatch');
 return account.id;
}

function metricRows(payload){
 if(!Array.isArray(payload?.data))throw new TrackingError('invalid_response');
 if(payload.paging?.next)throw new TrackingError('paginated');
 const rows=new Map();
 for(const item of payload.data){
  if(!textOk(item?.name)||rows.has(item.name))throw new TrackingError('invalid_response');
  rows.set(item.name,item);
 }
 return rows;
}
function lifetimeValue(row){
 if(!row||row.period!=='lifetime')return null;
 const v=Array.isArray(row.values)&&row.values.length===1?count(row.values[0]?.value):null;
 const t=count(row.total_value?.value);
 if(v!==null&&t!==null&&v!==t)return null;
 // Do not sum timeseries or breakdowns into a lifetime scalar.
 if(Array.isArray(row.values)&&row.values.length>1)return null;
 return v??t;
}
export function parseMediaMetrics(payload,channel){
 const rows=metricRows(payload);
 const values=Object.fromEntries(METRICS[channel].map(m=>[m,lifetimeValue(rows.get(m))]));
 const available=Object.values(values).filter(v=>v!==null).length;
 return {state:available===METRICS[channel].length?'ok':available?'parcial':'sem_metricas',values};
}

// Instagram's media-specific profile_activity breakdown can explicitly expose
// BIO_LINK_CLICKED. Do not substitute profile_visits or total profile actions.
export function parseInstagramBio(payload){
 const row=metricRows(payload).get('profile_activity');
 if(!row||row.period!=='lifetime'||!Array.isArray(row.total_value?.breakdowns))return {state:'nao_retornado',value:null};
 const groups=row.total_value.breakdowns.filter(b=>Array.isArray(b?.dimension_keys)&&b.dimension_keys.length===1&&b.dimension_keys[0]==='action_type');
 if(groups.length!==1||!Array.isArray(groups[0].results))return {state:'nao_retornado',value:null};
 const matches=groups[0].results.filter(x=>Array.isArray(x?.dimension_values)&&x.dimension_values.length===1&&x.dimension_values[0]==='BIO_LINK_CLICKED');
 if(matches.length!==1)return {state:'nao_retornado',value:null};
 const value=count(matches[0].value);
 return value===null?{state:'nao_retornado',value:null}:{state:'ok',value};
}
function linkType(raw){
 let u;try{u=new URL(raw)}catch{return 'invalid';}
 if(u.protocol!=='https:'||u.username||u.password||u.port)return 'invalid';
 if(u.hostname==='s.shopee.com.br')return 'shopee';
 if(['meli.la','mercadolivre.com.br','www.mercadolivre.com.br','produto.mercadolivre.com.br','mercadolivre.com','www.mercadolivre.com'].includes(u.hostname))return 'mercadolivre';
 if(u.hostname==='symbaofertas.netlify.app')return 'vitrine';
 return 'other';
}
export function makeLinkIndex(rows){
 const map=new Map();
 for(const r of rows){
  if(!productId(r.external_id)||!textOk(r.title))throw new TrackingError('invalid_data');
  if(typeof r.affiliate_url!=='string'||linkType(r.affiliate_url)!=='shopee'||r.affiliate_url!==r.affiliate_url.trim())continue;
  if(!map.has(r.affiliate_url))map.set(r.affiliate_url,[]);
  map.get(r.affiliate_url).push({external_id:r.external_id,title:r.title});
 }
 return map;
}

// Account-level Threads clicks are link aggregates, not per-post metrics.
// Match only the exact original link in the existing catalog, without resolving,
// canonicalizing or modifying it. Never export provider URLs or link hashes.
export function parseThreadsClicks(payload,linkIndex){
 const row=metricRows(payload).get('clicks');
 if(!row||row.period!=='day'||!Array.isArray(row.link_total_values))return {state:'nao_retornado',total:null};
 if(!row.link_total_values.length)return {state:'sem_links_reportados',total:null};
 const buckets=Object.fromEntries(Object.keys(LINK_TYPES).map(k=>[k,{links:0,clicks:0}]));
 const matches={unique_clicks:0,ambiguous_clicks:0,unmatched_clicks:0,catalog_unavailable_clicks:0};
 const seen=new Set(),products=new Map();
 let total=0;
 for(const item of row.link_total_values){
  const raw=item?.link_url,value=count(item?.value);
  if(!textOk(raw)||value===null||seen.has(raw))throw new TrackingError('invalid_data');
  seen.add(raw);total=add(total,value);
  const type=linkType(raw),b=buckets[type];
  b.links++;b.clicks=add(b.clicks,value);
  if(type!=='shopee')continue;
  if(!linkIndex){matches.catalog_unavailable_clicks=add(matches.catalog_unavailable_clicks,value);continue;}
  const records=linkIndex.get(raw)||[];
  if(records.length!==1){
   const key=records.length?'ambiguous_clicks':'unmatched_clicks';
   matches[key]=add(matches[key],value);continue;
  }
  matches.unique_clicks=add(matches.unique_clicks,value);
  const record=records[0],id=record.external_id;
  const p=products.get(id)||{...record,clicks:0};p.clicks=add(p.clicks,value);products.set(id,p);
 }
 return {state:'ok',total,links:seen.size,by_destination:buckets,shopee_exact_match:matches,
  top_matched_products:[...products.values()].sort((a,b)=>b.clicks-a.clicks||a.external_id.localeCompare(b.external_id)).slice(0,20)};
}
// Graph exposes both cursor pagination and navigation between time windows.
// Inspect the next URL but never request it. Retain the exact requested time
// range and metric. Only a validated opaque "after" cursor may enter a new GET.
// A fully specified disjoint date window is navigation, not another page of
// this interval. A changed/overlapping or unverifiable interval is inconclusive.
function nextClickPage(payload,path,params){
 if(payload.paging!=null&&(typeof payload.paging!=='object'||Array.isArray(payload.paging)))throw new TrackingError('pagination_invalid');
 const raw=payload.paging?.next;
 if(raw===undefined||raw===null)return {kind:'complete'};
 if(typeof raw!=='string'||!raw.length||raw.length>16384||raw!==raw.trim())throw new TrackingError('pagination_invalid');
 let u;try{u=new URL(raw)}catch{throw new TrackingError('pagination_invalid');}
 if(u.protocol!=='https:'||!['graph.threads.net','graph.threads.com'].includes(u.hostname)||u.port||u.username||u.password||u.hash||
  !['/v1.0/'+path,'/'+path].includes(u.pathname))throw new TrackingError('pagination_invalid');
 const p=u.searchParams;
 for(const key of ['metric','since','until','after','before','offset'])if(p.getAll(key).length>1)throw new TrackingError('pagination_invalid');
 if((p.has('metric')&&p.get('metric')!==params.metric)||p.has('before')||p.has('offset'))throw new TrackingError('pagination_invalid');
 const start=Number(params.since),end=Number(params.until);
 // Graph documents Unix seconds for time pagination. Other representations
 // are not silently normalized to a different reporting timezone.
 function bound(key){
  if(!p.has(key))return null;
  const value=p.get(key);
  if(!/^\d{1,12}$/.test(value)||!Number.isSafeInteger(Number(value)))throw new TrackingError('pagination_window');
  return Number(value);
 }
 const since=bound('since'),until=bound('until');
 const cursor=p.get('after'),metadata=payload.paging?.cursors?.after;
 if(p.has('after')){
  if(typeof cursor!=='string'||!cursor.length||cursor.length>4096||cursor!==cursor.trim()||/[\x00-\x1f\x7f]/.test(cursor)||
   (metadata!==undefined&&metadata!==cursor))throw new TrackingError('pagination_invalid');
  if((since!==null&&since!==start)||(until!==null&&until!==end))throw new TrackingError('pagination_window');
  return {kind:'cursor',after:cursor};
 }
 if(since!==null&&until!==null&&since<until&&(until<=start||since>=end))return {kind:'adjacent_window'};
 throw new TrackingError('pagination_window');
}

// Only account click aggregates may be paginated. Gather complete distinct
// URLs in memory and aggregate once. A duplicate URL on any page may be a
// repeated total, not another event: fail rather than inflate clicks.
async function collectThreadsClicks(client,accountId,window,linkIndex){
 const path=accountId+'/threads_insights',params={metric:'clicks',since:String(epoch(window.start_at)),until:String(epoch(window.end_at))};
 const pagination={pages_read:0,termination:'incomplete',cursor_pages:0};
 const cursors=new Set(),links=new Set(),items=[];
 let rowFound=false,after;
 try{
  for(let page=0;page<MAX_CLICK_PAGES;page++){
   const body=await client.get(path,{...params,...(after?{after}:{})});
   // Validate each page independently but let the collector inspect pagination.
   const {paging,...content}=body;
   const rows=metricRows(content),row=rows.get('clicks');
   if(rows.size>(row?1:0))throw new TrackingError('invalid_response');
   pagination.pages_read++;
   if(row){
    if(row.period!=='day'||!Array.isArray(row.link_total_values))throw new TrackingError('invalid_response');
    rowFound=true;
    for(const item of row.link_total_values){
     if(!textOk(item?.link_url)||count(item?.value)===null)throw new TrackingError('invalid_data');
     if(links.has(item.link_url))throw new TrackingError('duplicate_link');
     if(links.size>=MAX_CLICK_LINKS)throw new TrackingError('safe_limit');
     links.add(item.link_url);items.push(item);
    }
   }
   const next=nextClickPage(body,path,params);
   if(next.kind!=='cursor'){
    // The next URL may point at a different time window; we already requested
    // this full range, so do not include any records from that other window.
    const parsed=parseThreadsClicks({data:rowFound?[{name:'clicks',period:'day',link_total_values:items}]:[]},linkIndex);
    pagination.termination=next.kind;
    return {...parsed,pagination};
   }
   if(cursors.has(next.after))throw new TrackingError('pagination_loop');
   if(page+1===MAX_CLICK_PAGES)throw new TrackingError('safe_limit');
   cursors.add(next.after);after=next.after;pagination.cursor_pages++;
  }
  throw new TrackingError('safe_limit');
 }catch(e){return {state:'indisponivel',reason:allowedCode(e),total:null,pagination};}
}
async function attempt(fn){
 try{return await fn();}catch(e){return {state:'indisponivel',reason:allowedCode(e)};}
}

export function selectMaturePosts(rows,window,now,limit){
 const groups=Object.fromEntries(FEEDS.map(c=>[c,{recorded:0,mature:0,too_recent:0,invalid_id:0,posts:[]}]));
 const seenRemote=new Set(),badRemote=new Set();
 for(const r of rows){
  const t=Date.parse(r.created_at);
  if(!FEEDS.includes(r.channel)||r.status!=='published'||!textOk(r.source)||!textOk(r.external_id)||
   !Number.isFinite(t)||t<Date.parse(window.start_at)||t>=Date.parse(window.end_at))throw new TrackingError('invalid_data');
  const g=groups[r.channel];g.recorded++;
  if(!safeId(r.remote_id)){g.invalid_id++;continue;}
  const key=pair(r.channel,r.remote_id);
  if(seenRemote.has(key))badRemote.add(key);
  seenRemote.add(key);
  if(now-t<MIN_AGE_HOURS*HOURS){g.too_recent++;continue;}
  g.posts.push({...r,age_hours:Math.floor((now-t)/HOURS)});
 }
 for(const channel of FEEDS){
  const g=groups[channel];
  // A duplicated remote ID cannot be safely attributed to distinct local posts.
  const eligible=g.posts.filter(r=>!badRemote.has(pair(r.channel,r.remote_id)));
  g.invalid_id+=g.posts.length-eligible.length;
  g.mature=eligible.length;
  g.posts=eligible.sort((a,b)=>Date.parse(b.created_at)-Date.parse(a.created_at)||a.external_id.localeCompare(b.external_id)).slice(0,limit);
 }
 return groups;
}
const unqueried=reason=>({state:'nao_consultado',reason});
async function collectChannel({channel,selected,window,env,fetchImpl,sleepImpl,linkIndex}){
 const client=graphClient(channel,env,fetchImpl,sleepImpl);
 const result={channel,...(channel==='instagram'?{credential_source:instagramCredential(env).source}:{}),account:{state:'indisponivel'},sample:selected?{
  recorded:selected.recorded,mature:selected.mature,too_recent:selected.too_recent,invalid_id:selected.invalid_id,selected:selected.posts.length,attempted:0,
 }:null,media_stop:null,bio_stop:null,posts:[],account_clicks:channel==='threads'?unqueried('account_not_verified'):null};
 let accountId;
 try{accountId=await verifyAccount(channel,client,env);result.account={state:'ok'};}
 catch(e){result.account={state:'indisponivel',reason:allowedCode(e)};return {...result,requests:client.stats(),summary:mediaSummary(channel,result.posts)};}
 if(channel==='threads'){
  result.account_clicks=await collectThreadsClicks(client,accountId,window,linkIndex);
  if(result.account_clicks.state==='indisponivel'&&systemic(result.account_clicks.reason))result.media_stop=result.account_clicks.reason;
 }
 for(const r of selected?.posts||[]){
  const post={source:r.source,external_id:r.external_id,created_at:r.created_at,age_hours:r.age_hours,
   media:unqueried(result.media_stop||'not_requested'),bio_link_clicks:channel==='instagram'?unqueried('not_requested'):null};
  if(result.media_stop){result.posts.push(post);continue;}
  result.sample.attempted++;
  post.media=await attempt(async()=>parseMediaMetrics(await client.get(r.remote_id+'/insights',{metric:METRICS[channel].join(',')}),channel));
  if(post.media.state==='indisponivel'){
   result.media_stop=post.media.reason;result.posts.push(post);continue;
  }
  if(channel==='instagram'&&!result.bio_stop){
   post.bio_link_clicks=await attempt(async()=>parseInstagramBio(await client.get(r.remote_id+'/insights',{metric:'profile_activity',breakdown:'action_type'})));
   if(post.bio_link_clicks.state==='indisponivel'){
    result.bio_stop=post.bio_link_clicks.reason;
    if(systemic(result.bio_stop))result.media_stop=result.bio_stop;
   }
  }else if(channel==='instagram')post.bio_link_clicks=unqueried(result.bio_stop);
  result.posts.push(post);
 }
 return {...result,requests:client.stats(),summary:mediaSummary(channel,result.posts)};
}
function mediaSummary(channel,posts){
 const names=[...METRICS[channel],...(channel==='instagram'?['bio_link_clicks']:[])];
 return Object.fromEntries(names.map(name=>{
  const values=posts.map(p=>name==='bio_link_clicks'?p.bio_link_clicks?.value:p.media?.values?.[name]).filter(v=>v!==null&&v!==undefined);
  return [name,{reported_posts:values.length,total:values.length?values.reduce(add,0):null}];
 }));
}

export async function buildTrackingReport({env=process.env,fetchImpl=globalThis.fetch,now=Date.now(),sleepImpl=sleep}={}){
 const days=Number(env.SYMBA_TRACKING_DAYS??7),limit=Number(env.SYMBA_TRACKING_SAMPLE??5);
 if(![7,30].includes(days)||![5,10].includes(limit))throw Error('Selecione 7/30 dias e 5/10 posts por canal.');
 const window=reportWindow(now,days),read=readClient(env,fetchImpl);
 const [catalog,publications,vitrine]=await Promise.all([
  readDataset(()=>readAll(read,'symba_offers',[['source','eq.shopee'],['select','external_id,title,affiliate_url'],['order','external_id.asc']],r=>pair(r?.external_id)),rows=>({index:makeLinkIndex(rows)})),
  readDataset(()=>readAll(read,'symba_publications',[
   ['channel','in.(instagram,threads)'],['status','eq.published'],['select','channel,source,external_id,created_at,status,remote_id'],
   ['created_at','gte.'+window.start_at],['created_at','lt.'+window.end_at],['order','created_at.desc,channel.asc,source.asc,external_id.asc'],
  ],r=>pair(r?.channel,r?.source,r?.external_id)),rows=>({selected:selectMaturePosts(rows,window,now,limit)})),
  readDataset(()=>readAll(read,'symba_vitrine_clicks',[
   ['source','eq.shopee'],['select','day,source,external_id,channel,clicks'],
   ['day','gte.'+window.start_day],['day','lt.'+window.end_day],['order','day.asc,source.asc,external_id.asc,channel.asc'],
  ],r=>pair(r?.day,r?.source,r?.external_id,r?.channel)),rows=>{
   const c=aggregateClicks(rows,null,window);return {total_clicks:c.total_clicks,by_channel:c.by_channel,clicked_products:c.clicked_products};
  }),
 ]);
 const channels={};
 // Sequential, bounded calls. At most 2 account checks + 6 Threads clicks
 // pages + 10 Threads posts + 20 Instagram post/breakdown calls = 38 GETs.
 for(const channel of FEEDS)channels[channel]=await collectChannel({channel,selected:publications.selected?.[channel],window,env,fetchImpl,sleepImpl,linkIndex:catalog.index});
 return {version:'symba-tracking-preview-v2',mode:'somente_leitura',generated_at:iso(now),window,sample_limit_per_channel:limit,min_age_hours:MIN_AGE_HOURS,
  catalog:{state:catalog.state,rows:catalog.rows,...(catalog.reason?{reason:catalog.reason}:{})},
  publications:{state:publications.state,rows:publications.rows,...(publications.reason?{reason:publications.reason}:{})},
  vitrine,channels,limitations:[
   'Threads: cliques por URL compartilhada na conta (intervalo solicitado); abrangem links além dos posts amostrados e não são usuários únicos ou compras. Não seguimos links. Classificação por domínio; correspondência Shopee só por igualdade exata com um único link do catálogo, não atribuição a um post.',
   'Instagram: BIO_LINK_CLICKED por post, quando retornado em profile_activity; não identifica o link de destino, produto comprado ou clique em link de afiliado. Não usamos visitas ao perfil como cliques.',
   'Insights dos posts são acumulados desde a publicação, com amostra dos posts recentes de pelo menos 48h (idade aproximada pelo registro de reserva). Não representam o total de eventos no período; não generalize a amostra. Soma de alcance não é alcance único da conta.',
   'Meta pode atrasar ou omitir métricas, e o token de publicação pode não ter permissões de insights. Métricas ausentes não equivalem a zero. Threads: até 6 páginas de cliques por cursor na mesma janela; navegação para janela disjunta é ignorada. Respostas incompletas, sobrepostas ou duplicadas não geram totais. Sem retentativas ou requisições às URLs de paginação.',
   'Cliques da vitrine são eventos aproximados por UTM/referrer, não cliques diretos nos links das redes, nem usuários únicos. Não somar cliques da vitrine, Threads e bio: pode haver sobreposição.',
   'Sem atribuição a compras, CTR, treinamento, mudança de links, Supabase ou publicação. Nenhuma oferta foi aberta ou clicada pelo diagnóstico.',
  ],
  vitrine_links:Object.fromEntries(['instagram','threads','facebook','whatsapp'].map(c=>[c,VITRINE+'?utm_source='+c]))};
}

const safe=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fmt=n=>Number.isSafeInteger(n)?n.toLocaleString('pt-BR'):'—';
const state=r=>r.state+(r.reason?' ('+r.reason+')':'');
const metricLine=(m,metric)=>LABELS[metric]+': '+fmt(m.total)+' em '+fmt(m.reported_posts)+' posts com métrica';
export function trackingSummary(r){
 const lines=['Período solicitado: '+r.window.start_day+' a '+r.window.last_day+' (dias completos, Brasília). Somente leitura.',
  'Histórico de publicações: '+(r.publications.state==='ok'?fmt(r.publications.rows)+' registros de feeds publicados':state(r.publications))+'.',
  'Vitrine: '+(r.vitrine.state==='ok'?fmt(r.vitrine.total_clicks)+' cliques registrados':state(r.vitrine))+'.'];
 for(const channel of FEEDS){
  const c=r.channels[channel],s=c.sample;
  lines.push(LABELS[channel]+': conta '+state(c.account)+(s?'; '+s.selected+' posts selecionados de '+s.mature+' maduros; '+s.attempted+' consultados':' ; histórico indisponível')+'; '+c.requests+' chamadas Meta.');
  lines.push('  '+metricLine(c.summary.views,'views'));
  if(channel==='instagram'){
   lines.push('  Credencial para insights: '+c.credential_source+'.');
   lines.push('  '+metricLine(c.summary.bio_link_clicks,'bio_link_clicks'));
   const reasons=[c.account.reason,c.media_stop,c.bio_stop];
   if(reasons.some(x=>['graph_10','graph_200','http_403'].includes(x)))lines.push('  Verifique permissões Instagram de insights e acesso à conta; use INSTAGRAM_INSIGHTS_ACCESS_TOKEN separado. Não substitua o token do publicador.');
  }
  if(channel==='threads'){
   const x=c.account_clicks;
   lines.push('  Cliques em URLs compartilhadas (conta Threads): '+(x.state==='ok'?fmt(x.total)+' em '+fmt(x.links)+' URLs; '+fmt(x.by_destination.shopee.clicks)+' para domínio Shopee; '+fmt(x.shopee_exact_match.unique_clicks)+' associados a único link do catálogo':state(x))+'.');
   if(x.pagination)lines.push('  Páginas de cliques lidas: '+fmt(x.pagination.pages_read)+'; continuação: '+x.pagination.termination+'.');
  }
  if(c.media_stop||c.bio_stop)lines.push('  Consulta interrompida: '+[c.media_stop,c.bio_stop].filter(Boolean).join(' / ')+'.');
 }
 lines.push('Não somar canais como conversões; sem alterações no banco, ranking, links ou publicações.');
 return lines.join('\n');
}
function table(headers,rows){
 return rows.length?'<div class="scroll"><table><thead><tr>'+headers.map(v=>'<th>'+safe(v)+'</th>').join('')+'</tr></thead><tbody>'+
 rows.map(row=>'<tr>'+row.map(v=>'<td>'+safe(v)+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>':'<p>Sem dados para exibir.</p>';
}
export function renderTrackingHTML(r){
 const channels=FEEDS.map(channel=>{
  const c=r.channels[channel],names=Object.keys(c.summary);
  return '<section><h2>'+safe(LABELS[channel])+' · amostra de posts</h2><p>Conta: '+safe(state(c.account))+' · consultas '+safe(c.requests)+' · posts amostrados '+safe(c.sample?.selected??'—')+'. Métricas acumuladas por post, sem extrapolação.</p>'+
   table(['Métrica','Soma na amostra','Posts com valor'],names.map(n=>[LABELS[n],fmt(c.summary[n].total),fmt(c.summary[n].reported_posts)]))+
   table(['Fonte','ID produto','Idade (h)','Estado das métricas',...names.map(n=>LABELS[n])],c.posts.map(p=>[p.source,p.external_id,p.age_hours,state(p.media),...names.map(n=>n==='bio_link_clicks'?fmt(p.bio_link_clicks?.value):fmt(p.media.values?.[n]))]))+'</section>';
 }).join('');
 const x=r.channels.threads.account_clicks;
 const clicks='<section><h2>Threads · cliques da conta por destino</h2><p>'+safe(state(x))+' · '+safe(fmt(x.total))+' cliques reportados. Não identificamos a publicação de origem.</p>'+
  table(['Destino por domínio','URLs distintas','Cliques'],Object.entries(x.by_destination||{}).map(([k,v])=>[LINK_TYPES[k],fmt(v.links),fmt(v.clicks)]))+
  '<h3>Shopee · correspondência dos cliques com catálogo atual</h3>'+table(['Situação','Cliques'],Object.entries(x.shopee_exact_match||{}).map(([k,v])=>[({unique_clicks:'Link exato e único',ambiguous_clicks:'Link compartilhado por mais de um produto',unmatched_clicks:'Link não encontrado',catalog_unavailable_clicks:'Catálogo indisponível'})[k],fmt(v)]))+'<h3>Top 20 produtos com uma correspondência exata de link</h3>'+table(['Produto','ID loja:item','Cliques'],(x.top_matched_products||[]).map(p=>[p.title,p.external_id,fmt(p.clicks)]))+'</section>';
 const vitrine='<section><h2>Vitrine · cliques existentes</h2><p>'+safe(state(r.vitrine))+' · '+safe(fmt(r.vitrine.total_clicks))+' cliques registrados.</p>'+table(['Origem informada','Cliques'],(r.vitrine.by_channel||[]).map(c=>[c.channel,fmt(c.clicks)]))+
  '<h3>Links da própria vitrine para conferir nas bios ou grupos</h3><p>UTM somente no endereço da vitrine, nunca no link afiliado. Nenhuma alteração é feita automaticamente.</p>'+table(['Canal','Endereço'],Object.entries(r.vitrine_links).map(([k,v])=>[k,v]))+'</section>';
 return '<!doctype html><html lang="pt-BR"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Symba Tracking</title><style>body{margin:0;background:#f5f4f0;color:#252525;font:15px system-ui,sans-serif;padding:24px}main{max-width:1300px;margin:auto}section{background:white;border:1px solid #e2e0db;border-radius:12px;padding:18px;margin:16px 0}.tag{background:#ffe098;border-radius:9px;padding:8px 12px;font-weight:650;display:inline-block}.scroll{overflow:auto}table{border-collapse:collapse;width:100%;min-width:460px;margin-top:12px}th,td{text-align:left;vertical-align:top;padding:10px 8px;border-bottom:1px solid #e5e3dd;overflow-wrap:anywhere}th{background:#ffe098;font-size:13px}li{margin:6px 0}h2{font-size:20px}</style><main><h1>Symba Tracking — interesse e cliques</h1><span class="tag">Somente leitura · nenhuma publicação</span>'+
 trackingSummary(r).split('\n').map(l=>'<p>'+safe(l)+'</p>').join('')+clicks+channels+vitrine+'<section><h2>Limites</h2><ul>'+r.limitations.map(l=>'<li>'+safe(l)+'</li>').join('')+'</ul></section></main></html>';
}
async function run(){
 const r=await buildTrackingReport();
 fs.mkdirSync('tracking-preview',{recursive:true});
 fs.writeFileSync('tracking-preview/index.html',renderTrackingHTML(r));
 fs.writeFileSync('tracking-preview/tracking.json',JSON.stringify(r,null,2));
 const summary=trackingSummary(r);console.log(summary);
 if(process.env.GITHUB_STEP_SUMMARY)fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY,'## Symba Tracking (somente leitura)\n\n'+summary.split('\n').map(l=>'- '+l).join('\n')+'\n');
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)run().catch(e=>{console.error(e.message);process.exitCode=1;});
