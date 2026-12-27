import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {orderedShopeeCandidates,createLivePriceGuard,selectShopeeFeed,selectionSummary,
 previewFeedSelection,LIVE_PRICE_CANDIDATES_PER_CHANNEL,LIVE_PRICE_REQUEST_LIMIT} from './publish-selection.mjs';

const NOW=Date.parse('2026-12-27T13:00:00Z'),clock=()=>NOW,noWait=async()=>{};
const env={SHOPEE_APP_ID:'12345',SHOPEE_APP_SECRET:'fake-secret'};
const base=(id,extra={})=>({source:'shopee',external_id:id,title:'Cafeteira elétrica',
 price:10,price_max:12,sales:10,rating:1,discount:0,commission:.01,score:95,
 observed_at:new Date(NOW-3600000).toISOString(),affiliate_url:'https://s.shopee.com.br/example',
 image_url:'https://down-br.img.susercontent.com/file/fixture',signals:[],trend_measured:false,...extra});
const high=base('1:2',{title:'Fone Bluetooth',score:40,sales:100000,rating:5,discount:60,commission:.2,
 observed_at:new Date(NOW).toISOString(),trend_measured:true,signals:[{name:'crescimento_vendas',value:1}]});
const low=base('1:1');
const nodeFor=(id,min='10',max='12')=>({shopId:'1',itemId:String(id),priceMin:min,priceMax:max});
const page=(nodes,hasNextPage=false)=>({ok:true,json:async()=>({data:{productOfferV2:{nodes,pageInfo:{hasNextPage}}}})});
const idIn=opts=>/productOfferV2\(itemId:(\d+),/.exec(JSON.parse(opts.body).query)?.[1];
const makeGuard=fetchImpl=>createLivePriceGuard({env,clock,sleepImpl:noWait,fetchImpl});

test('ranking desligado preserva ordem e objetos; V2 reutiliza o ranker e exclui vistos',()=>{
 const rows=[low,high,base('1:3',{source:'mercadolivre'})];
 assert.deepEqual(orderedShopeeCandidates(rows,new Set(),'threads',{now:NOW}),[low,high]);
 const ranked=orderedShopeeCandidates(rows,new Set(),'instagram',{useV2:true,now:NOW});
 assert.deepEqual(ranked,[high,low]);assert.equal(ranked[0],high);
 assert.deepEqual(orderedShopeeCandidates(rows,new Set(['1:2']),'threads',{useV2:true,now:NOW}),[low]);
 assert.deepEqual(orderedShopeeCandidates(rows,new Set(['1:1','1:2']),'threads',{useV2:true,now:NOW}),[]);
 assert.throws(()=>orderedShopeeCandidates(rows,new Set(),'instagram_story',{now:NOW}),/limitada aos feeds/);
});

test('flags independentes: V2 sozinho não usa guard; validação sem V2 conserva ordem',async()=>{
 const seen=new Set();
 const v2=await selectShopeeFeed({offers:[low,high],seen,channel:'instagram',now:NOW,useV2:true,guard:{check:async()=>assert.fail('guard desligado')}});
 assert.equal(v2.offer,high);
 const actual=await selectShopeeFeed({offers:[low,high],seen,channel:'instagram',now:NOW,validatePrice:true,
  guard:makeGuard(async(_url,opts)=>{assert.equal(idIn(opts),'1');return page([nodeFor(1)]);})});
 assert.equal(actual.offer,low);
});

test('rejeita mudanças nos dois limites, escolhe próxima confirmada sem alterar preços, links ou imagem',async()=>{
 const ids=[];
 const guard=makeGuard(async(url,opts)=>{
  assert.equal(url,'https://open-api.affiliate.shopee.com.br/graphql');
  assert.equal(opts.method,'POST');assert.equal(opts.redirect,'error');
  const id=idIn(opts);ids.push(id);
  return page([id==='1'?nodeFor(1,'10','13'):nodeFor(2)]);
 });
 const result=await selectShopeeFeed({offers:[low,high],seen:new Set(),channel:'threads',validatePrice:true,guard,now:NOW});
 assert.deepEqual(ids,['1','2']);
 assert.equal(result.offer,high);
 assert.equal(result.attempts[0].status,'preco_alterado');
 assert.equal(result.attempts[0].delta_max_cents,100);
 assert.equal(result.attempts[1].status,'confirmado_catalogo');
 assert.equal(low.price_max,12);
 assert.equal(result.offer.affiliate_url,high.affiliate_url);
 assert.equal(result.offer.image_url,high.image_url);
 assert.match(selectionSummary(result),/preco_alterado/);
});

test('não confirma outro vendedor, resultado paginado ou faixa conflitante',async()=>{
 const rows=[base('1:1'),base('1:2'),base('1:3'),base('1:4')];
 const guard=makeGuard(async(_url,opts)=>{
  const id=idIn(opts);
  if(id==='1')return page([{...nodeFor(id),shopId:'9'}]);
  if(id==='2')return page([nodeFor(id)],true);
  return page([nodeFor(id),nodeFor(id,'10','13')]);
 });
 const r=await selectShopeeFeed({offers:rows,seen:new Set(),channel:'instagram',validatePrice:true,guard,now:NOW});
 assert.equal(r.offer,null);
 assert.deepEqual(r.attempts.map(a=>a.status),['sem_id_exato','consulta_paginada','conflito_amostra']);
 assert.equal(guard.stats().calls,LIVE_PRICE_CANDIDATES_PER_CHANNEL);
});

test('faixa armazenada inválida não consulta API e nunca reserva o candidato',async()=>{
 const guard=makeGuard(async()=>assert.fail('preço inválido não deve consultar API'));
 const rows=[base('1:1',{price_max:null}),base('1:2',{price_max:9}),base('malformed')];
 const result=await selectShopeeFeed({offers:rows,seen:new Set(),channel:'threads',validatePrice:true,guard,now:NOW});
 assert.equal(result.offer,null);
 assert.equal(guard.stats().calls,0);
 assert.deepEqual(result.attempts.map(a=>a.status),['dados_invalidos','dados_invalidos','dados_invalidos']);
});

test('falha da API interrompe as consultas dos dois feeds; não retorna alternativa sem confirmação',async()=>{
 for(const [bad,code] of [
  [async()=>({ok:false,status:429}),'http_429'],
  [async()=>({ok:true,json:async()=>({errors:[{message:'private-error'}]})}),'graphql_or_schema'],
  [async()=>{throw Error('private-error')},'transport'],
 ]){
  let calls=0;
  const guard=makeGuard(async()=>{calls++;return bad();});
  for(const channel of ['threads','instagram']){
   const result=await selectShopeeFeed({offers:[low,high],seen:new Set(),channel,validatePrice:true,guard,now:NOW});
   assert.equal(result.offer,null);
   assert.equal(result.attempts[0].status,'api_indisponivel');
   assert.equal(result.attempts[0].code,code);
   assert.equal(result.attempts.length,1);
   assert.ok(!JSON.stringify(result).includes('private-error'));
  }
  assert.equal(calls,1);assert.equal(guard.stats().stop_reason,code);
 }
});

test('limite total de seis chamadas, sem retry; pausas de 500 ms entre chamadas',async()=>{
 let calls=0,pauses=0;
 const guard=createLivePriceGuard({env,clock,sleepImpl:async ms=>{pauses++;assert.equal(ms,500);},
  fetchImpl:async()=>{calls++;return page([]);}});
 for(const channel of ['instagram','threads']){
  const result=await selectShopeeFeed({offers:[low,high,base('1:3'),base('1:4')],seen:new Set(),
   channel,validatePrice:true,guard,now:NOW});
  assert.equal(result.offer,null);
  assert.equal(result.attempts.length,3);
 }
 assert.equal(calls,LIVE_PRICE_REQUEST_LIMIT);assert.equal(pauses,calls-1);
 assert.equal((await guard.check(low)).status,'limite_consultas');
 assert.equal(calls,6);
});

test('preview mostra atual, V2 e V2 validado com os mesmos vistos reais',async()=>{
 const channels=[],guard=makeGuard(async(_url,opts)=>page([nodeFor(idIn(opts))]));
 const result=await previewFeedSelection({offers:[low,high],now:NOW,guard,readSeen:async channel=>{
  channels.push(channel);return new Set(channel==='threads'?['1:2']:[]);
 }});
 assert.deepEqual(channels,['threads','instagram']);
 assert.equal(result.channels[0].checked.offer,low);
 assert.equal(result.channels[1].current.offer,low);
 assert.equal(result.channels[1].v2.offer,high);
 assert.equal(result.channels[1].checked.offer,high);
 assert.match(result.summary,/nenhuma publicação ou reserva/);
 assert.match(result.summary,/Mercado Livre não simuladas/);
 assert.equal(result.stats.calls,2);
});

// Exercise the real entry point in an isolated Node process with a deny-by-default
// synthetic fetch. The only accepted write-like call is the mocked reservation,
// which always returns false: no real network, image, Meta, AI or Supabase writes.
const publisherUrl=new URL('./publish.mjs',import.meta.url).href;
function exercisePublisher({flags={},rows=[low,high],mode='confirm',seen={},storyRows=[],mlRows=[]}={}){
 const clean=Object.fromEntries(Object.entries(process.env).filter(([k])=>!/^SYMBA_|^SHOPEE_|^NVIDIA_|^SUPABASE_|^GITHUB_STEP_SUMMARY$/.test(k)));
 const input={rows,mode,seen,storyRows,mlRows,now:NOW,publisherUrl};
 const script=`
const input=${JSON.stringify(input)};
Date.now=()=>input.now;
const calls=[];
const json=value=>({ok:true,status:200,json:async()=>value});
globalThis.fetch=async(url,opts={})=>{
 const u=new URL(url),method=opts.method||'GET';
 let body=opts.body?JSON.parse(opts.body):null;
 const call={host:u.hostname,path:u.pathname,method,channel:u.searchParams.get('channel'),body};
 if(u.hostname==='test.supabase.co'){
  calls.push(call);
  if(u.pathname==='/rest/v1/symba_offers'&&method==='GET')return json(input.rows);
  if(u.pathname==='/rest/v1/symba_publications'&&method==='GET'){
   if(u.searchParams.get('status')==='eq.published')return json(input.storyRows.map(external_id=>({external_id})));
   const ch=u.searchParams.get('channel').replace('eq.','');
   return json((input.seen[ch]||[]).map(external_id=>({external_id})));
  }
  if(u.pathname==='/rest/v1/rpc/symba_ml_candidates'&&method==='POST')return json(input.mlRows);
  if(u.pathname==='/rest/v1/rpc/symba_reserve_publication'&&method==='POST')return json(false);
 }
 if(u.hostname==='open-api.affiliate.shopee.com.br'&&u.pathname==='/graphql'&&method==='POST'){
  const id=/productOfferV2\\(itemId:(\\d+),/.exec(body?.query||'')?.[1];
  calls.push({host:u.hostname,path:u.pathname,method,id});
  if(!id)throw Error('unexpected Shopee query');
  if(input.mode==='error')return {ok:false,status:429};
  const exact={shopId:'1',itemId:id,priceMin:'10',priceMax:input.mode==='changed'||input.mode==='first-changed'&&id==='1'?'13':'12'};
  return json({data:{productOfferV2:{nodes:input.mode==='missing'?[]:[exact],pageInfo:{hasNextPage:false}}}});
 }
 throw Error('unexpected network call '+u.hostname);
};
process.on('beforeExit',()=>console.log('__CALLS__'+JSON.stringify(calls)));
await import(input.publisherUrl);
`;
 const result=spawnSync(process.execPath,['--experimental-strip-types','--input-type=module','-e',script],{
  env:{...clean,SUPABASE_URL:'https://test.supabase.co',SUPABASE_SERVICE_ROLE_KEY:'fake-test-key',
   ...env,SYMBA_REAL_PUBLISH:'true',...flags},encoding:'utf8',timeout:20000});
 assert.equal(result.error,undefined,result.stderr);
 const logs=result.stdout,record=logs.split('\n').find(l=>l.startsWith('__CALLS__'));
 assert.ok(record,logs+'\n'+result.stderr);
 assert.ok(!result.stderr.includes('unexpected network call'),result.stderr);
 return {exit:result.status,logs,calls:JSON.parse(record.slice('__CALLS__'.length)),stderr:result.stderr};
}
const reservations=r=>r.calls.filter(c=>c.path==='/rest/v1/rpc/symba_reserve_publication');
const shopeeCalls=r=>r.calls.filter(c=>c.host==='open-api.affiliate.shopee.com.br');
const writes=r=>r.calls.filter(c=>c.host==='test.supabase.co'&&c.method!=='GET');

test('entrypoint: flags ausentes preservam escolha antiga e não consultam Shopee',()=>{
 const r=exercisePublisher();
 assert.equal(r.exit,0,r.stderr);
 assert.equal(shopeeCalls(r).length,0);
 assert.deepEqual(reservations(r).map(c=>c.body.p_external_id),['1:1','1:1']);
});

test('entrypoint: V2 ligado isoladamente escolhe pelo novo ranking sem API',()=>{
 const r=exercisePublisher({flags:{SYMBA_RANKING_V2_ENABLED:'true'}});
 assert.equal(r.exit,0,r.stderr);
 assert.deepEqual(reservations(r).map(c=>c.body.p_external_id),['1:2','1:2']);
 assert.equal(shopeeCalls(r).length,0);
});

test('entrypoint: preço ligado isoladamente consulta antes da reserva e troca candidato divergente',()=>{
 const r=exercisePublisher({flags:{SYMBA_PRICE_VALIDATION_ENABLED:'true'},mode:'first-changed'});
 assert.equal(r.exit,0,r.stderr);
 const relevant=r.calls.filter(c=>c.host==='open-api.affiliate.shopee.com.br'||c.path==='/rest/v1/rpc/symba_reserve_publication');
 assert.deepEqual(relevant.map(c=>c.id?'check:'+c.id:'reserve:'+c.body.p_external_id),
  ['check:1','check:2','reserve:1:2','check:1','check:2','reserve:1:2']);
});

test('entrypoint: preços alterados não são reservados; não há fallback inseguro',()=>{
 const r=exercisePublisher({flags:{SYMBA_RANKING_V2_ENABLED:'true',SYMBA_PRICE_VALIDATION_ENABLED:'true'},mode:'changed'});
 assert.equal(r.exit,0,r.stderr);
 assert.equal(shopeeCalls(r).length,4);
 assert.equal(writes(r).length,0);
 assert.match(r.logs,/sem reserva/);
});

test('entrypoint: erro da API não reserva, sinaliza falha no job e não repete consulta',()=>{
 const r=exercisePublisher({flags:{SYMBA_PRICE_VALIDATION_ENABLED:'true'},mode:'error'});
 assert.equal(r.exit,1,r.stderr);
 assert.equal(shopeeCalls(r).length,1);
 assert.equal(writes(r).length,0);
 assert.match(r.logs,/api_indisponivel/);
});

test('entrypoint: SIMULAR_SELECAO nunca reserva mesmo se flag real estiver ligada',()=>{
 const r=exercisePublisher({flags:{SYMBA_SELECTION_PREVIEW:'true'}});
 assert.equal(r.exit,0,r.stderr);
 assert.equal(writes(r).length,0);
 assert.equal(shopeeCalls(r).length,2);
 assert.match(r.logs,/ranking atual/);
 assert.match(r.logs,/ranking V2/);
 assert.match(r.logs,/nenhuma publicação ou reserva/);
});

test('entrypoint: SIMULAR tradicional não consulta Shopee nem histórico com flags ativas',()=>{
 const r=exercisePublisher({flags:{SYMBA_REAL_PUBLISH:'false',SYMBA_RANKING_V2_ENABLED:'true',SYMBA_PRICE_VALIDATION_ENABLED:'true'}});
 assert.equal(r.exit,0,r.stderr);
 assert.equal(r.calls.length,1);
 assert.equal(writes(r).length,0);
 assert.equal(shopeeCalls(r).length,0);
});

test('entrypoint: Story conserva seleção por histórico e não valida preço nem ranking V2',()=>{
 const r=exercisePublisher({flags:{SYMBA_STORY_ONLY:'true',SYMBA_RANKING_V2_ENABLED:'true',SYMBA_PRICE_VALIDATION_ENABLED:'true'},storyRows:['1:1','1:2']});
 assert.equal(r.exit,0,r.stderr);
 assert.equal(shopeeCalls(r).length,0);
 assert.deepEqual(reservations(r).map(c=>[c.body.p_channel,c.body.p_external_id]),[['instagram_story','1:1']]);
});

test('entrypoint: preferência de ML no Threads permanece; somente Instagram consulta Shopee',()=>{
 const ml={id:'56fa5591-86f4-4eed-ac4b-ebe20d3bff38',title:'Fone ML',price:129.9,
  affiliate_url:'https://meli.la/example',image_url:'https://http2.mlstatic.com/photo.webp',
  channels:['threads'],status:'approved',official_confirmed:true,
  checked_at:new Date(NOW-3600000).toISOString(),reviewed_at:new Date(NOW-1000).toISOString()};
 const r=exercisePublisher({flags:{SYMBA_ML_THREADS_ENABLED:'true',SYMBA_RANKING_V2_ENABLED:'true',SYMBA_PRICE_VALIDATION_ENABLED:'true'},mlRows:[ml]});
 assert.equal(r.exit,0,r.stderr);
 assert.deepEqual(reservations(r).map(c=>[c.body.p_channel,c.body.p_source,c.body.p_external_id]),[['threads','mercadolivre',ml.id],['instagram','shopee','1:2']]);
 assert.equal(shopeeCalls(r).length,1);
});
