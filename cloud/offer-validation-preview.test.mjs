import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {cents,priceRange,auditCandidates,fetchShopeeSample,classifyCandidate,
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

function mockRead(rows,remoteNodes){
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
  return page(remoteNodes);
 }};
}

test('integração offline: somente GETs no banco e GraphQL de leitura; relatório consistente e escapado',async()=>{
 const mocked=mockRead([row('1:2'),row('1:3'),row('1:4'),row('1:5')],[node(1,2),node(1,3,11,12),node(1,5,0,12)]);
 const report=await buildValidationReport({env,clock,fetchImpl:mocked.fetchImpl});
 assert.equal(report.total,4);
 assert.equal(report.counts.confirmado_catalogo,1);
 assert.equal(report.counts.preco_alterado,1);
 assert.equal(report.counts.nao_encontrado_amostra,1);
 assert.equal(report.counts.dados_invalidos,1);
 assert.equal(Object.values(report.counts).reduce((a,b)=>a+b,0),report.total);
 assert.equal(report.offers[0].selected_by.length,4);
 assert.deepEqual(mocked.calls.map(c=>c.method),['GET','GET','GET','POST']);
 assert.equal(report.sample.pages,1);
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
 const report=await buildValidationReport({env:{...env,SHOPEE_APP_SECRET:undefined},clock,fetchImpl:mocked.fetchImpl});
 assert.equal(report.total,0);
 assert.equal(report.sample,null);
 assert.equal(mocked.calls.length,3);
 assert.equal(Object.values(report.counts).every(n=>n===0),true);
 assert.match(renderValidationHTML(report),/Sem candidatos elegíveis/);
});
