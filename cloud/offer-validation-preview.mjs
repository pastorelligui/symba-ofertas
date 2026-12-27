// Sala de Quebra shadow audit. Supabase GETs and signed, read-only
// Shopee GraphQL queries only. Never reserves, updates, or publishes an offer.
import crypto from 'node:crypto';
import fs from 'node:fs';
import {pathToFileURL} from 'node:url';
import {loadRankingSnapshot} from './ranking-preview.mjs';
import {compareRankings,FEED_CHANNELS} from './ranking-v2.mjs';

const ENDPOINT='https://open-api.affiliate.shopee.com.br/graphql';
const MAX_PAGES=3, PAGE_SIZE=50;
const CHANNELS={instagram:'Instagram',threads:'Threads'};
export const STATUS=Object.freeze({
 confirmado_catalogo:'Preço confere no catálogo',
 preco_alterado:'Preço ou faixa alterados',
 dados_invalidos:'Dados de preço ou ID inválidos',
 conflito_amostra:'Preços conflitantes na amostra',
 nao_encontrado_amostra:'Não encontrado na amostra (inconclusivo)',
});
const idPart=v=>typeof v==='number'&&Number.isSafeInteger(v)&&v>0?String(v):
 typeof v==='string'&&/^[1-9]\d*$/.test(v)?v:null;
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

// Only arguments and fields already used by the production collector.
// An absence in this top-performing sample is NOT a product lookup result.
export async function fetchShopeeSample({env=process.env,fetchImpl=globalThis.fetch,clock=Date.now}={}){
 const app=env.SHOPEE_APP_ID,secret=env.SHOPEE_APP_SECRET;
 if(!app||!secret)throw Error('Configuração ausente: credenciais Shopee');
 const byId=new Map();
 let pages=0,rows=0,invalid_ids=0,has_next_page=false;
 const started_at=new Date(clock()).toISOString();
 for(let page=1;page<=MAX_PAGES;page++){
  const query=`{productOfferV2(listType:2,sortType:2,page:${page},limit:${PAGE_SIZE}){nodes{itemId shopId priceMin priceMax} pageInfo{hasNextPage}}}`;
  const body=JSON.stringify({query}),timestamp=Math.floor(clock()/1000);
  const sig=crypto.createHash('sha256').update(app+timestamp+body+secret).digest('hex');
  let response;
  try{
   response=await fetchImpl(ENDPOINT,{method:'POST',headers:{'Content-Type':'application/json',
    Authorization:`SHA256 Credential=${app}, Timestamp=${timestamp}, Signature=${sig}`},
    body,redirect:'error',signal:AbortSignal.timeout(30000)});
  }catch{throw Error('Falha de conexão com Shopee; auditoria interrompida sem conclusões parciais.');}
  if(!response.ok)throw Error('Consulta Shopee: HTTP '+response.status+'; auditoria interrompida.');
  let payload;
  try{payload=await response.json();}catch{throw Error('Resposta inválida da Shopee; auditoria interrompida.');}
  const result=payload?.data?.productOfferV2;
  if(payload?.errors?.length||!Array.isArray(result?.nodes)||result.nodes.length>PAGE_SIZE||
   typeof result.pageInfo?.hasNextPage!=='boolean'){
   throw Error('Resposta incompleta ou rejeitada pela Shopee; auditoria interrompida.');
  }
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
 if(!/^[1-9]\d*:[1-9]\d*$/.test(candidate.external_id)||!candidate.stored.valid)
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

export async function buildValidationReport({env=process.env,fetchImpl=globalThis.fetch,clock=Date.now}={}){
 const snapshot=await loadRankingSnapshot({env,fetchImpl,now:clock()});
 const ranking=compareRankings(snapshot.rows,snapshot.seenByChannel,{now:snapshot.now,limit:env.SYMBA_VALIDATION_TOP});
 const candidates=auditCandidates(ranking);
 // Skip Shopee entirely when the ranking has no candidates.
 const sample=candidates.length?await fetchShopeeSample({env,fetchImpl,clock}):null;
 const offers=candidates.map(c=>classifyCandidate(c,sample.byId));
 const counts=Object.fromEntries(Object.keys(STATUS).map(k=>[k,0]));
 for(const offer of offers)counts[offer.status]++;
 return {version:'symba-sala-de-quebra-shadow-v1',generated_at:new Date(clock()).toISOString(),
  mode:'somente_auditoria',currency:'BRL',source:'shopee',limit:ranking.limit,
  ranking_observed_at:ranking.generated_at,received:ranking.received,eligible:ranking.eligible,
  total:offers.length,sample:sample?.meta??null,counts,offers};
}

const escape=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const money=n=>Number.isSafeInteger(n)?(n/100).toLocaleString('pt-BR',{style:'currency',currency:'BRL'}):'—';
const date=value=>value?new Date(value).toLocaleString('pt-BR',{timeZone:'America/Sao_Paulo'}):'—';
const formatRange=r=>!r?'—':r.valid&&r.min_cents===r.max_cents?money(r.min_cents):money(r.min_cents)+' a '+money(r.max_cents);
const sourceLabel=s=>CHANNELS[s.channel]+' '+(s.ranking==='baseline'?'atual':'V2')+' #'+s.rank;
const signed=n=>n===null?'—':(n>0?'+':'')+money(n);
export function validationSummary(report){
 const s=report.sample;
 return [report.total+' candidatos únicos · Shopee · auditoria sem publicação.',
  s?s.rows+' registros em '+s.pages+' página(s); '+s.unique_ids+' IDs distintos.'+(s.has_next_page?' Limite da amostra atingido.':' Fim da lista consultada.'):'Sem candidatos; API não consultada.',
  ...Object.entries(STATUS).map(([k,label])=>label+': '+report.counts[k]),
  'Catálogo de afiliados, não checkout: sem confirmação de estoque, cupom, frete ou validade do link.',
 ].join('\n');
}
export function renderValidationHTML(report){
 const summary=validationSummary(report).split('\n');
 const rows=report.offers.map(o=>'<tr><td><strong>'+escape(o.title)+'</strong><small>'+escape(o.external_id)+'</small><small>'+escape(o.selected_by.map(sourceLabel).join(' · '))+'</small></td>'+
  '<td>'+escape(formatRange(o.stored))+'<small>'+escape(date(o.observed_at))+'</small></td>'+
  '<td>'+escape(formatRange(o.current))+'<small>'+escape(date(o.checked_at))+'</small></td>'+
  '<td>'+escape(signed(o.delta_min_cents))+'<small>Máx.: '+escape(signed(o.delta_max_cents))+'</small></td>'+
  '<td><span class="status '+escape(o.status)+'">'+escape(STATUS[o.status])+'</span><small>'+escape(o.reason)+'</small></td></tr>').join('');
 const cards=Object.entries(STATUS).map(([k,label])=>'<div class="metric"><b>'+escape(report.counts[k])+'</b><small>'+escape(label)+'</small></div>').join('');
 return '<!doctype html><html lang="pt-BR"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Symba — Sala de Quebra</title><style>body{margin:0;background:#f5f4f0;color:#242424;font:15px system-ui,sans-serif;padding:24px}main{max-width:1250px;margin:auto}h1{font-size:28px;margin-bottom:6px}.tag{background:#ffe098;border-radius:10px;padding:8px 12px;display:inline-block;font-weight:650}.metrics{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:10px;margin:20px 0}.metric,section{background:white;border:1px solid #e2e0db;border-radius:12px;padding:16px}.metric b{font-size:26px}small{display:block;color:#555;margin-top:5px}.scroll{overflow:auto}table{width:100%;border-collapse:collapse;min-width:780px}th,td{text-align:left;vertical-align:top;padding:12px 8px;border-bottom:1px solid #e5e3dd;overflow-wrap:anywhere}th{background:#ffe098}td:first-child{width:35%}.status{font-weight:650;color:#775400}.confirmado_catalogo{color:#17623b}.preco_alterado{color:#b04418}@media(max-width:650px){body{padding:12px}}</style><main><h1>Symba — Sala de Quebra</h1><span class="tag">Simulação · nenhuma publicação ou alteração de dados</span><p>Gerado em '+escape(date(report.generated_at))+' (Brasília). '+escape(summary[0])+' Top '+escape(report.limit)+' por ranking e canal.</p><p>'+escape(summary[1])+'</p><p>Compare a faixa de preço armazenada com uma nova amostra da API oficial de afiliados da Shopee. Ausência na amostra, mesmo ao fim da lista, não significa indisponibilidade. O preço pode variar por variante, frete, cupom ou comprador. Não consulta checkout nem confirma estoque ou links; não bloqueia nem corrige produtos.</p><div class="metrics">'+cards+'</div><section><h2>Ofertas auditadas</h2>'+(rows?'<div class="scroll"><table><thead><tr><th>Produto / origem</th><th>Faixa armazenada</th><th>Faixa na API</th><th>Variação mín. / máx.</th><th>Resultado</th></tr></thead><tbody>'+rows+'</tbody></table></div>':'<p>Sem candidatos elegíveis.</p>')+'</section></main></html>';
}

async function run(){
 const report=await buildValidationReport();
 fs.mkdirSync('offer-validation-preview',{recursive:true});
 fs.writeFileSync('offer-validation-preview/index.html',renderValidationHTML(report));
 fs.writeFileSync('offer-validation-preview/validation.json',JSON.stringify(report,null,2));
 const summary=validationSummary(report);
 console.log(summary);
 if(process.env.GITHUB_STEP_SUMMARY)fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY,'## Symba — Sala de Quebra (auditoria)\n\n'+summary.split('\n').map(line=>'- '+line).join('\n')+'\n');
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)run().catch(e=>{console.error(e.message);process.exitCode=1});
