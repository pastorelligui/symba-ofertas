// Sala de Quebra shadow audit. Supabase GETs and signed, read-only
// Shopee GraphQL queries only. Never reserves, updates, or publishes an offer.
import crypto from 'node:crypto';
import fs from 'node:fs';
import {setTimeout as sleep} from 'node:timers/promises';
import {pathToFileURL} from 'node:url';
import {loadRankingSnapshot} from './ranking-preview.mjs';
import {compareRankings,FEED_CHANNELS} from './ranking-v2.mjs';

const ENDPOINT='https://open-api.affiliate.shopee.com.br/graphql';
const MAX_PAGES=3, PAGE_SIZE=50;
const DIRECT_LIMIT=10, DIRECT_PAGE_SIZE=10, DIRECT_TIMEOUT_MS=8000, DIRECT_INTERVAL_MS=500;
const INT64_MAX='9223372036854775807';
const int64=v=>typeof v==='string'&&v===v.trim()&&/^[1-9]\d{0,18}$/.test(v)&&
 (v.length<19||v<=INT64_MAX);
const exactId=v=>typeof v==='string'&&v.split(':').length===2&&v.split(':').every(int64);
const CHANNELS={instagram:'Instagram',threads:'Threads'};
export const STATUS=Object.freeze({
 confirmado_catalogo:'Preço confere no catálogo',
 preco_alterado:'Preço ou faixa alterados',
 dados_invalidos:'Dados de preço ou ID inválidos',
 conflito_amostra:'Preços conflitantes retornados',
 nao_encontrado_amostra:'Não confirmado no catálogo (inconclusivo)',
});
const idPart=v=>typeof v==='number'&&Number.isSafeInteger(v)&&v>0?String(v):
 int64(v)?v:null;
const nodeId=n=>{
 const shop=idPart(n?.shopId),item=idPart(n?.itemId);
 return shop&&item?shop+':'+item:null;
};

// Compare exact BRL cents. Do not round malformed or sub-cent prices into
// apparent matches. String prices may have harmless trailing decimal zeros.
export function cents(value){
 if(typeof value!=='string'&&typeof value!=='number')return null;
 if(typeof value==='number'&&!Number.isFinite(value))return null;
 const m=/^(\d+)(?:\.(\d+))?$/.exec(String(value).trim());
 if(!m||/[1-9]/.test((m[2]||'').slice(2)))return null;
 const n=Number(m[1]+(m[2]||'').slice(0,2).padEnd(2,'0'));
 return Number.isSafeInteger(n)&&n>0?n:null;
}
export function priceRange(min,max){
 const min_cents=cents(min),max_cents=cents(max);
 return {min_cents,max_cents,valid:min_cents!==null&&max_cents!==null&&max_cents>=min_cents};
}
const sameRange=(a,b)=>a.min_cents===b.min_cents&&a.max_cents===b.max_cents;

// Select the union of the current and V2 shadow lists, once per exact
// shopId:itemId, retaining the channel/ranking positions as evidence.
export function auditCandidates(ranking){
 const unique=new Map();
 for(const channel of FEED_CHANNELS){
  for(const variant of ['baseline','experimental']){
   for(const row of ranking.channels[channel][variant]){
    let candidate=unique.get(row.external_id);
    if(!candidate){
     candidate={external_id:row.external_id,title:row.title,observed_at:row.observed_at,
      stored:priceRange(row.price,row.price_max),selected_by:[]};
     unique.set(row.external_id,candidate);
    }
    candidate.selected_by.push({channel,ranking:variant,rank:row.rank});
   }
  }
 }
 return [...unique.values()];
}

// The two audit stages share the same credential signing and read-only endpoint.
// Only sanitized failure codes/messages can enter reports or logs.
class ShopeeQueryError extends Error{
 constructor(code,message){super(message);this.code=code;}
}
async function queryShopee(query,{env,fetchImpl,clock,limit,timeout}){
 const app=env.SHOPEE_APP_ID,secret=env.SHOPEE_APP_SECRET;
 if(!app||!secret)throw new ShopeeQueryError('credentials','Configuração ausente: credenciais Shopee');
 const body=JSON.stringify({query}),timestamp=Math.floor(clock()/1000);
 const sig=crypto.createHash('sha256').update(app+timestamp+body+secret).digest('hex');
 let response;
 try{
  response=await fetchImpl(ENDPOINT,{method:'POST',headers:{'Content-Type':'application/json',
   Authorization:`SHA256 Credential=${app}, Timestamp=${timestamp}, Signature=${sig}`},
   body,redirect:'error',signal:AbortSignal.timeout(timeout)});
 }catch{throw new ShopeeQueryError('transport','Falha de conexão com Shopee');}
 if(!response.ok){
  const status=Number.isInteger(response.status)&&response.status>=100&&response.status<=599?String(response.status):'unknown';
  throw new ShopeeQueryError('http_'+status,'Consulta Shopee: HTTP '+status);
 }
 let payload;
 try{payload=await response.json();}catch{throw new ShopeeQueryError('invalid_json','Resposta inválida da Shopee');}
 const result=payload?.data?.productOfferV2;
 if((payload?.errors!=null&&(!Array.isArray(payload.errors)||payload.errors.length))||
  !Array.isArray(result?.nodes)||result.nodes.length>limit||
  typeof result.pageInfo?.hasNextPage!=='boolean'){
  throw new ShopeeQueryError('graphql_or_schema','Resposta incompleta ou rejeitada pela Shopee');
 }
 return result;
}

// Only arguments and fields already used by the production collector.
// An absence in this top-performing sample is NOT a product lookup result.
export async function fetchShopeeSample({env=process.env,fetchImpl=globalThis.fetch,clock=Date.now}={}){
 const byId=new Map();
 let pages=0,rows=0,invalid_ids=0,has_next_page=false;
 const started_at=new Date(clock()).toISOString();
 for(let page=1;page<=MAX_PAGES;page++){
  const query=`{productOfferV2(listType:2,sortType:2,page:${page},limit:${PAGE_SIZE}){nodes{itemId shopId priceMin priceMax} pageInfo{hasNextPage}}}`;
  const result=await queryShopee(query,{env,fetchImpl,clock,limit:PAGE_SIZE,timeout:30000});
  pages++;
  const checked_at=new Date(clock()).toISOString();
  for(const node of result.nodes){
   rows++;
   const id=nodeId(node);
   if(!id){invalid_ids++;continue;}
   const range=priceRange(node.priceMin,node.priceMax),previous=byId.get(id);
   if(!previous)byId.set(id,{range,checked_at,conflict:false});
   else if(!sameRange(previous.range,range))previous.conflict=true;
  }
  has_next_page=result.pageInfo.hasNextPage;
  if(!has_next_page)break;
 }
 return {byId,meta:{started_at,finished_at:new Date(clock()).toISOString(),
  pages,rows,unique_ids:byId.size,invalid_ids,has_next_page,page_limit:MAX_PAGES,page_size:PAGE_SIZE}};
}

export function classifyCandidate(candidate,byId){
 const base={...candidate,current:null,checked_at:null,delta_min_cents:null,delta_max_cents:null,direction:null};
 if(!exactId(candidate.external_id)||!candidate.stored.valid)
  return {...base,status:'dados_invalidos',reason:'ID ou faixa armazenada inválidos'};
 const hit=byId.get(candidate.external_id);
 if(!hit)return {...base,status:'nao_encontrado_amostra',reason:'ID ausente na amostra consultada; disponibilidade desconhecida'};
 if(hit.conflict)return {...base,status:'conflito_amostra',reason:'Mesmo ID retornou faixas diferentes'};
 const observed={...base,current:hit.range,checked_at:hit.checked_at};
 if(!hit.range.valid)return {...observed,status:'dados_invalidos',reason:'Faixa atual ausente ou inválida'};
 const delta_min_cents=hit.range.min_cents-candidate.stored.min_cents;
 const delta_max_cents=hit.range.max_cents-candidate.stored.max_cents;
 const result={...observed,delta_min_cents,delta_max_cents};
 if(delta_min_cents===0&&delta_max_cents===0)
  return {...result,status:'confirmado_catalogo',reason:'Faixa mínima e máxima iguais no catálogo'};
 const direction=delta_min_cents>=0&&delta_max_cents>=0?'subiu':
  delta_min_cents<=0&&delta_max_cents<=0?'caiu':'faixa_mista';
 return {...result,status:'preco_alterado',direction,reason:'Diferença na faixa mínima ou máxima do catálogo'};
}

// Experimental targeted filter: itemId is sent as a validated Int64 literal,
// avoiding JS numeric precision loss and GraphQL injection. The returned
// shopId AND itemId must match. No keyword search, redirects or link rewriting.
export async function fetchShopeeItem(externalId,{env=process.env,fetchImpl=globalThis.fetch,clock=Date.now}={}){
 if(!exactId(externalId))throw new ShopeeQueryError('invalid_id','ID inválido para consulta individual Shopee');
 const [,item]=externalId.split(':');
 const query=`{productOfferV2(itemId:${item},page:1,limit:${DIRECT_PAGE_SIZE}){nodes{itemId shopId priceMin priceMax} pageInfo{hasNextPage}}}`;
 const result=await queryShopee(query,{env,fetchImpl,clock,limit:DIRECT_PAGE_SIZE,timeout:DIRECT_TIMEOUT_MS});
 const checked_at=new Date(clock()).toISOString();
 const matching=result.nodes.filter(n=>nodeId(n)===externalId);
 const meta={checked_at,returned:result.nodes.length,matching:matching.length,has_next_page:result.pageInfo.hasNextPage};
 // A second page could contain contradictory records. Never declare a match
 // or absence from an incomplete targeted result.
 if(meta.has_next_page)return {state:'paginada',...meta};
 if(!matching.length)return {state:'sem_id_exato',...meta};
 const range=priceRange(matching[0].priceMin,matching[0].priceMax);
 const conflict=matching.some(n=>!sameRange(range,priceRange(n.priceMin,n.priceMax)));
 return {state:'encontrado',...meta,hit:{range,checked_at,conflict}};
}
const tally=offers=>{
 const counts=Object.fromEntries(Object.keys(STATUS).map(k=>[k,0]));
 for(const offer of offers)counts[offer.status]++;
 return counts;
};

// Run sequentially for sample misses only, limited to 10 additional requests.
// Stop the whole fallback at the first provider failure (incl. HTTP 429,
// GraphQL rejection, timeout); retain the valid sample and mark every skipped
// candidate explicitly. No retries, no negative stock inference.
export async function resolveSampleMisses(candidates,initial,{env=process.env,fetchImpl=globalThis.fetch,clock=Date.now,sleepImpl=sleep}={}){
 const meta={request_limit:DIRECT_LIMIT,interval_ms:DIRECT_INTERVAL_MS,timeout_ms:DIRECT_TIMEOUT_MS,
  eligible:initial.filter(o=>o.status==='nao_encontrado_amostra').length,attempted:0,
  exact_matches:0,resolved_prices:0,no_match:0,paginated:0,errors:0,skipped_limit:0,skipped_after_error:0,stop_reason:null};
 const offers=[];
 for(let i=0;i<initial.length;i++){
  const start=initial[i];
  const base={...start,initial_status:start.status,checked_via:start.checked_at||start.status==='conflito_amostra'?'amostra':null,individual_check:null};
  if(start.status!=='nao_encontrado_amostra'){offers.push(base);continue;}
  if(meta.stop_reason){
   meta.skipped_after_error++;
   offers.push({...base,reason:'Consulta individual não executada: etapa interrompida após falha; disponibilidade desconhecida',
    individual_check:{state:'nao_executada_apos_erro'}});
   continue;
  }
  if(meta.attempted>=DIRECT_LIMIT){
   meta.skipped_limit++;
   offers.push({...base,reason:'Limite de consultas individuais atingido; disponibilidade desconhecida',
    individual_check:{state:'nao_executada_limite'}});
   continue;
  }
  await sleepImpl(DIRECT_INTERVAL_MS);
  meta.attempted++;
  let lookup;
  try{lookup=await fetchShopeeItem(start.external_id,{env,fetchImpl,clock});}
  catch(e){
   meta.errors++;
   // Do not copy provider payloads, raw exception strings or credentials.
   meta.stop_reason=e instanceof ShopeeQueryError?e.code:'unexpected';
   offers.push({...base,reason:'Erro na consulta individual; disponibilidade desconhecida',
    individual_check:{state:'erro',code:meta.stop_reason,attempted_at:new Date(clock()).toISOString()}});
   continue;
  }
  const {hit,...evidence}=lookup;
  if(lookup.state==='encontrado'){
   meta.exact_matches++;
   const checked=classifyCandidate(candidates[i],new Map([[start.external_id,hit]]));
   if(checked.status==='confirmado_catalogo'||checked.status==='preco_alterado')meta.resolved_prices++;
   offers.push({...checked,initial_status:start.status,checked_via:'individual',individual_check:evidence});
  }else{
   const paginated=lookup.state==='paginada';
   if(paginated)meta.paginated++;else meta.no_match++;
   offers.push({...base,reason:paginated?'Consulta individual paginada; resultado incompleto, disponibilidade desconhecida':
     'ID exato não retornado na consulta individual; disponibilidade desconhecida',individual_check:evidence});
  }
 }
 return {offers,meta};
}

export async function buildValidationReport({env=process.env,fetchImpl=globalThis.fetch,clock=Date.now,sleepImpl=sleep}={}){
 const snapshot=await loadRankingSnapshot({env,fetchImpl,now:clock()});
 const ranking=compareRankings(snapshot.rows,snapshot.seenByChannel,{now:snapshot.now,limit:env.SYMBA_VALIDATION_TOP});
 const candidates=auditCandidates(ranking);
 // Skip Shopee entirely when the ranking has no candidates.
 const sample=candidates.length?await fetchShopeeSample({env,fetchImpl,clock}):null;
 const initial=candidates.map(c=>classifyCandidate(c,sample.byId));
 const {offers,meta}=await resolveSampleMisses(candidates,initial,{env,fetchImpl,clock,sleepImpl});
 return {version:'symba-sala-de-quebra-shadow-v2',generated_at:new Date(clock()).toISOString(),
  mode:'somente_auditoria',currency:'BRL',source:'shopee',limit:ranking.limit,
  ranking_observed_at:ranking.generated_at,received:ranking.received,eligible:ranking.eligible,
  total:offers.length,sample:sample?.meta??null,individual:meta,initial_counts:tally(initial),counts:tally(offers),offers};
}

const escape=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const money=n=>Number.isSafeInteger(n)?(n/100).toLocaleString('pt-BR',{style:'currency',currency:'BRL'}):'—';
const date=value=>value?new Date(value).toLocaleString('pt-BR',{timeZone:'America/Sao_Paulo'}):'—';
const formatRange=r=>!r?'—':r.valid&&r.min_cents===r.max_cents?money(r.min_cents):money(r.min_cents)+' a '+money(r.max_cents);
const sourceLabel=s=>CHANNELS[s.channel]+' '+(s.ranking==='baseline'?'atual':'V2')+' #'+s.rank;
const signed=n=>n===null?'—':(n>0?'+':'')+money(n);
export function validationSummary(report){
 const s=report.sample,i=report.individual;
 return [report.total+' candidatos únicos · Shopee · auditoria sem publicação.',
  s?s.rows+' registros em '+s.pages+' página(s); '+s.unique_ids+' IDs distintos.'+(s.has_next_page?' Limite da amostra atingido.':' Fim da lista consultada.'):'Sem candidatos; API não consultada.',
  'Consulta individual: '+i.attempted+'/'+i.eligible+' ausentes na amostra (máximo '+i.request_limit+' por execução); '+i.exact_matches+' IDs exatos encontrados, '+i.resolved_prices+' faixas verificadas.',
  'Preços comparáveis (iguais ou alterados): '+(report.initial_counts.confirmado_catalogo+report.initial_counts.preco_alterado)+' → '+(report.counts.confirmado_catalogo+report.counts.preco_alterado)+' de '+report.total+'.',
  'Individual: '+i.no_match+' sem ID exato, '+i.paginated+' paginadas, '+i.errors+' erros, '+i.skipped_limit+' não consultadas por limite, '+i.skipped_after_error+' não consultadas após erro.',
  ...(i.stop_reason?['ATENÇÃO: etapa individual interrompida ('+i.stop_reason+'); resultados da amostra preservados.']:[]),
  ...Object.entries(STATUS).map(([k,label])=>label+': '+report.counts[k]),
  'Catálogo de afiliados, não checkout: sem confirmação de estoque, cupom, frete ou validade do link.',
 ].join('\n');
}
export function renderValidationHTML(report){
 const summary=validationSummary(report).split('\n');
 const rows=report.offers.map(o=>'<tr><td><strong>'+escape(o.title)+'</strong><small>'+escape(o.external_id)+'</small><small>'+escape(o.selected_by.map(sourceLabel).join(' · '))+'</small></td>'+
  '<td>'+escape(formatRange(o.stored))+'<small>'+escape(date(o.observed_at))+'</small></td>'+
  '<td>'+escape(formatRange(o.current))+'<small>'+escape(date(o.checked_at))+'</small><small>'+escape(o.checked_via==='individual'?'Consulta individual':o.checked_via==='amostra'?'Amostra':'Sem confirmação')+'</small></td>'+
  '<td>'+escape(signed(o.delta_min_cents))+'<small>Máx.: '+escape(signed(o.delta_max_cents))+'</small></td>'+
  '<td><span class="status '+escape(o.status)+'">'+escape(STATUS[o.status])+'</span><small>'+escape(o.reason)+'</small>'+(o.individual_check?'<small>Individual: '+escape(o.individual_check.state.replaceAll('_',' '))+(o.individual_check.code?' ('+escape(o.individual_check.code)+')':'')+'</small>':'')+'</td></tr>').join('');
 const cards=Object.entries(STATUS).map(([k,label])=>'<div class="metric"><b>'+escape(report.counts[k])+'</b><small>'+escape(label)+'</small></div>').join('');
 return '<!doctype html><html lang="pt-BR"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Symba — Sala de Quebra 2.0</title><style>body{margin:0;background:#f5f4f0;color:#242424;font:15px system-ui,sans-serif;padding:24px}main{max-width:1250px;margin:auto}h1{font-size:28px;margin-bottom:6px}.tag{background:#ffe098;border-radius:10px;padding:8px 12px;display:inline-block;font-weight:650}.metrics{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:10px;margin:20px 0}.metric,section{background:white;border:1px solid #e2e0db;border-radius:12px;padding:16px}.metric b{font-size:26px}small{display:block;color:#555;margin-top:5px}.scroll{overflow:auto}table{width:100%;border-collapse:collapse;min-width:780px}th,td{text-align:left;vertical-align:top;padding:12px 8px;border-bottom:1px solid #e5e3dd;overflow-wrap:anywhere}th{background:#ffe098}td:first-child{width:35%}.status{font-weight:650;color:#775400}.confirmado_catalogo{color:#17623b}.preco_alterado{color:#b04418}@media(max-width:650px){body{padding:12px}}</style><main><h1>Symba — Sala de Quebra 2.0</h1><span class="tag">Simulação · nenhuma publicação ou alteração de dados</span><p>Gerado em '+escape(date(report.generated_at))+' (Brasília). '+escape(summary[0])+' Top '+escape(report.limit)+' por ranking e canal.</p><p>'+escape(summary[1])+'</p><section><h2>Consulta individual</h2>'+summary.slice(2,5).map(line=>'<p>'+escape(line)+'</p>').join('')+(report.individual.stop_reason?'<p><strong>'+escape(summary[5])+'</strong></p>':'')+'</section><p>Compara a faixa armazenada com a amostra da API oficial de afiliados da Shopee e tenta uma consulta individual pelo ID nos itens ausentes (filtro experimental). Ausência na amostra ou na consulta individual, mesmo ao fim da lista, não significa indisponibilidade. O preço pode variar por variante, frete, cupom ou comprador. Não consulta checkout nem confirma estoque ou links; não bloqueia nem corrige produtos.</p><div class="metrics">'+cards+'</div><section><h2>Ofertas auditadas</h2>'+(rows?'<div class="scroll"><table><thead><tr><th>Produto / origem</th><th>Faixa armazenada</th><th>Faixa na API</th><th>Variação mín. / máx.</th><th>Resultado</th></tr></thead><tbody>'+rows+'</tbody></table></div>':'<p>Sem candidatos elegíveis.</p>')+'</section></main></html>';
}

async function run(){
 const report=await buildValidationReport();
 fs.mkdirSync('offer-validation-preview',{recursive:true});
 fs.writeFileSync('offer-validation-preview/index.html',renderValidationHTML(report));
 fs.writeFileSync('offer-validation-preview/validation.json',JSON.stringify(report,null,2));
 const summary=validationSummary(report);
 console.log(summary);
 if(process.env.GITHUB_STEP_SUMMARY)fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY,'## Symba — Sala de Quebra 2.0 (auditoria)\n\n'+summary.split('\n').map(line=>'- '+line).join('\n')+'\n');
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)run().catch(e=>{console.error(e.message);process.exitCode=1});
