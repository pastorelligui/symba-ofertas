// Shadow ranker for the Symba Shopee feed. This module has no network, database,
// publication, or AI side effects. Weights are hypotheses, not predictions.
import {classificarNichos} from '../src/lib/nichos.ts';

export const RANKING_VERSION='symba-relevance-v2-shadow';
export const FEED_CHANNELS=Object.freeze(['instagram','threads']);
export const WEIGHTS=Object.freeze({
 volume_vendas:25,
 crescimento_vendas:25,
 desconto_informado:15,
 avaliacao:15,
 comissao_informada:5,
 atualidade:15,
});
const DAY_MS=86400000;
const EVIDENCE_MAX=100-WEIGHTS.atualidade;
const clip=n=>Math.max(0,Math.min(1,n));
const rounded=n=>Math.round(n*100)/100;
const number=value=>(typeof value==='number'||typeof value==='string'&&value.trim()!=='')&&Number.isFinite(Number(value))?Number(value):null;
const between=(n,min,max)=>n!==null&&n>=min&&n<=max;
const idCompare=(a,b)=>a<b?-1:a>b?1:0;

const GROUPS=Object.freeze({
 tech:'tecnologia',celulares:'tecnologia',games:'tecnologia',
 casa:'casa',beleza:'beleza',moda:'moda',fitness:'esporte',
 bebes:'infantil',brinquedos:'infantil',pet:'pet',mercado:'mercado',
 ferramentas:'ferramentas',auto:'automotivo',livros:'livros',viagem:'viagem',
});
// Specific niches win over general ones when a title matches several groups.
// All matches are reported so ambiguous classifications are visible.
const GROUP_ORDER=['pet','infantil','automotivo','ferramentas','beleza','tecnologia','esporte','moda','casa','mercado','livros','viagem'];
export const GROUP_NAMES=Object.freeze({
 tecnologia:'Eletrônicos, celulares & games',casa:'Casa & cozinha',
 beleza:'Beleza & cuidados',moda:'Moda & acessórios',esporte:'Esporte & fitness',
 infantil:'Infantil & brinquedos',pet:'Pet',mercado:'Mercado',
 ferramentas:'Ferramentas & reforma',automotivo:'Automotivo',livros:'Livros',
 viagem:'Viagem',outros:'Não classificado',
});

export function classifyOffer(title){
 const niches=typeof title==='string'?classificarNichos(title):[];
 const matches=[...new Set(niches.map(n=>GROUPS[n]).filter(Boolean))];
 const group=GROUP_ORDER.find(n=>matches.includes(n))||'outros';
 return {group,label:GROUP_NAMES[group],niches,matches};
}

// The existing publisher's Shopee filter, mirrored here only for its shadow
// comparison. This does not validate a live price or merchant availability.
export function eligibleFeed(offer,now=Date.now()){
 if(!offer||offer.source!=='shopee'||typeof offer.external_id!=='string'||!offer.external_id.trim()||typeof offer.title!=='string'||!offer.title.trim())return false;
 let image,affiliate;
 try{image=new URL(offer.image_url);affiliate=new URL(offer.affiliate_url)}catch{return false;}
 const observed=Date.parse(offer.observed_at),price=number(offer.price),sales=number(offer.sales),score=number(offer.score);
 return image.protocol==='https:'&&!image.username&&!image.password&&/(^|\.)(susercontent\.com|shopee\.com\.br|shopeemobile\.com)$/i.test(image.hostname)
  &&affiliate.protocol==='https:'&&affiliate.hostname==='s.shopee.com.br'&&!affiliate.username&&!affiliate.password&&affiliate.href.length<230
  &&price!==null&&price>0&&sales!==null&&sales>0&&score!==null
  &&Number.isFinite(observed)&&observed>=now-DAY_MS&&observed<=now+60000;
}

function measuredGrowth(offer){
 // The collector stores a bounded growth signal derived from actual consecutive
 // observations. Require both markers; cumulative sales alone do not imply a trend.
 if(offer.trend_measured!==true||!Array.isArray(offer.signals))return null;
 const matching=offer.signals.filter(signal=>signal?.name==='crescimento_vendas');
 if(matching.length!==1)return null;
 const v=number(matching[0].value);
 return between(v,0,1)?v:null;
}

export function scoreV2(offer,now=Date.now()){
 const sales=number(offer.sales),discount=number(offer.discount),rating=number(offer.rating),commission=number(offer.commission);
 const date=Date.parse(offer.observed_at);
 const freshness=Number.isFinite(date)&&date<=now+60000&&date>=now-DAY_MS?clip(1-(now-date)/DAY_MS):null;
 const values={
  volume_vendas:sales!==null&&sales>=0?clip(Math.log10(1+sales)/5):null,
  crescimento_vendas:measuredGrowth(offer),
  desconto_informado:between(discount,0,100)?clip(discount/60):null,
  avaliacao:rating!==null&&rating>0&&rating<=5?clip(rating/5):null,
  comissao_informada:between(commission,0,1)?clip(commission/0.2):null,
  atualidade:freshness,
 };
 let points=0,evidence=0;
 const signals=Object.entries(WEIGHTS).map(([name,weight])=>{
  const value=values[name];
  const measured=value!==null;
  if(measured){
   points+=weight*value;
   if(name!=='atualidade')evidence+=weight;
  }
  return {name,weight,measured,value:measured?rounded(value):null,points:measured?rounded(weight*value):0};
 });
 // Missing data earns no points, unlike rescaling a single observed signal to
 // 100. Evidence coverage excludes freshness: it is not proof of sales.
 return {score:Math.round(points),evidence_pct:Math.round(evidence/EVIDENCE_MAX*100),evidence_weight:evidence,trend_measured:values.crescimento_vendas!==null,signals};
}

const normalizeTitle=title=>title.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim();
// The collector constructs external_id as shopId:itemId; unknown formats
// never form a fake shared seller.
function sellerId(externalId){
 const m=/^(\d+):\d+$/.exec(externalId);
 return m?.[1]||null;
}

function candidate(offer,now){
 const scores=scoreV2(offer,now);
 return {
  external_id:offer.external_id,title:offer.title.trim(),
  price:number(offer.price),price_max:number(offer.price_max),
  sales:number(offer.sales),rating:number(offer.rating),discount_reported:number(offer.discount),
  commission_reported:number(offer.commission),observed_at:offer.observed_at,
  legacy_score:number(offer.score),legacy_evidence_weight:number(offer.evidence_weight),
  category:classifyOffer(offer.title),seller:sellerId(offer.external_id),
  ...scores,
 };
}

function legacyCompare(a,b){
 return b.legacy_score-a.legacy_score||b.sales-a.sales||idCompare(a.external_id,b.external_id);
}
function scoreCompare(a,b){
 return b.score-a.score||b.evidence_pct-a.evidence_pct||legacyCompare(a,b);
}

export function diversifyCandidates(candidates,limit){
 const chosen=[],remaining=[...candidates].sort(scoreCompare);
 const counts={group:new Map(),seller:new Map(),title:new Map()};
 const count=(map,key)=>key===null||key===''?0:(map.get(key)||0);
 const increment=(map,key)=>{if(key!==null&&key!=='')map.set(key,count(map,key)+1);};
 while(remaining.length&&chosen.length<limit){
  const assessed=remaining.map(row=>{
   const group=row.category.group==='outros'?null:row.category.group;
   const title=normalizeTitle(row.title);
   const penalties={
    nicho:Math.min(15,5*count(counts.group,group)),
    vendedor:Math.min(12,4*count(counts.seller,row.seller)),
    titulo_repetido:Math.min(20,10*count(counts.title,title)),
   };
   const penalty=Object.values(penalties).reduce((a,b)=>a+b,0);
   return {row,group,title,penalties,adjusted_score:Math.max(0,row.score-penalty)};
  });
  assessed.sort((a,b)=>b.adjusted_score-a.adjusted_score||scoreCompare(a.row,b.row));
  const best=assessed[0];
  chosen.push({...best.row,rank:chosen.length+1,adjusted_score:best.adjusted_score,penalties:best.penalties});
  remaining.splice(remaining.indexOf(best.row),1);
  increment(counts.group,best.group);
  increment(counts.seller,best.row.seller);
  increment(counts.title,best.title);
 }
 return chosen;
}

const clampLimit=value=>{
 const n=number(value);
 return n!==null&&Number.isInteger(n)?Math.max(1,Math.min(30,n)):10;
};
export function rankingStats(rows){
 const groups=new Set(rows.filter(r=>r.category.group!=='outros').map(r=>r.category.group));
 const sellers=new Set(rows.map(r=>r.seller).filter(Boolean));
 const titles=new Set(rows.map(r=>normalizeTitle(r.title)));
 return {
  count:rows.length,known_niches:groups.size,unclassified:rows.filter(r=>r.category.group==='outros').length,
  unique_sellers:sellers.size,unique_titles:titles.size,
  avg_evidence_pct:rows.length?rounded(rows.reduce((s,r)=>s+r.evidence_pct,0)/rows.length):null,
  measured_growth:rows.filter(r=>r.trend_measured).length,
 };
}

/** Same candidate pool for both rankings, same per-channel already-seen IDs.
 * No ML selection, rate/slot reservations, publication history updates, or
 * real posting. Diversity is simulated within each shortlist, not live yet. */
export function compareRankings(rows,seenByChannel={},options={}){
 const now=options.now??Date.now(),limit=clampLimit(options.limit);
 const eligible=rows.filter(o=>eligibleFeed(o,now));
 // Database PK guarantees uniqueness, but guard malformed duplicate input.
 const byId=new Map();
 for(const offer of eligible)if(!byId.has(offer.external_id))byId.set(offer.external_id,offer);
 const candidates=[...byId.values()].map(o=>candidate(o,now));
 const channels={};
 for(const channel of FEED_CHANNELS){
  const seen=new Set(seenByChannel[channel]||[]);
  const pool=candidates.filter(r=>!seen.has(r.external_id));
  const baseline=[...pool].sort(legacyCompare).slice(0,limit).map((r,i)=>({...r,rank:i+1}));
  const experimental=diversifyCandidates(pool,limit);
  const baselineIds=new Set(baseline.map(r=>r.external_id));
  channels[channel]={
   eligible:pool.length,excluded_seen:candidates.length-pool.length,
   baseline,experimental,overlap:experimental.filter(r=>baselineIds.has(r.external_id)).length,
   baseline_stats:rankingStats(baseline),experimental_stats:rankingStats(experimental),
  };
 }
 return {
  version:RANKING_VERSION,generated_at:new Date(now).toISOString(),limit,
  received:rows.length,eligible:candidates.length,ineligible:rows.length-eligible.length,
  duplicate_ids:eligible.length-candidates.length,weights:WEIGHTS,channels,
 };
}
