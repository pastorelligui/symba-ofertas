// Opt-in selection for Shopee Instagram/Threads feeds only. This module has
// no Supabase writes, reservations, publication, art, AI or link modification.
import {setTimeout as sleep} from 'node:timers/promises';
import {compareRankings,eligibleFeed,FEED_CHANNELS} from './ranking-v2.mjs';
import {classifyCandidate,priceRange,fetchShopeeItem} from './offer-validation-preview.mjs';

export const LIVE_PRICE_CANDIDATES_PER_CHANNEL=3;
export const LIVE_PRICE_REQUEST_LIMIT=6;
const REQUEST_INTERVAL_MS=500;
const FEED_NAMES={instagram:'Instagram',threads:'Threads'};
const safeId=id=>typeof id==='string'&&/^[1-9]\d{0,18}:[1-9]\d{0,18}$/.test(id)&&id===id.trim()?id:'ID inválido';
const allowedFailure=code=>typeof code==='string'&&(
 ['credentials','transport','invalid_json','graphql_or_schema','invalid_id'].includes(code)||/^http_[1-5]\d\d$/.test(code)
)?code:'unexpected';

// Reuse the audited ranker without reconstructing the production offer.
// Preserve the original input order when V2 is not enabled.
export function orderedShopeeCandidates(offers,seen,channel,{useV2=false,now=Date.now()}={}){
 if(!FEED_CHANNELS.includes(channel))throw Error('Seleção V2 limitada aos feeds Shopee');
 const pool=offers.filter(o=>o.source==='shopee'&&!seen.has(o.external_id));
 if(!useV2)return pool;
 const eligible=pool.filter(o=>eligibleFeed(o,now));
 const ranking=compareRankings(eligible,{}, {now,limit:30});
 const originals=new Map();
 for(const offer of eligible)if(!originals.has(offer.external_id))originals.set(offer.external_id,offer);
 return ranking.channels[channel].experimental.map(row=>originals.get(row.external_id));
}

// The direct itemId query was proven in the manual audit. It is cheaper than
// downloading 150 items for each live selection. No retries. Every selected
// candidate must have the exact stored minimum AND maximum in the catalog.
export function createLivePriceGuard({env=process.env,fetchImpl=globalThis.fetch,clock=Date.now,sleepImpl=sleep}={}){
 let calls=0,stopped=null;
 return {
  stats:()=>({calls,limit:LIVE_PRICE_REQUEST_LIMIT,stop_reason:stopped}),
  async check(offer){
   if(stopped)return {status:'api_indisponivel',code:stopped,stop:true};
   const candidate={external_id:offer.external_id,stored:priceRange(offer.price,offer.price_max)};
   const initial=classifyCandidate(candidate,new Map());
   if(initial.status==='dados_invalidos')return {status:'dados_invalidos',stop:false};
   if(calls>=LIVE_PRICE_REQUEST_LIMIT)return {status:'limite_consultas',stop:true};
   // The delay applies between API calls, including across channels.
   if(calls>0)await sleepImpl(REQUEST_INTERVAL_MS);
   calls++;
   let lookup;
   try{lookup=await fetchShopeeItem(offer.external_id,{env,fetchImpl,clock});}
   catch(e){stopped=allowedFailure(e?.code);return {status:'api_indisponivel',code:stopped,stop:true};}
   if(lookup.state!=='encontrado')return {status:lookup.state==='paginada'?'consulta_paginada':'sem_id_exato',stop:false};
   const checked=classifyCandidate(candidate,new Map([[offer.external_id,lookup.hit]]));
   return {status:checked.status,stop:false,delta_min_cents:checked.delta_min_cents,delta_max_cents:checked.delta_max_cents};
  },
 };
}

export async function selectShopeeFeed({offers,seen,channel,useV2=false,validatePrice=false,guard,now=Date.now()}){
 const ordered=orderedShopeeCandidates(offers,seen,channel,{useV2,now});
 const result={channel,ranking:useV2?'V2':'atual',validation:validatePrice,candidates:ordered.length,attempts:[],offer:null};
 if(!validatePrice)return {...result,offer:ordered[0]??null};
 if(!guard)throw Error('Validador de preços ausente');
 for(const offer of ordered.slice(0,LIVE_PRICE_CANDIDATES_PER_CHANNEL)){
  const check=await guard.check(offer);
  result.attempts.push({external_id:safeId(offer.external_id),...check});
  if(check.status==='confirmado_catalogo')return {...result,offer};
  if(check.stop)break;
 }
 // Intentionally no fallback to an unverified offer, no price rewrite.
 return result;
}

export function selectionSummary(result){
 const {channel,ranking,validation,candidates,attempts,offer}=result;
 const first=FEED_NAMES[channel]+' | ranking '+ranking+' | '+candidates+' candidatos na lista | validação '+(validation?'ligada':'desligada')+' | '+(offer?'selecionado '+safeId(offer.external_id):'sem seleção');
 return [first,...attempts.map(a=>'  '+a.external_id+': '+a.status+(a.code?' ('+a.code+')':'')+
  (a.status==='preco_alterado'?' (diferença mín./máx. em centavos: '+a.delta_min_cents+'/'+a.delta_max_cents+')':''))].join('\n');
}

// Same ranker and guard as live, without calling reserving/publishing code.
// The comparator intentionally covers Shopee feeds only, not the ML queue.
export async function previewFeedSelection({offers,readSeen,guard,now=Date.now()}){
 const channels=[];
 for(const channel of ['threads','instagram']){
  const seen=await readSeen(channel);
  const current=await selectShopeeFeed({offers,seen,channel,now});
  const v2=await selectShopeeFeed({offers,seen,channel,useV2:true,now});
  const checked=await selectShopeeFeed({offers,seen,channel,useV2:true,validatePrice:true,guard,now});
  channels.push({current,v2,checked});
 }
 const stats=guard.stats();
 return {channels,stats,summary:[
  'Symba — seleção de feeds (simulação; nenhuma publicação ou reserva)',
  'Apenas Shopee Instagram e Threads; preferência e fila Mercado Livre não simuladas.',
  ...channels.flatMap(c=>[selectionSummary(c.current),selectionSummary(c.v2),selectionSummary(c.checked)]),
  'Consultas individuais: '+stats.calls+'/'+stats.limit+(stats.stop_reason?' | etapa interrompida: '+stats.stop_reason:''),
  'Preço confirmado no catálogo, não no checkout. Sem confirmação de estoque, cupom, frete ou link.',
 ].join('\n')};
}
