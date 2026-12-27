import test from 'node:test';
import assert from 'node:assert/strict';
import {WEIGHTS,eligibleFeed,scoreV2,classifyOffer,diversifyCandidates,compareRankings,rankingStats} from './ranking-v2.mjs';
import {loadRankingSnapshot,renderRankingHTML,rankingSummary} from './ranking-preview.mjs';

const NOW=Date.parse('2026-12-27T14:00:00Z');
const offer=(id='1:1',extra={})=>({
 source:'shopee',external_id:id,title:'Cafeteira Elétrica',price:89.9,price_max:99.9,
 sales:1000,rating:4.7,discount:35,commission:0.05,score:80,evidence_weight:70,
 observed_at:new Date(NOW-3600000).toISOString(),
 affiliate_url:'https://s.shopee.com.br/exemplo',image_url:'https://down-br.img.susercontent.com/file/fixture',
 trend_measured:false,signals:[],...extra,
});
const signal=value=>({name:'crescimento_vendas',weight:25,value});

test('weights form a 100 point score and missing data cannot produce a perfect score',()=>{
 assert.equal(Object.values(WEIGHTS).reduce((a,b)=>a+b,0),100);
 assert.equal(scoreV2({},NOW).score,0);
 const onlyDiscount=scoreV2({discount:60},NOW);
 assert.equal(onlyDiscount.score,15);
 assert.equal(onlyDiscount.evidence_weight,15);
 assert.equal(onlyDiscount.evidence_pct,18);
 assert.equal(onlyDiscount.trend_measured,false);
 assert.equal(scoreV2({sales:1e5,discount:60,rating:5,commission:.2,trend_measured:true,signals:[signal(1)],observed_at:new Date(NOW).toISOString()},NOW).score,100);
});

test('growth is counted only from one valid stored measurement, not cumulative sales',()=>{
 const no=scoreV2(offer('1:1',{sales:100000,signals:[signal(1)]}),NOW);
 assert.equal(no.trend_measured,false);
 const yes=scoreV2(offer('1:1',{sales:100000,trend_measured:true,signals:[signal(1)]}),NOW);
 assert.equal(yes.trend_measured,true);
 assert.equal(yes.score-no.score,25);
 for(const signals of [[],[signal(1.1)],[signal(-.1)],[signal(null)],[signal(0.3),signal(0.9)],[{name:'wrong',value:1}]]){
  assert.equal(scoreV2(offer('1:1',{trend_measured:true,signals}),NOW).trend_measured,false);
 }
 assert.equal(scoreV2(offer('1:1',{trend_measured:true,signals:[signal(0)]}),NOW).trend_measured,true);
});

test('invalid numbers and unrated products do not invent points; reported zero discount is observed',()=>{
 const r=scoreV2({sales:'Infinity',discount:150,rating:0,commission:2,observed_at:'bad'},NOW);
 assert.equal(r.score,0);
 assert.equal(r.evidence_pct,0);
 assert.equal(scoreV2({discount:0,commission:0},NOW).evidence_weight,20);
 const s=scoreV2({sales:' ',rating:true,discount:'',commission:null},NOW);
 assert.equal(s.score,0);
 assert.equal(s.evidence_weight,0);
});

test('freshness contributes up to 15 points but is not evidence of demand',()=>{
 const fresh=scoreV2({observed_at:new Date(NOW).toISOString()},NOW);
 const halfway=scoreV2({observed_at:new Date(NOW-12*3600000).toISOString()},NOW);
 const old=scoreV2({observed_at:new Date(NOW-25*3600000).toISOString()},NOW);
 assert.deepEqual([fresh.score,halfway.score,old.score],[15,8,0]);
 assert.equal(fresh.evidence_pct,0);
});

test('eligibility mirrors the recent Shopee feed and rejects bad domains or invalid data',()=>{
 assert.equal(eligibleFeed(offer(),NOW),true);
 for(const bad of [
  {source:'mercadolivre'},{external_id:''},{title:' '},{price:0},{sales:'Infinity'},{score:null},
  {image_url:'https://shopee.com.br.evil.example/a'},{image_url:'http://down-br.img.susercontent.com/a'},
  {affiliate_url:'https://s.shopee.com.br.evil.example/x'},{affiliate_url:'https://user@s.shopee.com.br/x'},
  {affiliate_url:'https://s.shopee.com.br/'+'x'.repeat(240)},
  {observed_at:new Date(NOW-86400001).toISOString()},{observed_at:new Date(NOW+60001).toISOString()},
 ]){
  assert.equal(eligibleFeed(offer('1:1',bad),NOW),false,JSON.stringify(bad));
 }
 assert.equal(eligibleFeed(offer('1:1',{observed_at:new Date(NOW-86400000).toISOString()}),NOW),true);
});

test('reuse existing title classification without fetching third-party sites; preserve ambiguous matches',()=>{
 assert.equal(classifyOffer('Fone Bluetooth JBL').group,'tecnologia');
 assert.equal(classifyOffer('Cama para cachorro pet').group,'pet');
 assert.equal(classifyOffer('Cafeteira Elétrica').group,'casa');
 assert.equal(classifyOffer('Perfume e hidratante').group,'beleza');
 assert.equal(classifyOffer('Lego brinquedo infantil').group,'infantil');
 const ambiguous=classifyOffer('Cama Pet com travesseiro');
 assert.ok(ambiguous.matches.includes('pet')&&ambiguous.matches.includes('casa'));
 assert.equal(classifyOffer('ZXQWRT').group,'outros');
});

function candidate(external_id,score,group,seller,title){
 return {external_id,score,legacy_score:score,evidence_pct:80,sales:100,seller,title,category:{group},trend_measured:false};
}
test('soft reranking favors relevant diversity after the first choice, with explicit penalties',()=>{
 const a=candidate('1:1',90,'tecnologia','1','Fone Bluetooth'),
  b=candidate('1:2',89,'tecnologia','1','Fone Bluetooth'),
  c=candidate('2:1',86,'casa','2','Cafeteira'),
  d=candidate('3:1',55,'pet','3','Ração');
 const result=diversifyCandidates([b,c,d,a],4);
 assert.deepEqual(result.map(r=>r.external_id),['1:1','2:1','1:2','3:1']);
 assert.deepEqual(result[2].penalties,{nicho:5,vendedor:4,titulo_repetido:10});
 assert.equal(result[2].adjusted_score,70);
 assert.equal(result[0].adjusted_score,90);
 // Scores remain nonnegative and no hard category ban.
 assert.equal(result.length,4);
 assert.equal(rankingStats(result).known_niches,3);
});

test('unknown sellers and unclassified titles are not falsely penalized as one category or seller',()=>{
 const a=candidate('external-a',80,'outros',null,'ZXQWRT');
 const b=candidate('external-b',79,'outros',null,'YYYZZ');
 const result=diversifyCandidates([a,b],2);
 assert.deepEqual(result[1].penalties,{nicho:0,vendedor:0,titulo_repetido:0});
 assert.equal(rankingStats(result).known_niches,0);
 assert.equal(rankingStats(result).unique_sellers,0);
});

test('both rankings use exactly the same fresh candidate pool and respect per-channel seen IDs',()=>{
 const sparse=offer('1:1',{score:99,title:'Fone Bluetooth',sales:10,rating:null,discount:60,commission:null});
 const stronger=offer('2:1',{score:74,title:'Cafeteira Elétrica',sales:50000,rating:4.9,discount:30,commission:0.1,trend_measured:true,signals:[signal(.85)]});
 const pet=offer('3:1',{score:70,title:'Ração para gato',sales:4000});
 const invalid=offer('4:1',{score:100,observed_at:'2020-01-01T00:00:00Z'});
 const r=compareRankings([sparse,stronger,pet,invalid],{instagram:['3:1'],threads:['1:1']},{now:NOW,limit:10});
 assert.equal(r.received,4);
 assert.equal(r.eligible,3);
 assert.equal(r.ineligible,1);
 assert.deepEqual(r.channels.instagram.baseline.map(x=>x.external_id),['1:1','2:1']);
 assert.deepEqual(r.channels.instagram.experimental.map(x=>x.external_id),['2:1','1:1']);
 assert.deepEqual(r.channels.threads.baseline.map(x=>x.external_id),['2:1','3:1']);
 assert.equal(r.channels.instagram.excluded_seen,1);
 assert.equal(r.channels.threads.excluded_seen,1);
 assert.equal(r.channels.instagram.overlap,2);
 assert.ok(!JSON.stringify(r).includes(sparse.affiliate_url));
 assert.ok(!JSON.stringify(r).includes(sparse.image_url));
});

test('deterministic tie break, duplicate ID handling, empty pool and bounded list size',()=>{
 const rows=[offer('2:1'),offer('1:1'),offer('1:1')];
 const a=compareRankings(rows,{threads:['1:1','2:1']},{now:NOW,limit:100});
 const b=compareRankings(rows,{threads:['1:1','2:1']},{now:NOW,limit:100});
 assert.deepEqual(a,b);
 assert.equal(a.duplicate_ids,1);
 assert.equal(a.limit,30);
 assert.deepEqual(a.channels.instagram.baseline.map(x=>x.external_id),['1:1','2:1']);
 assert.deepEqual(a.channels.threads.experimental,[]);
 assert.equal(a.channels.threads.experimental_stats.avg_evidence_pct,null);
 assert.equal(compareRankings([],{}, {now:NOW,limit:'1'}).limit,1);
});

test('shadow reads only expected GET queries and paginates the already-seen history',async()=>{
 const calls=[];
 const snapshot=await loadRankingSnapshot({now:NOW,env:{SUPABASE_URL:'https://fixture.supabase.co',SUPABASE_SERVICE_ROLE_KEY:'fake-key'},fetchImpl:async(url,opts)=>{
  assert.equal(url.origin,'https://fixture.supabase.co');
  assert.equal(opts.method,'GET');
  assert.equal(opts.redirect,'error');
  assert.ok(opts.signal instanceof AbortSignal);
  assert.equal(opts.headers.apikey,'fake-key');
  calls.push(url);
  if(url.pathname==='/rest/v1/symba_offers'){
   assert.equal(url.searchParams.get('source'),'eq.shopee');
   assert.equal(url.searchParams.get('order'),'score.desc.nullslast,sales.desc.nullslast');
   assert.equal(url.searchParams.get('limit'),'1000');
   assert.equal(url.searchParams.get('observed_at'),'gte.'+new Date(NOW-86400000).toISOString());
   return Response.json([offer('1:1')]);
  }
  assert.equal(url.pathname,'/rest/v1/symba_publications');
  assert.equal(url.searchParams.get('source'),'eq.shopee');
  const channel=url.searchParams.get('channel'),offset=url.searchParams.get('offset');
  if(channel==='eq.instagram'&&offset==='0')return Response.json(Array.from({length:1000},(_,i)=>({external_id:'history:'+i})));
  if(channel==='eq.instagram'&&offset==='1000')return Response.json([{external_id:'last:1'}]);
  if(channel==='eq.threads'&&offset==='0')return Response.json([{external_id:'1:1'}]);
  assert.fail('Unexpected GET '+url.pathname);
 }});
 assert.equal(calls.length,4);
 assert.equal(snapshot.seenByChannel.instagram.length,1001);
 assert.deepEqual(snapshot.seenByChannel.threads,['1:1']);
 assert.equal(snapshot.rows.length,1);
});

test('unsafe Supabase endpoint, failed response, and malformed history stop rather than publish',async()=>{
 const fetchNever=async()=>assert.fail('Unexpected network request');
 await assert.rejects(loadRankingSnapshot({env:{SUPABASE_URL:'https://fixture.supabase.co.evil.example',SUPABASE_SERVICE_ROLE_KEY:'fake'},fetchImpl:fetchNever}),/inválida/);
 const env={SUPABASE_URL:'https://fixture.supabase.co',SUPABASE_SERVICE_ROLE_KEY:'fake'};
 await assert.rejects(loadRankingSnapshot({env,fetchImpl:async()=>new Response('secret response',{status:401})}),/HTTP 401/);
 await assert.rejects(loadRankingSnapshot({env,fetchImpl:async(url)=>Response.json(url.pathname.endsWith('symba_offers')?[offer()]:[{external_id:null}])}),/histórico inválido/);
});

test('HTML encodes untrusted titles, explains missing signals and is clearly simulated',()=>{
 const r=compareRankings([offer('1:1',{title:'<script>alert("x")</script> Cafeteira'})],{}, {now:NOW});
 const html=renderRankingHTML(r),summary=rankingSummary(r);
 assert.ok(html.includes('Simulação · nenhuma publicação enviada'));
 assert.ok(html.includes('&lt;script&gt;'));
 assert.ok(!html.includes('<script>alert'));
 assert.ok(html.includes('não medido'));
 assert.ok(html.includes('Ranking atual'));
 assert.ok(html.includes('Ranking V2 simulado'));
 assert.ok(!html.includes(offer().affiliate_url));
 assert.ok(summary.includes('nenhuma publicação enviada'));
});
