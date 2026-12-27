// Symba Intelligence: a read-only evidence diagnostic. It never trains or
// changes the ranking, calls Shopee/Meta, writes to Supabase, or publishes.
import fs from 'node:fs';
import {pathToFileURL} from 'node:url';
import {classifyOffer,GROUP_NAMES} from './ranking-v2.mjs';

const TZ='America/Sao_Paulo', DAY=86400000, PAGE=500, MAX_PAGES=45, MAX_ROWS=20000;
const STATUSES=['reserved','published','failed','uncertain'];
const SALES_STATUSES=['UNPAID','PENDING','COMPLETED','CANCELLED'];
const TABLES=new Set(['symba_offers','symba_vitrine_clicks','symba_publications','symba_shopee_sales_sync','symba_shopee_orders']);
const CLICK_CHANNELS=['instagram','threads','facebook','whatsapp','direct','other'];
const NICHES={...GROUP_NAMES,ambiguo:'Classificação ambígua',sem_catalogo:'Sem título no catálogo'};
const CHANNEL_NAMES={instagram:'Instagram',threads:'Threads',instagram_story:'Stories',facebook:'Facebook',whatsapp:'WhatsApp',direct:'Direto',other:'Outros',x:'X',tiktok:'TikTok',reels:'Reels'};
const positiveId=v=>typeof v==='string'&&v===v.trim()&&/^[1-9]\d{0,18}$/.test(v);
const pairId=v=>typeof v==='string'&&v.split(':').length===2&&v.split(':').every(positiveId);
const validText=v=>typeof v==='string'&&v.trim()!==''&&v.length<=1000;
const safeInt=(v,min=0)=>{
 if(typeof v!=='number'&&!(typeof v==='string'&&/^-?\d+$/.test(v)))throw Error('invalid_data');
 const n=Number(v);
 if(!Number.isSafeInteger(n)||n<min)throw Error('invalid_data');
 return n;
};
const add=(a,b)=>{const n=a+b;if(!Number.isSafeInteger(n))throw Error('invalid_data');return n;};
const dateValue=v=>{
 if(typeof v!=='string'||!Number.isFinite(Date.parse(v)))throw Error('invalid_data');
 return Date.parse(v);
};
const dayString=ms=>new Intl.DateTimeFormat('en-CA',{timeZone:TZ,year:'numeric',month:'2-digit',day:'2-digit'}).format(ms);
const shiftDay=(d,n)=>new Date(Date.parse(d+'T00:00:00Z')+n*DAY).toISOString().slice(0,10);
// Convert local civil midnight using the real timezone offset, not the runner's
// timezone. Work with completed days; exclude today's partial counts.
function localMidnight(day){
 const naive=Date.parse(day+'T00:00:00Z');
 const offset=ms=>{
  const part=new Intl.DateTimeFormat('en-US',{timeZone:TZ,timeZoneName:'longOffset'}).formatToParts(ms).find(p=>p.type==='timeZoneName')?.value;
  const m=/^GMT([+-])(\d{2}):(\d{2})$/.exec(part||'');
  if(part==='GMT')return 0;
  if(!m)throw Error('Fuso horário indisponível');
  return (m[1]==='-'?-1:1)*(Number(m[2])*60+Number(m[3]))*60000;
 };
 const first=naive-offset(naive);
 return new Date(naive-offset(first)).toISOString();
}
export function reportWindow(now=Date.now(),days=7){
 const n=Number(days);
 if(![7,30,90].includes(n))throw Error('Período inválido: escolha 7, 30 ou 90');
 const end_day=dayString(now),start_day=shiftDay(end_day,-n);
 return {days:n,start_day,end_day,last_day:shiftDay(end_day,-1),start_at:localMidnight(start_day),end_at:localMidnight(end_day),timezone:TZ};
}

class ReadError extends Error{constructor(code){super(code);this.code=code;}}
export function readClient(env,fetchImpl){
 let base;try{base=new URL(env.SUPABASE_URL)}catch{throw Error('SUPABASE_URL inválida');}
 if(base.protocol!=='https:'||!base.hostname.endsWith('.supabase.co')||base.username||base.password||base.port)throw Error('SUPABASE_URL inválida');
 const key=env.SUPABASE_SERVICE_ROLE_KEY;
 if(!key)throw Error('Secret Supabase ausente');
 const headers={apikey:key,...(key.startsWith('sb_secret_')?{}:{Authorization:'Bearer '+key})};
 return async(table,params)=>{
  if(!TABLES.has(table))throw Error('Tabela não permitida');
  const url=new URL('/rest/v1/'+table,base);
  url.search=new URLSearchParams(params);
  let response;try{response=await fetchImpl(url,{method:'GET',headers,redirect:'error',signal:AbortSignal.timeout(15000)});}
  catch{throw new ReadError('transport');}
  if(!response.ok){
   const n=response.status;
   throw new ReadError(Number.isInteger(n)&&n>=100&&n<=599?'http_'+n:'http_unknown');
  }
  let rows;try{rows=await response.json();}catch{throw new ReadError('invalid_response');}
  if(!Array.isArray(rows))throw new ReadError('invalid_response');
  return rows;
 };
}

// Continue until an empty page, even when the server has a lower row cap.
// Deterministic unique-key ordering plus duplicate detection protects against
// overlapping pages. Abort the dataset rather than present truncated totals.
export async function readAll(read,table,params,key,{pageSize=PAGE,maxPages=MAX_PAGES,maxRows=MAX_ROWS}={}){
 const rows=[],seen=new Set();
 for(let page=0;page<maxPages;page++){
  const batch=await read(table,[...params,['limit',String(pageSize)],['offset',String(rows.length)]]);
  if(!batch.length)return rows;
  if(batch.length>pageSize||rows.length+batch.length>maxRows)throw new ReadError('safe_limit');
  for(const row of batch){
   const id=key(row);
   if(!id||seen.has(id))throw new ReadError('duplicate_or_invalid_key');
   seen.add(id);rows.push(row);
  }
 }
 throw new ReadError('safe_limit');
}
const compound=(...parts)=>parts.every(validText)?JSON.stringify(parts):null;
const publicKey=r=>compound(r?.channel,r?.source,r?.external_id);
const clickKey=r=>compound(r?.day,r?.source,r?.external_id,r?.channel);
const catalogKey=r=>compound(r?.external_id);
const orderKey=r=>typeof r?.order_key==='string'&&/^[a-f0-9]{64}$/.test(r.order_key)?r.order_key:null;
function reason(e){
 const code=e instanceof ReadError?e.code:'invalid_data';
 return /^(?:http_(?:[1-5]\d\d|unknown)|transport|invalid_response|safe_limit|duplicate_or_invalid_key|invalid_data)$/.test(code)?code:'invalid_data';
}
async function dataset(load,aggregate){
 try{const rows=await load();return {state:'ok',rows:rows.length,...aggregate(rows)};}
 catch(e){return {state:'indisponivel',reason:reason(e),rows:null};}
}

function nicheOf(title){
 if(!validText(title))return 'sem_catalogo';
 const c=classifyOffer(title);
 return c.matches.length>1?'ambiguo':c.group;
}
const bucket=(map,key,init)=>{if(!map.has(key))map.set(key,init());return map.get(key);};
function catalogData(rows){
 const byId=new Map(),byItem=new Map();
 for(const r of rows){
  if(!pairId(r.external_id)||!validText(r.title))throw Error('invalid_data');
  const data={title:r.title,niche:nicheOf(r.title)};
  byId.set(r.external_id,data);
  const item=r.external_id.split(':')[1];
  bucket(byItem,item,()=>[]).push(r.external_id);
 }
 return {byId,byItem};
}
const catalogProduct=(catalog,id)=>catalog?.byId.get(id)??{title:'Produto '+id,niche:'sem_catalogo'};
const sorted=(rows,key)=>rows.sort((a,b)=>b[key]-a[key]||String(a.external_id??a.item_id??a.niche??a.channel??a.day).localeCompare(String(b.external_id??b.item_id??b.niche??b.channel??b.day)));
const inWindow=(value,window)=>value>=Date.parse(window.start_at)&&value<Date.parse(window.end_at);

export function aggregateClicks(rows,catalog,window){
 const channels=new Map(),niches=new Map(),products=new Map(),days=new Map();
 let total=0,classified=0;
 for(const r of rows){
  if(r.source!=='shopee'||!pairId(r.external_id)||!CLICK_CHANNELS.includes(r.channel)||
   !/^\d{4}-\d{2}-\d{2}$/.test(r.day)||r.day<window.start_day||r.day>=window.end_day)throw Error('invalid_data');
  const count=safeInt(r.clicks,1);if(count>100000)throw Error('invalid_data');
  const p=catalogProduct(catalog,r.external_id);
  total=add(total,count);
  if(p.niche!=='sem_catalogo'&&p.niche!=='outros'&&p.niche!=='ambiguo')classified=add(classified,count);
  for(const [map,key,init] of [
   [channels,r.channel,()=>({channel:r.channel,clicks:0})],
   [niches,p.niche,()=>({niche:p.niche,clicks:0})],
   [products,r.external_id,()=>({external_id:r.external_id,title:p.title,niche:p.niche,clicks:0})],
   [days,r.day,()=>({day:r.day,clicks:0})],
  ]){
   const slot=bucket(map,key,init);slot.clicks=add(slot.clicks,count);
  }
 }
 return {total_clicks:total,classified_clicks:classified,clicked_products:products.size,
  by_channel:sorted([...channels.values()],'clicks'),by_niche:sorted([...niches.values()],'clicks'),
  by_day:[...days.values()].sort((a,b)=>a.day.localeCompare(b.day)),top_products:sorted([...products.values()],'clicks').slice(0,20)};
}

export function aggregatePublications(rows,catalog,window){
 const groups=new Map(),niches=new Map(),statuses=Object.fromEntries(STATUSES.map(s=>[s,0]));
 let publishedShopee=0,classified=0;
 for(const r of rows){
  if(!validText(r.source)||!validText(r.channel)||!validText(r.external_id)||!STATUSES.includes(r.status)||
   !inWindow(dateValue(r.created_at),window))throw Error('invalid_data');
  const key=compound(r.source,r.channel);
  const slot=bucket(groups,key,()=>({source:r.source,channel:r.channel,reserved:0,published:0,failed:0,uncertain:0}));
  slot[r.status]=add(slot[r.status],1);statuses[r.status]=add(statuses[r.status],1);
  if(r.source==='shopee'&&r.status==='published'){
   if(!pairId(r.external_id))throw Error('invalid_data');
   publishedShopee++;
   const p=catalogProduct(catalog,r.external_id);
   const n=bucket(niches,p.niche,()=>({niche:p.niche,published:0}));n.published++;
   if(!['outros','ambiguo','sem_catalogo'].includes(p.niche))classified++;
  }
 }
 return {statuses,published_shopee:publishedShopee,classified_shopee:classified,by_source_channel:[...groups.values()].sort((a,b)=>a.source.localeCompare(b.source)||a.channel.localeCompare(b.channel)),
  by_niche:sorted([...niches.values()],'published')};
}

// The conversion report has an item_id but not shop_id or source channel.
// Report its own title/niche; any catalog match is a hint, never attribution.
function salesCoverage(sync,window,now){
 const start=dateValue(sync.range_start),end=dateValue(sync.range_end),synced=dateValue(sync.synced_at);
 const imported=safeInt(sync.imported_orders);
 if(start>=end||end>synced+300000||synced>now+300000)throw Error('invalid_data');
 const ws=Date.parse(window.start_at),we=Date.parse(window.end_at);
 const lower=Math.max(start,ws),upper=Math.min(end,we);
 return {state:lower>=upper?'sem_intersecao':start<=ws&&end>=we?'janela_coberta':'janela_parcial',
  sync:{range_start:new Date(start).toISOString(),range_end:new Date(end).toISOString(),synced_at:new Date(synced).toISOString(),imported_orders:imported},
  read_start:lower<upper?new Date(lower).toISOString():null,
  read_end:lower<upper?new Date(upper).toISOString():null,
  end_inclusive:lower<upper&&end<we,age_hours:Math.round(Math.max(0,now-synced)/3600000*10)/10,
  stale:now-synced>48*3600000};
}
const saleTotals=()=>({items:0,commission_cents:0});
const addSale=(slot,items,cents)=>{slot.items=add(slot.items,items);slot.commission_cents=add(slot.commission_cents,cents);};
export function aggregateSales(rows,coverage,catalog){
 const statuses=Object.fromEntries(SALES_STATUSES.map(s=>[s,{orders:0,...saleTotals()}]));
 const items=new Map(),niches=new Map();
 const lower=Date.parse(coverage.read_start),upper=Date.parse(coverage.read_end);
 for(const row of rows){
  const purchased=dateValue(row.purchased_at);
  if(!SALES_STATUSES.includes(row.status)||purchased<lower||purchased>upper||(!coverage.end_inclusive&&purchased===upper)||
   !Array.isArray(row.products)||!row.products.length)throw Error('invalid_data');
  const quantity=safeInt(row.quantity),commission=safeInt(row.estimated_commission_cents,Number.MIN_SAFE_INTEGER);
  let qtySum=0,commSum=0;
  const seen=new Set();
  for(const item of row.products){
   if(!positiveId(item.item_id)||!validText(item.title)||seen.has(item.item_id))throw Error('invalid_data');
   seen.add(item.item_id);
   const qty=safeInt(item.qty),cents=safeInt(item.commission_cents,Number.MIN_SAFE_INTEGER);
   qtySum=add(qtySum,qty);commSum=add(commSum,cents);
   if(!['PENDING','COMPLETED'].includes(row.status))continue;
   const entry=bucket(items,item.item_id,()=>({item_id:item.item_id,title:item.title,niches:new Set(),pending:saleTotals(),completed:saleTotals()}));
   entry.niches.add(nicheOf(item.title));addSale(entry[row.status.toLowerCase()],qty,cents);
  }
  if(qtySum!==quantity||commSum!==commission)throw Error('invalid_data');
  const st=statuses[row.status];st.orders=add(st.orders,1);addSale(st,quantity,commission);
 }
 const matching={unico_no_catalogo:0,multiplo_no_catalogo:0,ausente_no_catalogo:0,catalogo_indisponivel:0};
 const products=[...items.values()].map(({niches:groups,...entry})=>{
  const match=catalog?(catalog.byItem.get(entry.item_id)?.length===1?'unico_no_catalogo':
   catalog.byItem.has(entry.item_id)?'multiplo_no_catalogo':'ausente_no_catalogo'):'catalogo_indisponivel';
  matching[match]++;
  const niche=groups.size===1?[...groups][0]:'ambiguo';
  const slot=bucket(niches,niche,()=>({niche,pending:saleTotals(),completed:saleTotals()}));
  for(const key of ['pending','completed'])addSale(slot[key],entry[key].items,entry[key].commission_cents);
  return {...entry,niche,catalog_match:match};
 });
 const orderProducts=(a,b)=>b.completed.commission_cents-a.completed.commission_cents||b.pending.commission_cents-a.pending.commission_cents||a.item_id.localeCompare(b.item_id);
 return {statuses,distinct_items:products.length,catalog_match:matching,by_niche:[...niches.values()].sort((a,b)=>a.niche.localeCompare(b.niche)),
  top_products:products.sort(orderProducts).slice(0,20)};
}

async function readSales(read,window,now,catalog){
 let coverage;
 try{
  const rows=await read('symba_shopee_sales_sync',[
   ['select','range_start,range_end,synced_at,imported_orders'],['id','eq.true'],['limit','2']]);
  if(rows.length===0)return {state:'sem_sincronizacao',rows:null};
  if(rows.length!==1)throw new ReadError('invalid_response');
  coverage=salesCoverage(rows[0],window,now);
  if(coverage.state==='sem_intersecao')return {state:'sem_cobertura',rows:null,coverage};
  const loaded=await dataset(()=>readAll(read,'symba_shopee_orders',[
   ['select','order_key,purchased_at,status,quantity,estimated_commission_cents,products'],
   ['purchased_at','gte.'+coverage.read_start],
   ['purchased_at',(coverage.end_inclusive?'lte.':'lt.')+coverage.read_end],
   ['order','purchased_at.asc,order_key.asc'],
  ],orderKey),rows=>aggregateSales(rows,coverage,catalog));
  return {...loaded,coverage};
 }catch(e){return {state:'indisponivel',reason:reason(e),rows:null,...(coverage?{coverage}:{})};}
}

function evidenceReadiness(catalog,clicks,publications,sales){
 const actions=[];
 if(catalog.state!=='ok')actions.push('Revisar leitura do catálogo: a classificação de cliques e publicações ficará incompleta.');
 if(clicks.state!=='ok')actions.push('Revisar acesso à tabela de cliques da vitrine.');
 else if(!clicks.total_clicks)actions.push('Conferir a vitrine e suas UTMs de origem; zero registros não comprova zero cliques em links diretos.');
 if(publications.state!=='ok')actions.push('Revisar acesso ao histórico de publicações.');
 else if(!publications.published_shopee)actions.push('Aguardar registros de entregas Shopee; sem histórico de posts não há base para comparar nichos entregues.');
 if(sales.state!=='ok')actions.push('Conferir o último sync de vendas Shopee e as tabelas existentes; modo CHECK pode validar a API sem gravar dados.');
 else{
  if(sales.coverage.state!=='janela_coberta'||sales.coverage.stale)actions.push('Revisar intervalo e atualização do sync antes de interpretar o volume de vendas.');
  if(!sales.statuses.COMPLETED.orders)actions.push('Aguardar pedidos concluídos; não tratar pedidos pendentes como vendas definitivas.');
 }
 actions.push('Medir alcance/impressões e atribuição confiável antes de calcular CTR/conversão por canal; nunca alterar links especiais sem autorização do programa.');
 return {click_signal:clicks.state==='ok'?(clicks.total_clicks?'observado':'sem_eventos'):'indisponivel',
  publication_signal:publications.state==='ok'?(publications.published_shopee?'observado':'sem_entregas_shopee'):'indisponivel',
  sales_signal:sales.state==='ok'?(sales.statuses.COMPLETED.orders?'concluidos_observados':'sem_concluidos'):'indisponivel',
  channel_conversion_attribution:'nao_disponivel',impressions:'nao_disponivel',training_enabled:false,actions};
}

function nicheMatrix(clicks,publications,sales){
 const available={clicks:clicks.state==='ok',publications:publications.state==='ok',sales:sales.state==='ok'};
 const names=new Set([...Object.keys(NICHES)]);
 const c=new Map((clicks.by_niche||[]).map(n=>[n.niche,n]));
 const p=new Map((publications.by_niche||[]).map(n=>[n.niche,n]));
 const s=new Map((sales.by_niche||[]).map(n=>[n.niche,n]));
 return [...names].filter(n=>c.has(n)||p.has(n)||s.has(n)).map(n=>({niche:n,label:NICHES[n],
  published_shopee:available.publications?(p.get(n)?.published||0):null,
  vitrine_clicks:available.clicks?(c.get(n)?.clicks||0):null,
  completed_items:available.sales?(s.get(n)?.completed.items||0):null,
  completed_commission_cents:available.sales?(s.get(n)?.completed.commission_cents||0):null,
  pending_items:available.sales?(s.get(n)?.pending.items||0):null,
  pending_commission_cents:available.sales?(s.get(n)?.pending.commission_cents||0):null,
 }));
}

export async function buildLearningReport({env=process.env,fetchImpl=globalThis.fetch,now=Date.now()}={}){
 const window=reportWindow(now,env.SYMBA_LEARNING_DAYS??7);
 const read=readClient(env,fetchImpl);
 const cat=await dataset(()=>readAll(read,'symba_offers',[['source','eq.shopee'],['select','external_id,title'],['order','external_id.asc']],catalogKey),rows=>({data:catalogData(rows)}));
 const catalog=cat.data;
 const [clicks,publications,sales]=await Promise.all([
  dataset(()=>readAll(read,'symba_vitrine_clicks',[
   ['source','eq.shopee'],['select','day,source,external_id,channel,clicks'],
   ['day','gte.'+window.start_day],['day','lt.'+window.end_day],['order','day.asc,source.asc,external_id.asc,channel.asc'],
  ],clickKey),rows=>aggregateClicks(rows,catalog,window)),
  dataset(()=>readAll(read,'symba_publications',[
   ['select','source,external_id,channel,status,created_at'],
   ['created_at','gte.'+window.start_at],['created_at','lt.'+window.end_at],['order','created_at.asc,channel.asc,source.asc,external_id.asc'],
  ],publicKey),rows=>aggregatePublications(rows,catalog,window)),
  readSales(read,window,now,catalog),
 ]);
 return {version:'symba-learning-diagnostic-v1',mode:'somente_leitura',generated_at:new Date(now).toISOString(),window,
  catalog:{state:cat.state,rows:cat.rows,...(cat.reason?{reason:cat.reason}:{})},
  clicks,publications,sales,niches:nicheMatrix(clicks,publications,sales),readiness:evidenceReadiness(cat,clicks,publications,sales),
  limitations:[
   'Cliques da vitrine são eventos aproximados, não usuários únicos nem todos os cliques nas redes; origem por UTM/referrer, sem atribuição comprovada.',
   'Publicações são registros de entrega, não impressões, alcance ou engajamento.',
   'Relatório Shopee representa conversões atribuídas à conta afiliada, sem canal de origem ou shopId neste esquema; item_id compatível não prova a oferta nem o canal.',
   'Comissões em pedidos pendentes e concluídos são valores reportados, não confirmação de pagamento; status podem mudar.',
   'Vendas são exibidas apenas na interseção com o último intervalo sincronizado. Ausência de registros não prova ausência de demanda; sincronização pode estar atrasada.',
   'Nichos são heurísticos por título (catálogo atual para cliques/posts, título do item para vendas); classificação ambígua não é forçada.',
   'Fontes são lidas em consultas independentes, não em snapshot transacional; não calculamos CTR, taxa de conversão, comissão por clique, pesos ou causalidade.',
  ],
  next_step:'diagnostico_e_validacao_dos_dados_sem_treinar_ou_alterar_ranking'};
}

const safe=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fmt=n=>Number.isSafeInteger(n)?n.toLocaleString('pt-BR'):'—';
const money=n=>Number.isSafeInteger(n)?(n/100).toLocaleString('pt-BR',{style:'currency',currency:'BRL'}):'—';
const label=n=>NICHES[n]||n;
const channel=n=>CHANNEL_NAMES[n]||n;
const sourceState=s=>s.state==='ok'?'lido ('+fmt(s.rows)+' registros)':s.state+(s.reason?' ('+s.reason+')':'');
const showDate=d=>d?new Date(d).toLocaleString('pt-BR',{timeZone:TZ}):'—';
export function learningSummary(r){
 const s=r.sales,c=r.clicks,p=r.publications;
 return [
  'Período: '+r.window.start_day+' a '+r.window.last_day+' (dias completos, Brasília). Somente leitura.',
  'Catálogo: '+sourceState(r.catalog)+'.',
  'Cliques da vitrine: '+(c.state==='ok'?fmt(c.total_clicks)+' em '+fmt(c.clicked_products)+' produtos; '+fmt(c.classified_clicks)+' com nicho não ambíguo':sourceState(c))+'.',
  'Publicações: '+(p.state==='ok'?fmt(p.statuses.published)+' concluídas em todos os canais/fontes; '+fmt(p.published_shopee)+' Shopee':sourceState(p))+'.',
  'Vendas Shopee: '+(s.state==='ok'?fmt(s.statuses.COMPLETED.orders)+' pedidos concluídos ('+money(s.statuses.COMPLETED.commission_cents)+' comissão reportada); '+fmt(s.statuses.PENDING.orders)+' pendentes ('+money(s.statuses.PENDING.commission_cents)+')':sourceState(s))+'.',
  ...(s.coverage?['Cobertura do último sync: '+s.coverage.state+'; última sincronização '+showDate(s.coverage.sync.synced_at)+' (Brasília).'+(s.coverage.stale?' ATENÇÃO: mais de 48h sem sincronizar.':'')]:[]),
  ...(s.state==='ok'?['Itens com uma única correspondência possível no catálogo: '+fmt(s.catalog_match.unico_no_catalogo)+' de '+fmt(s.distinct_items)+' (não prova atribuição).']:[]),
  'Sinais: cliques '+r.readiness.click_signal+'; entregas Shopee '+r.readiness.publication_signal+'; vendas '+r.readiness.sales_signal+'.',
  'Sem taxa de conversão/CTR ou atribuição de vendas por canal. Nenhuma alteração no ranking, banco ou publicação.',
 ].join('\n');
}
function table(headers,rows){
 if(!rows.length)return '<p>Sem dados para exibir neste recorte.</p>';
 return '<div class="scroll"><table><thead><tr>'+headers.map(h=>'<th>'+safe(h)+'</th>').join('')+'</tr></thead><tbody>'+
 rows.map(row=>'<tr>'+row.map(cell=>'<td>'+safe(cell)+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>';
}
export function renderLearningHTML(r){
 const c=r.clicks,p=r.publications,s=r.sales;
 const sections=[
  '<section><h2>Indicadores por nicho</h2><p>Agregados independentes; não constituem um funil. Vendas sem atribuição de canal, restritas ao intervalo de sincronização mostrado abaixo. — indica fonte indisponível.</p>'+table(['Nicho','Posts Shopee','Cliques vitrine','Itens concluídos','Comissão concluídos','Itens pendentes','Comissão pendentes'],r.niches.map(n=>[n.label,fmt(n.published_shopee),fmt(n.vitrine_clicks),fmt(n.completed_items),money(n.completed_commission_cents),fmt(n.pending_items),money(n.pending_commission_cents)]))+'</section>',
  '<section><h2>Publicações por fonte e canal</h2>'+safe(sourceState(p))+table(['Fonte','Canal','Publicadas','Falhas','Incertas','Reservadas'],(p.by_source_channel||[]).map(n=>[n.source,channel(n.channel),fmt(n.published),fmt(n.failed),fmt(n.uncertain),fmt(n.reserved)]))+'</section>',
  '<section><h2>Cliques na vitrine</h2>'+safe(sourceState(c))+table(['Origem informada','Cliques'],(c.by_channel||[]).map(n=>[channel(n.channel),fmt(n.clicks)]))+'<h3>Produtos mais clicados</h3>'+table(['Produto','ID Shopee (loja:item)','Nicho','Cliques'],(c.top_products||[]).map(n=>[n.title,n.external_id,label(n.niche),fmt(n.clicks)]))+'</section>',
  '<section><h2>Vendas Shopee — conta afiliada</h2>'+safe(sourceState(s))+(s.coverage?'<p>Período de leitura: '+safe(showDate(s.coverage.read_start))+' a '+safe(showDate(s.coverage.read_end))+' (Brasília). '+safe(s.coverage.state)+(s.coverage.stale?' · sincronização atrasada':'')+'</p>':'')+
   table(['Status','Pedidos','Itens','Comissão reportada'],Object.entries(s.statuses||{}).map(([k,n])=>[k,fmt(n.orders),fmt(n.items),money(n.commission_cents)]))+'<h3>Itens: comissões concluídas e pendentes</h3>'+table(['Produto','item_id (sem loja)','Nicho','Itens concluídos','Comissão concluídos','Itens pendentes','Comissão pendentes','Possível correspondência no catálogo'],(s.top_products||[]).map(n=>[n.title,n.item_id,label(n.niche),fmt(n.completed.items),money(n.completed.commission_cents),fmt(n.pending.items),money(n.pending.commission_cents),n.catalog_match.replaceAll('_',' ')]))+'</section>',
 ].join('');
 return '<!doctype html><html lang="pt-BR"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Symba Intelligence — Diagnóstico</title><style>body{margin:0;background:#f5f4f0;color:#262626;font:15px system-ui,sans-serif;padding:24px}main{max-width:1240px;margin:auto}h1{font-size:28px;margin-bottom:6px}section{background:white;border:1px solid #e2e0db;border-radius:12px;padding:18px;margin:16px 0}.tag{background:#ffe098;border-radius:9px;padding:8px 12px;font-weight:650;display:inline-block}.scroll{overflow:auto}table{border-collapse:collapse;width:100%;min-width:420px;margin-top:12px}th,td{text-align:left;vertical-align:top;padding:10px 8px;border-bottom:1px solid #e5e3dd;overflow-wrap:anywhere}th{background:#ffe098;font-size:13px}li{margin:6px 0}h2{font-size:20px}h3{font-size:16px}</style><main><h1>Symba Intelligence — Diagnóstico</h1><span class="tag">Somente leitura · nenhum treinamento ou publicação</span>'+
 learningSummary(r).split('\n').map(l=>'<p>'+safe(l)+'</p>').join('')+sections+'<section><h2>Próximos pontos de validação</h2><ul>'+r.readiness.actions.map(l=>'<li>'+safe(l)+'</li>').join('')+'</ul></section><section><h2>Limites e qualidade das evidências</h2><ul>'+r.limitations.map(l=>'<li>'+safe(l)+'</li>').join('')+'</ul></section></main></html>';
}
async function run(){
 const r=await buildLearningReport();
 fs.mkdirSync('learning-preview',{recursive:true});
 fs.writeFileSync('learning-preview/index.html',renderLearningHTML(r));
 fs.writeFileSync('learning-preview/learning.json',JSON.stringify(r,null,2));
 const summary=learningSummary(r);console.log(summary);
 if(process.env.GITHUB_STEP_SUMMARY)fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY,'## Symba Intelligence — dados disponíveis\n\n'+summary.split('\n').map(l=>'- '+l).join('\n')+'\n');
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)run().catch(e=>{console.error(e.message);process.exitCode=1;});
