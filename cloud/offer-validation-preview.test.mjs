import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {cents,priceRange,auditCandidates,fetchShopeeSample,fetchShopeeItem,classifyCandidate,resolveSampleMisses,
 buildValidationReport,renderValidationHTML,validationSummary,STATUS} from './offer-validation-preview.mjs';
import {compareRankings} from './ranking-v2.mjs';

const NOW=Date.parse('2026-12-27T13:00:00Z'), clock=()=>NOW;
const env={SUPABASE_URL:'https://test.supabase.co',SUPABASE_SERVICE_ROLE_KEY:'fake-service-key',
 SHOPEE_APP_ID:'12345',SHOPEE_APP_SECRET:'fake-secret',SYMBA_VALIDATION_TOP:'10'};
const at=new Date(NOW-60000).toISOString();
const node=(shopId,itemId,priceMin='10.00',priceMax='12.00')=>({shopId,itemId,priceMin,priceMax});
const json=value=>({ok:true,json:async()=>value});
const page=(nodes,hasNextPage=false)=>json({data:{productOfferV2:{nodes,pageInfo:{hasNextPage}}}});
const row=(id,overrides={})=>({source:'shopee',external_id:id,title:'Fone <teste> & acessório',
 price:10,price_max:12,sales:400,rating:4.9,discount:30,commission:0.08,score:70,
 observed_at:at,image_url:'https://down-br.img.susercontent.com/file/abc',
 affiliate_url:'https://s.shopee.com.br/EXAMPLE',...overrides});
const candidate=(overrides={})=>({external_id:'1:2',title:'Fone',stored:priceRange(10,12),...overrides});
const hit=(min,max,conflict=false)=>new Map([['1:2',{range:priceRange(min,max),checked_at:at,conflict}]]);

test('centavos exatos: aceita números e decimais válidos, rejeita dados ambíguos',()=>{
 for(const [value,expected] of [[10,1000],['12.3400',1234],['0.01',1],[19.99,1999],['1.20',120],['001.2',120]])assert.equal(cents(value),expected);
 for(const value of [null,undefined,'',true,[],0,-1,'-1','1,50','1e2','1.001','1.2x',NaN,Infinity,1e30,'90071992547410.00'])assert.equal(cents(value),null,String(value));
 assert.equal(priceRange(12,10).valid,false);
 assert.equal(priceRange(10,null).valid,false);
 assert.equal(priceRange(10,10).valid,true);
});

test('união das seleções mantém posição por ranking e canal, sem duplicar produtos',()=>{
 const ranking=compareRankings([row('1:2'),row('1:3')],{instagram:['1:3'],threads:['1:2']},{now:NOW,limit:10});
 const entries=auditCandidates(ranking);
 assert.equal(entries.length,2);
 assert.deepEqual(entries.find(c=>c.external_id==='1:2').selected_by,[
  {channel:'instagram',ranking:'baseline',rank:1},{channel:'instagram',ranking:'experimental',rank:1},
 ]);
 assert.equal(entries.find(c=>c.external_id==='1:3').selected_by.length,2);
 assert.equal(entries[0].affiliate_url,undefined);
});

test('só confirma quando a faixa mínima e máxima coincidem',()=>{
 const exact=classifyCandidate(candidate(),hit('10.0000','12'));
 assert.equal(exact.status,'confirmado_catalogo');
 assert.equal(exact.delta_min_cents,0);
 assert.equal(exact.delta_max_cents,0);
 const maxOnly=classifyCandidate(candidate(),hit('10','13'));
 assert.equal(maxOnly.status,'preco_alterado');
 assert.equal(maxOnly.delta_max_cents,100);
 assert.equal(maxOnly.direction,'subiu');
});

test('queda e variação mista são classificadas sem arredondar a diferença',()=>{
 const down=classifyCandidate(candidate(),hit('9.99',12));
 assert.equal(down.direction,'caiu');
 assert.equal(down.delta_min_cents,-1);
 const mixed=classifyCandidate(candidate(),hit(9,13));
 assert.equal(mixed.direction,'faixa_mista');
 assert.equal(mixed.delta_max_cents,100);
});

test('ausência do ID nunca é interpretada como indisponibilidade ou outro vendedor',()=>{
 const result=classifyCandidate(candidate(),new Map([['9:2',{range:priceRange(10,12)}]]));
 assert.equal(result.status,'nao_encontrado_amostra');
 assert.equal(result.current,null);
 assert.equal(result.delta_min_cents,null);
 assert.match(result.reason,/disponibilidade desconhecida/);
});

test('IDs, faixa inválida e preços inconsistentes não ganham confirmação',()=>{
 assert.equal(classifyCandidate(candidate({external_id:'invalid'}),hit(10,12)).status,'dados_invalidos');
 assert.equal(classifyCandidate(candidate({stored:priceRange(10,null)}),hit(10,12)).status,'dados_invalidos');
 assert.equal(classifyCandidate(candidate(),hit(10,9)).status,'dados_invalidos');
 assert.equal(classifyCandidate(candidate(),hit(10,null)).status,'dados_invalidos');
 assert.equal(classifyCandidate(candidate(),hit(10,12,true)).status,'conflito_amostra');
});

test('consulta oficial assinada, limitada a três páginas, sem URLs de afiliado',async()=>{
 let calls=0;
 const sample=await fetchShopeeSample({env,clock,fetchImpl:async(url,opts)=>{
  calls++;
  assert.equal(url,'https://open-api.affiliate.shopee.com.br/graphql');
  assert.equal(opts.method,'POST');
  assert.equal(opts.redirect,'error');
  assert.equal(JSON.parse(opts.body).query,
   '{productOfferV2(listType:2,sortType:2,page:'+calls+',limit:50){nodes{itemId shopId priceMin priceMax} pageInfo{hasNextPage}}}');
  const timestamp=Math.floor(NOW/1000);
  const signature=crypto.createHash('sha256').update(env.SHOPEE_APP_ID+timestamp+opts.body+env.SHOPEE_APP_SECRET).digest('hex');
  assert.equal(opts.headers.Authorization,'SHA256 Credential='+env.SHOPEE_APP_ID+', Timestamp='+timestamp+', Signature='+signature);
  return page([node(1,calls)],true);
 }});
 assert.equal(calls,3);
 assert.equal(sample.meta.pages,3);
 assert.equal(sample.meta.has_next_page,true);
 assert.equal(sample.meta.unique_ids,3);
});

test('paginação termina cedo e deduplicação detecta divergências e IDs inválidos',async()=>{
 let calls=0;
 const sample=await fetchShopeeSample({env,clock,fetchImpl:async()=>++calls===1
  ?page([node(1,2),node(1,3),node(0,5),node(1,Number.MAX_SAFE_INTEGER+1)],true)
  :page([node('1','2',10,13),node('1','3',10,12),node('1','9007199254740993')])});
 assert.equal(calls,2);
 assert.equal(sample.meta.has_next_page,false);
 assert.equal(sample.meta.rows,7);
 assert.equal(sample.meta.invalid_ids,2);
 assert.equal(sample.meta.unique_ids,3);
 assert.equal(sample.byId.get('1:2').conflict,true);
 assert.equal(sample.byId.get('1:3').conflict,false);
 assert.ok(sample.byId.has('1:9007199254740993'));
});

test('erro HTTP, GraphQL, transporte, schema ou credenciais aborta sem conclusão parcial',async()=>{
 const broken=[
  async()=>({ok:false,status:429}),
  async()=>json({errors:[{message:'SECRET SHOULD NOT LEAK'}],data:null}),
  async()=>{throw Error('SECRET SHOULD NOT LEAK')},
  async()=>json({data:{productOfferV2:{nodes:[]}}}),
  async()=>({ok:true,json:async()=>{throw Error('SECRET SHOULD NOT LEAK')}}),
  async()=>page(Array.from({length:51},()=>node(1,2))),
 ];
 for(const fetchImpl of broken)await assert.rejects(fetchShopeeSample({env,clock,fetchImpl}),e=>!e.message.includes('SECRET SHOULD NOT LEAK')&&/Shopee/.test(e.message));
 let calls=0;
 await assert.rejects(fetchShopeeSample({env,clock,fetchImpl:async()=>++calls===1?page([node(1,2)],true):({ok:false,status:500})}),/HTTP 500/);
 assert.equal(calls,2);
 await assert.rejects(fetchShopeeSample({env:{},clock,fetchImpl:async()=>assert.fail('não consultar')}),/credenciais Shopee/);
});

function mockRead(rows,remoteNodes,individual=async()=>page([])){
 const calls=[];
 return {calls,fetchImpl:async(url,opts)=>{
  const u=new URL(url);
  calls.push({host:u.hostname,path:u.pathname,method:opts.method});
  if(u.hostname==='test.supabase.co'){
   assert.equal(opts.method,'GET');
   assert.equal(opts.redirect,'error');
   assert.equal(opts.headers.apikey,env.SUPABASE_SERVICE_ROLE_KEY);
   if(u.pathname==='/rest/v1/symba_offers')return json(rows);
   if(u.pathname==='/rest/v1/symba_publications')return json([]);
   assert.fail('unexpected database path');
  }
  assert.equal(u.href,'https://open-api.affiliate.shopee.com.br/graphql');
  assert.equal(opts.method,'POST');
  const {query}=JSON.parse(opts.body);
  if(query.includes('productOfferV2(itemId:'))return individual(query,opts);
  return page(remoteNodes);
 }};
}

test('integração offline: somente GETs no banco e GraphQL de leitura; relatório consistente e escapado',async()=>{
 const mocked=mockRead([row('1:2'),row('1:3'),row('1:4'),row('1:5')],[node(1,2),node(1,3,11,12),node(1,5,0,12)]);
 const report=await buildValidationReport({env,clock,fetchImpl:mocked.fetchImpl,sleepImpl:async()=>{}});
 assert.equal(report.total,4);
 assert.equal(report.counts.confirmado_catalogo,1);
 assert.equal(report.counts.preco_alterado,1);
 assert.equal(report.counts.nao_encontrado_amostra,1);
 assert.equal(report.counts.dados_invalidos,1);
 assert.equal(Object.values(report.counts).reduce((a,b)=>a+b,0),report.total);
 assert.equal(report.offers[0].selected_by.length,4);
 assert.deepEqual(mocked.calls.map(c=>c.method),['GET','GET','GET','POST','POST']);
 assert.equal(report.sample.pages,1);
 assert.equal(report.individual.attempted,1);
 assert.equal(report.individual.no_match,1);
 assert.equal(report.initial_counts.nao_encontrado_amostra,1);
 const html=renderValidationHTML(report), serialized=JSON.stringify(report);
 assert.match(html,/Fone &lt;teste&gt; &amp; acessório/);
 assert.match(html,/não significa indisponibilidade/);
 assert.match(validationSummary(report),/não checkout/);
 for(const token of [env.SUPABASE_SERVICE_ROLE_KEY,env.SHOPEE_APP_SECRET,'https://s.shopee.com.br/EXAMPLE','https://down-br.img.susercontent.com']) {
  assert.ok(!html.includes(token));assert.ok(!serialized.includes(token));
 }
 assert.equal(Object.keys(report.counts).length,Object.keys(STATUS).length);
});

test('zero candidatos gera relatório vazio e não consulta Shopee',async()=>{
 const mocked=mockRead([],[]);
 const report=await buildValidationReport({env:{...env,SHOPEE_APP_SECRET:undefined},clock,fetchImpl:mocked.fetchImpl,sleepImpl:async()=>{}});
 assert.equal(report.total,0);
 assert.equal(report.sample,null);
 assert.equal(mocked.calls.length,3);
 assert.equal(Object.values(report.counts).every(n=>n===0),true);
 assert.match(renderValidationHTML(report),/Sem candidatos elegíveis/);
});

const noWait=async()=>{};
const initialMisses=(ids)=>ids.map(id=>candidate({external_id:id}));
const stage=(entries,fetchImpl,sleepImpl=noWait)=>resolveSampleMisses(entries,entries.map(c=>classifyCandidate(c,new Map())),{env,clock,fetchImpl,sleepImpl});

test('consulta individual assinada usa itemId Int64 exato, sem perder precisão',async()=>{
 const target='1:9007199254740993';
 const result=await fetchShopeeItem(target,{env,clock,fetchImpl:async(url,opts)=>{
  assert.equal(url,'https://open-api.affiliate.shopee.com.br/graphql');
  assert.equal(opts.method,'POST');assert.equal(opts.redirect,'error');
  assert.equal(JSON.parse(opts.body).query,'{productOfferV2(itemId:9007199254740993,page:1,limit:10){nodes{itemId shopId priceMin priceMax} pageInfo{hasNextPage}}}');
  const timestamp=Math.floor(NOW/1000);
  const sig=crypto.createHash('sha256').update(env.SHOPEE_APP_ID+timestamp+opts.body+env.SHOPEE_APP_SECRET).digest('hex');
  assert.equal(opts.headers.Authorization,'SHA256 Credential='+env.SHOPEE_APP_ID+', Timestamp='+timestamp+', Signature='+sig);
  return page([node('1','9007199254740993','10','12')]);
 }});
 assert.equal(result.state,'encontrado');
 assert.equal(result.hit.range.min_cents,1000);
 assert.equal(result.matching,1);
});

test('valida os dois IDs e nunca envia filtro malformado ou fora do Int64',async()=>{
 for(const id of ['1:2) { __schema','1:2\n','1:9223372036854775808','0:2','1:0002','x:2','1:2:3','1:2e3',null]){
  await assert.rejects(fetchShopeeItem(id,{env,clock,fetchImpl:async()=>assert.fail('ID inválido não pode gerar chamada')}),/ID inválido/);
  assert.equal(classifyCandidate(candidate({external_id:id}),new Map()).status,'dados_invalidos');
 }
 for(const nodes of [[node('9','2')],[node('1','3')],[node(1,Number.MAX_SAFE_INTEGER+1)],[]]){
  const result=await fetchShopeeItem('1:2',{env,clock,fetchImpl:async()=>page(nodes)});
  assert.equal(result.state,'sem_id_exato');
  assert.equal(result.hit,undefined);
 }
});

test('resposta paginada da consulta individual continua inconclusiva mesmo com ID exato',async()=>{
 const entries=initialMisses(['1:2']);
 const r=await stage(entries,async()=>page([node(1,2)],true));
 assert.equal(r.meta.paginated,1);
 assert.equal(r.meta.resolved_prices,0);
 assert.equal(r.offers[0].status,'nao_encontrado_amostra');
 assert.equal(r.offers[0].individual_check.state,'paginada');
 assert.equal(r.offers[0].current,null);
});

test('IDs iguais retornados com preços diferentes ou dados inválidos não contam como faixa verificada',async()=>{
 const entries=initialMisses(['1:2','1:3']);
 let calls=0;
 const r=await stage(entries,async()=>++calls===1?page([node(1,2),node(1,2,11,12)]):page([node(1,3,null,12)]));
 assert.equal(r.meta.exact_matches,2);
 assert.equal(r.meta.resolved_prices,0);
 assert.equal(r.offers[0].status,'conflito_amostra');
 assert.equal(r.offers[1].status,'dados_invalidos');
 assert.equal(r.offers[0].checked_via,'individual');
});

test('máximo 10 consultas sequenciais, pausa entre chamadas e sem repetir candidatos',async()=>{
 const entries=initialMisses(Array.from({length:13},(_,i)=>'1:'+(i+1)));
 const order=[],ids=new Set();
 const r=await stage(entries,async(_url,opts)=>{
  order.push('request');
  const id=/itemId:(\d+)/.exec(JSON.parse(opts.body).query)[1];
  assert.ok(!ids.has(id));ids.add(id);
  return page([node(1,id)]);
 },async ms=>{assert.equal(ms,500);order.push('wait');});
 assert.equal(r.meta.attempted,10);
 assert.equal(r.meta.resolved_prices,10);
 assert.equal(r.meta.skipped_limit,3);
 assert.equal(ids.size,10);
 assert.deepEqual(order,Array.from({length:10},()=>['wait','request']).flat());
 assert.equal(r.offers[10].individual_check.state,'nao_executada_limite');
 assert.equal(r.offers[10].status,'nao_encontrado_amostra');
});

test('interrompe fallback após primeira falha (HTTP 429, GraphQL, timeout ou schema) e preserva acertos da amostra',async()=>{
 const entries=initialMisses(['1:2','1:3','1:4','1:5']);
 const initial=entries.map((e,i)=>classifyCandidate(e,i===0?hit(10,12):new Map()));
 for(const [errorResponse,code] of [
  [async()=>({ok:false,status:429}),'http_429'],
  [async()=>json({errors:[{message:'do-not-leak'}]}),'graphql_or_schema'],
  [async()=>{throw Error('do-not-leak')},'transport'],
  [async()=>json({data:{productOfferV2:{nodes:[]}}}),'graphql_or_schema'],
  [async()=>({ok:true,json:async()=>{throw Error('do-not-leak')}}),'invalid_json'],
 ]){
  let calls=0;
  const r=await resolveSampleMisses(entries,initial,{env,clock,sleepImpl:noWait,fetchImpl:async()=>{
   calls++;
   if(calls===1)return page([node(1,3,11,12)]);
   return errorResponse();
  }});
  assert.equal(calls,2);assert.equal(r.meta.errors,1);
  assert.equal(r.meta.stop_reason,code);
  assert.equal(r.meta.skipped_after_error,1);
  assert.equal(r.offers[0].status,'confirmado_catalogo');
  assert.equal(r.offers[0].checked_via,'amostra');
  assert.equal(r.offers[1].status,'preco_alterado');
  assert.equal(r.offers[1].checked_via,'individual');
  assert.equal(r.offers[2].individual_check.state,'erro');
  assert.equal(r.offers[3].individual_check.state,'nao_executada_apos_erro');
  assert.ok(!JSON.stringify(r).includes('do-not-leak'));
 }
});

test('integração: compara cobertura antes/depois; só consulta os ausentes, sem chamadas de publicação',async()=>{
 const mocked=mockRead([row('1:2'),row('1:3'),row('1:4')],[node(1,2)],async query=>{
  if(query.includes('itemId:3,'))return page([node(1,3)]);
  if(query.includes('itemId:4,'))return page([node(1,4,9,12)]);
  assert.fail('produto presente na amostra não pode ser consultado novamente');
 });
 const report=await buildValidationReport({env,clock,sleepImpl:noWait,fetchImpl:mocked.fetchImpl});
 assert.equal(report.version,'symba-sala-de-quebra-shadow-v2');
 assert.equal(report.total,3);
 assert.equal(report.initial_counts.confirmado_catalogo,1);
 assert.equal(report.initial_counts.nao_encontrado_amostra,2);
 assert.equal(report.counts.confirmado_catalogo,2);
 assert.equal(report.counts.preco_alterado,1);
 assert.equal(report.counts.nao_encontrado_amostra,0);
 assert.equal(report.individual.resolved_prices,2);
 assert.equal(report.individual.attempted,2);
 assert.equal(report.offers.find(o=>o.external_id==='1:4').direction,'caiu');
 assert.equal(report.offers.find(o=>o.external_id==='1:4').initial_status,'nao_encontrado_amostra');
 assert.deepEqual(mocked.calls.map(c=>c.method),['GET','GET','GET','POST','POST','POST']);
 assert.match(validationSummary(report),/1 → 3 de 3/);
 assert.match(renderValidationHTML(report),/1 → 3 de 3/);
});

test('amostra completa em relação aos candidatos não gera nenhuma chamada individual',async()=>{
 const mocked=mockRead([row('1:2')],[node(1,2)],async()=>assert.fail('não consultar'));
 const report=await buildValidationReport({env,clock,sleepImpl:noWait,fetchImpl:mocked.fetchImpl});
 assert.equal(report.individual.eligible,0);
 assert.equal(report.individual.attempted,0);
 assert.deepEqual(report.initial_counts,report.counts);
});

test('relatório parcial deixa falha do filtro visível sem expor credenciais nem marcar falta de estoque',async()=>{
 const mocked=mockRead([row('1:2'),row('1:3')],[node(1,2)],
  async()=>json({errors:[{message:'private-provider-error fake-secret'}]}));
 const report=await buildValidationReport({env,clock,sleepImpl:noWait,fetchImpl:mocked.fetchImpl});
 assert.equal(report.individual.stop_reason,'graphql_or_schema');
 assert.equal(report.counts.confirmado_catalogo,1);
 assert.equal(report.counts.nao_encontrado_amostra,1);
 for(const output of [validationSummary(report),renderValidationHTML(report)]){
  assert.match(output,/ATENÇÃO: etapa individual interrompida/);
  assert.ok(!output.includes('fake-secret'));
  assert.ok(!output.includes('private-provider-error'));
 }
});

test('falha na amostra inicial não inicia a consulta individual nem produz relatório parcial',async()=>{
 let calls=0;
 const mocked=mockRead([row('1:2')],[]);
 await assert.rejects(buildValidationReport({env,clock,sleepImpl:noWait,fetchImpl:async(url,opts)=>{
  if(new URL(url).hostname==='test.supabase.co')return mocked.fetchImpl(url,opts);
  calls++;
  if(calls===1)return page([node(1,2)],true);
  if(calls===2)return {ok:false,status:503};
  assert.fail('não iniciar consulta individual após falha da amostra');
 }}),/HTTP 503/);
 assert.equal(calls,2);
});
