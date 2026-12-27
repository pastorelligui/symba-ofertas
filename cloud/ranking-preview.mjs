// Read-only shadow ranking report. No import of publication/collection jobs.
import fs from 'node:fs';
import {pathToFileURL} from 'node:url';
import {compareRankings,FEED_CHANNELS} from './ranking-v2.mjs';

const PAGE_SIZE=1000;
const MAX_SEEN_PAGES=100;
const OFFER_FIELDS='source,external_id,title,price,price_max,sales,rating,discount,commission,observed_at,score,evidence_weight,signals,trend_measured,image_url,affiliate_url';

function createReadClient(env,fetchImpl){
 const base=new URL(env.SUPABASE_URL);
 if(base.protocol!=='https:'||!base.hostname.endsWith('.supabase.co')||base.username||base.password||base.port)throw Error('SUPABASE_URL inválida');
 const key=env.SUPABASE_SERVICE_ROLE_KEY;
 if(!key)throw Error('Secret Supabase ausente');
 const headers={apikey:key,...(key.startsWith('sb_secret_')?{}:{Authorization:'Bearer '+key})};
 return async(path,params)=>{
  const url=new URL('/rest/v1/'+path,base);
  url.search=new URLSearchParams(params);
  let response;
  try{response=await fetchImpl(url,{method:'GET',headers,redirect:'error',signal:AbortSignal.timeout(20000)})}
  catch{throw Error('Falha de conexão na leitura do ranking')}
  if(!response.ok)throw Error('Consulta de ranking: HTTP '+response.status);
  let result;
  try{result=await response.json()}catch{throw Error('Resposta inválida na leitura do ranking')}
  if(!Array.isArray(result))throw Error('Resposta inválida na leitura do ranking');
  return result;
 };
}

export async function loadRankingSnapshot({env=process.env,fetchImpl=globalThis.fetch,now=Date.now()}={}){
 const read=createReadClient(env,fetchImpl);
 // Match the publisher's Shopee candidate query and cap. The shadow does
 // not consult the ML queue or reserve an actual publication.
 const rows=await read('symba_offers',{
  source:'eq.shopee',select:OFFER_FIELDS,observed_at:'gte.'+new Date(now-86400000).toISOString(),
  order:'score.desc.nullslast,sales.desc.nullslast',limit:String(PAGE_SIZE),
 });
 const seenByChannel={};
 for(const channel of FEED_CHANNELS){
  const seen=new Set();
  let complete=false;
  for(let page=0;page<MAX_SEEN_PAGES;page++){
   const records=await read('symba_publications',{
    channel:'eq.'+channel,source:'eq.shopee',select:'external_id',
    order:'external_id.asc',limit:String(PAGE_SIZE),offset:String(page*PAGE_SIZE),
   });
   for(const record of records){
    if(typeof record.external_id!=='string'||!record.external_id.trim())throw Error('Registro de histórico inválido');
    seen.add(record.external_id);
   }
   if(records.length<PAGE_SIZE){complete=true;break;}
  }
  if(!complete)throw Error('Histórico excede limite seguro da prévia; comparação interrompida.');
  seenByChannel[channel]=[...seen];
 }
 return {rows,seenByChannel,now};
}

const safe=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const money=n=>Number(n).toLocaleString('pt-BR',{style:'currency',currency:'BRL'});
const price=row=>(row.price_max>row.price?'A partir de ':'')+money(row.price);
const SIGNAL_NAMES={
 volume_vendas:'Volume de vendas',crescimento_vendas:'Crescimento medido',
 desconto_informado:'Desconto informado',avaliacao:'Avaliação',
 comissao_informada:'Comissão informada',atualidade:'Atualidade da observação',
};
const CHANNEL_NAMES={instagram:'Instagram',threads:'Threads'};
function signalDetails(row){
 const details=row.signals.map(s=>'<li>'+safe(SIGNAL_NAMES[s.name])+' — '+(s.measured?safe(s.points)+'/'+safe(s.weight)+' pontos':'não medido')+'</li>').join('');
 const penalty=row.penalties?Object.entries(row.penalties).filter(([,v])=>v>0).map(([k,v])=>safe(k.replaceAll('_',' '))+' −'+safe(v)).join(', '):'';
 return '<details><summary>Critérios da nota</summary><ul>'+details+'</ul>'+(penalty?'<p>Redução por diversidade: '+penalty+'</p>':'')+'</details>';
}

function table(rows,experimental){
 if(!rows.length)return '<p>Sem oferta elegível nova neste canal.</p>';
 return '<table><thead><tr><th>#</th><th>Produto</th><th>Nota '+(experimental?'V2 ajustada':'atual')+'</th><th>Cobertura V2</th></tr></thead><tbody>'+
 rows.map(row=>{
  const note=experimental?row.adjusted_score:row.legacy_score;
  const subtitle=experimental?'Base V2 '+row.score+' · antiga '+row.legacy_score:'Base V2 '+row.score;
  return '<tr><td>'+safe(row.rank)+'</td><td><strong>'+safe(row.title)+'</strong><small>'+safe(price(row))+' · '+safe(row.category.label)+'</small>'+
   (row.category.matches.length>1?'<small>Classificação ambígua: '+safe(row.category.matches.join(', '))+'</small>':'')+
   signalDetails(row)+'</td><td class="num">'+safe(note)+'<small>'+safe(subtitle)+'</small></td><td class="num">'+safe(row.evidence_pct)+'%<small>'+(row.trend_measured?'crescimento medido':'sem crescimento medido')+'</small></td></tr>';
 }).join('')+'</tbody></table>';
}
function stats(s){
 const coverage=s.avg_evidence_pct===null?'—':safe(s.avg_evidence_pct)+'%';
 return '<p class="stats"><b>'+safe(s.known_niches)+'</b> nichos identificados · <b>'+safe(s.unique_sellers)+'</b> vendedores identificados · <b>'+safe(s.unique_titles)+'</b> títulos distintos · <b>'+coverage+'</b> cobertura média · '+safe(s.unclassified)+' não classificados</p>';
}

export function renderRankingHTML(report){
 const channels=FEED_CHANNELS.map(channel=>{
  const c=report.channels[channel];
  return '<section><h2>'+safe(CHANNEL_NAMES[channel])+'</h2><p>'+safe(c.eligible)+' ofertas novas elegíveis · '+safe(c.excluded_seen)+' IDs já registrados no canal · '+safe(c.overlap)+' presentes nos dois rankings</p><div class="pair"><div><h3>Ranking atual</h3>'+stats(c.baseline_stats)+table(c.baseline,false)+'</div><div><h3>Ranking V2 simulado</h3>'+stats(c.experimental_stats)+table(c.experimental,true)+'</div></div></section>';
 }).join('');
 const weights=Object.entries(report.weights).map(([k,v])=>safe(SIGNAL_NAMES[k])+': '+safe(v)).join(' · ');
 return '<!doctype html><html lang="pt-BR"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Symba — Ranking de ofertas 2.0</title><style>body{margin:0;padding:24px;background:#f5f4f0;color:#242424;font:15px system-ui,sans-serif}main{max-width:1520px;margin:auto}h1{font-size:27px}section{background:#fff;border:1px solid #e1e1dc;border-radius:14px;padding:18px;margin:20px 0}.tag{display:inline-block;background:#ffe098;border-radius:9px;padding:8px 12px;font-weight:650}.pair{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:18px}.pair>div{min-width:0}table{border-collapse:collapse;width:100%;table-layout:auto}th,td{text-align:left;vertical-align:top;padding:10px 7px;border-bottom:1px solid #e4e4e0;overflow-wrap:anywhere}th{background:#ffdf92;font-size:13px}td small{display:block;color:#595955;font-size:12px;margin-top:4px}.num{font-variant-numeric:tabular-nums}details{font-size:12px;color:#454542;margin-top:6px}ul{padding-left:18px}.stats{font-size:13px;color:#52524a}@media(max-width:940px){.pair{grid-template-columns:1fr}body{padding:12px}section{padding:12px}}</style><main><h1>Symba — Ranking de ofertas 2.0</h1><span class="tag">Simulação · nenhuma publicação enviada</span><p>Gerado em '+safe(new Date(report.generated_at).toLocaleString('pt-BR',{timeZone:'America/Sao_Paulo'}))+' (Brasília). '+safe(report.received)+' ofertas consultadas, '+safe(report.eligible)+' elegíveis e únicas. Limite de '+safe(report.limit)+' por canal.</p><p><strong>Pesos V2:</strong> '+weights+'. Dados ausentes não ganham pontos. A cobertura considera apenas os cinco sinais de produto, não a atualidade.</p><p>As notas são indicadores heurísticos, não previsões de conversão. Desconto e comissão são informados pela fonte, sem reconferência de preço na loja. Nichos são estimados pelo título. A diversidade penaliza repetições na lista simulada; ainda não altera posts reais. Apenas candidatos Shopee dos feeds Instagram e Threads; a fila Mercado Livre e as reservas de postagem não entram neste relatório.</p>'+channels+'</main></html>';
}

export function rankingSummary(report){
 const pct=n=>n===null?'—':n+'%';
 const lines=[report.received+' ofertas consultadas, '+report.eligible+' elegíveis. Simulação: nenhuma publicação enviada.'];
 for(const channel of FEED_CHANNELS){
  const c=report.channels[channel];
  lines.push(CHANNEL_NAMES[channel]+': '+c.eligible+' elegíveis novas. Nichos atual/V2: '+c.baseline_stats.known_niches+'/'+c.experimental_stats.known_niches+'; cobertura média atual/V2: '+pct(c.baseline_stats.avg_evidence_pct)+'/'+pct(c.experimental_stats.avg_evidence_pct)+'; ofertas em comum: '+c.overlap+'/'+Math.max(c.baseline.length,c.experimental.length)+'.');
 }
 return lines.join('\n');
}

async function run(){
 const snapshot=await loadRankingSnapshot();
 const report=compareRankings(snapshot.rows,snapshot.seenByChannel,{now:snapshot.now,limit:process.env.SYMBA_RANKING_TOP});
 fs.mkdirSync('ranking-preview',{recursive:true});
 fs.writeFileSync('ranking-preview/index.html',renderRankingHTML(report));
 fs.writeFileSync('ranking-preview/ranking.json',JSON.stringify(report,null,2));
 const summary=rankingSummary(report);
 console.log(summary);
 if(process.env.GITHUB_STEP_SUMMARY)fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY,'## Symba — Ranking 2.0 (simulação)\n\n'+summary.split('\n').map(line=>'- '+line).join('\n')+'\n');
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)run().catch(e=>{console.error(e.message);process.exitCode=1});
