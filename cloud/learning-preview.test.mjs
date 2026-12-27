import test from 'node:test';
import assert from 'node:assert/strict';
import {reportWindow,readAll,aggregateClicks,aggregatePublications,aggregateSales,buildLearningReport,learningSummary,renderLearningHTML} from './learning-preview.mjs';

const NOW=Date.parse('2026-12-27T13:00:00Z');
const ENV={SUPABASE_URL:'https://test.supabase.co',SUPABASE_SERVICE_ROLE_KEY:'test-key',SYMBA_LEARNING_DAYS:'7'};
const win=reportWindow(NOW,7);
const catalogRows=[
 {external_id:'1:2',title:'Fone Bluetooth <teste> & acessórios'},
 {external_id:'1:3',title:'Brinquedo para cachorro'},
 {external_id:'2:3',title:'Brinquedo para cachorro'},
];
const click=(id='1:2',extra={})=>({day:'2026-12-23',source:'shopee',external_id:id,channel:'instagram',clicks:10,...extra});
const pub=(id='1:2',extra={})=>({source:'shopee',external_id:id,channel:'instagram',status:'published',created_at:'2026-12-23T12:00:00Z',...extra});
const item=(id='2',extra={})=>({item_id:id,title:'Fone Bluetooth',qty:2,commission_cents:900,...extra});
const order=(key='a',status='COMPLETED',products=[item()],extra={})=>({order_key:key.repeat(64),purchased_at:'2026-12-23T14:00:00Z',status,
 quantity:products.reduce((a,b)=>a+b.qty,0),estimated_commission_cents:products.reduce((a,b)=>a+b.commission_cents,0),products,...extra});
const sync={range_start:'2026-12-19T03:00:00Z',range_end:'2026-12-27T12:00:00Z',synced_at:'2026-12-27T12:01:00Z',imported_orders:4};
const json=value=>({ok:true,json:async()=>value});
const coverage={read_start:win.start_at,read_end:win.end_at,end_inclusive:false};
const responseError=status=>({ok:false,status});

function fakeDb({catalog=catalogRows,clicks=[click()],publications=[pub()],orders=[order()],syncRows=[sync],
 errors={},cap=500}={}){
 const tables={symba_offers:catalog,symba_vitrine_clicks:clicks,symba_publications:publications,symba_shopee_sales_sync:syncRows,symba_shopee_orders:orders};
 const calls=[];
 const fetchImpl=async(url,opts)=>{
  const u=new URL(url),table=u.pathname.split('/').at(-1);
  assert.equal(u.hostname,'test.supabase.co');assert.equal(opts.method,'GET');assert.equal(opts.redirect,'error');
  assert.equal(opts.headers.apikey,ENV.SUPABASE_SERVICE_ROLE_KEY);
  assert.equal(opts.headers.Authorization,'Bearer '+ENV.SUPABASE_SERVICE_ROLE_KEY);
  assert.ok(Object.hasOwn(tables,table),'unexpected table '+table);
  assert.equal(opts.body,undefined);
  calls.push({table,params:u.searchParams,method:opts.method});
  if(errors[table])return errors[table]();
  let data=tables[table];
  if(table==='symba_shopee_orders'){
   const filters=u.searchParams.getAll('purchased_at');
   data=data.filter(row=>filters.every(f=>{
    const [op,...parts]=f.split('.'),ms=Date.parse(parts.join('.')),purchase=Date.parse(row.purchased_at);
    return op==='gte'?purchase>=ms:op==='lt'?purchase<ms:op==='lte'?purchase<=ms:false;
   }));
  }
  const offset=Number(u.searchParams.get('offset')||0),limit=Math.min(cap,Number(u.searchParams.get('limit')||500));
  return json(data.slice(offset,offset+limit));
 };
 return {calls,fetchImpl};
}
const build=mock=>buildLearningReport({env:ENV,now:NOW,fetchImpl:mock.fetchImpl});

test('janela de dias completos em Brasília, não UTC ou hoje parcial',()=>{
 assert.deepEqual(win,{days:7,start_day:'2026-12-20',end_day:'2026-12-27',last_day:'2026-12-26',
  start_at:'2026-12-20T03:00:00.000Z',end_at:'2026-12-27T03:00:00.000Z',timezone:'America/Sao_Paulo'});
 const midnight=reportWindow(Date.parse('2026-12-27T02:59:59Z'),7);
 assert.equal(midnight.end_day,'2026-12-26');
 assert.equal(midnight.end_at,'2026-12-26T03:00:00.000Z');
 assert.equal(reportWindow(NOW,30).start_day,'2026-11-27');
 assert.equal(reportWindow(NOW,90).days,90);
 assert.throws(()=>reportWindow(NOW,3),/Período inválido/);
});

test('pagina até página vazia mesmo sob limite menor do servidor',async()=>{
 const data=['a','b','c','d','e'],offsets=[];
 const rows=await readAll(async(_table,params)=>{
  const p=new URLSearchParams(params);const offset=Number(p.get('offset'));offsets.push(offset);return data.slice(offset,offset+2);
 },'symba_offers',[],id=>id,{pageSize:4,maxPages:10,maxRows:10});
 assert.deepEqual(rows,data);assert.deepEqual(offsets,[0,2,4,5]);
});

test('não apresenta totais parciais após páginas repetidas, chaves inválidas ou limite',async()=>{
 for(const [fetch,reason,options] of [
  [async()=>['x'],'duplicate_or_invalid_key',{pageSize:2,maxPages:3,maxRows:10}],
  [async()=>[null],'duplicate_or_invalid_key',{pageSize:2,maxPages:3,maxRows:10}],
  [async()=>['x','y'],'safe_limit',{pageSize:2,maxPages:3,maxRows:1}],
  [async()=>['x'],'safe_limit',{pageSize:2,maxPages:1,maxRows:10}],
 ])await assert.rejects(readAll(fetch,'symba_offers',[],id=>id,options),e=>e.code===reason);
});

test('cliques agregados por origem informada, catálogo exato por loja:item, sem usuários únicos',()=>{
 const cat={byId:new Map([['1:2',{title:'Fone',niche:'tecnologia'}]])};
 const r=aggregateClicks([click(),click('1:2',{channel:'threads',clicks:5}),click('9:2',{clicks:3})],cat,win);
 assert.equal(r.total_clicks,18);assert.equal(r.classified_clicks,15);assert.equal(r.clicked_products,2);
 assert.equal(r.by_channel.find(x=>x.channel==='instagram').clicks,13);
 assert.equal(r.top_products.find(x=>x.external_id==='9:2').niche,'sem_catalogo');
 assert.throws(()=>aggregateClicks([click('1:2',{clicks:0})],cat,win),/invalid_data/);
 assert.throws(()=>aggregateClicks([click('1:2',{day:'2026-12-27'})],cat,win),/invalid_data/);
});

test('publicações só contam publicadas como entregas e separam fontes/canais',()=>{
 const cat={byId:new Map([['1:2',{title:'Fone',niche:'tecnologia'}]])};
 const rows=[pub(),pub('1:2',{channel:'threads',status:'uncertain'}),
  pub('1:3',{status:'failed'}),pub('1:2',{channel:'instagram_story'}),
  pub('ml-id',{source:'mercadolivre',channel:'threads'})];
 const r=aggregatePublications(rows,cat,win);
 assert.equal(r.statuses.published,3);assert.equal(r.statuses.uncertain,1);assert.equal(r.statuses.failed,1);
 assert.equal(r.published_shopee,2);assert.equal(r.classified_shopee,2);
 assert.equal(r.by_niche[0].published,2);
 assert.equal(r.by_source_channel.find(x=>x.source==='mercadolivre').published,1);
 assert.throws(()=>aggregatePublications([pub('1:2',{status:'unknown'})],cat,win),/invalid_data/);
});

test('vendas separam status e comissões, sem multiplicar pedidos com vários itens',()=>{
 const cat={byItem:new Map([['2',['1:2']],['3',['1:3','2:3']]])};
 const rows=[order('a','COMPLETED',[item(),item('3',{title:'Cafeteira elétrica',qty:1,commission_cents:100})]),
  order('b','PENDING',[item('2',{qty:1,commission_cents:200})]),
  order('c','CANCELLED',[item('4',{qty:1,commission_cents:-100})]),
  order('d','UNPAID',[item('5',{qty:1,commission_cents:400})])];
 const r=aggregateSales(rows,coverage,cat);
 assert.equal(r.statuses.COMPLETED.orders,1);
 assert.equal(r.statuses.COMPLETED.items,3);assert.equal(r.statuses.COMPLETED.commission_cents,1000);
 assert.equal(r.statuses.PENDING.commission_cents,200);
 assert.equal(r.statuses.CANCELLED.commission_cents,-100);
 assert.equal(r.distinct_items,2);
 assert.equal(r.catalog_match.unico_no_catalogo,1);assert.equal(r.catalog_match.multiplo_no_catalogo,1);
 const p=r.top_products.find(p=>p.item_id==='2');
 assert.equal(p.completed.items,2);assert.equal(p.pending.items,1);
 assert.equal(p.catalog_match,'unico_no_catalogo');
 assert.equal(p.external_id,undefined);assert.equal(p.channel,undefined);
 assert.ok(!JSON.stringify(r).includes('a'.repeat(64)));
});

test('não soma títulos conflitantes como um nicho certo; valida totais de pedido',()=>{
 const mixed=[order('a','COMPLETED',[item('2',{title:'Fone Bluetooth'})]),order('b','PENDING',[item('2',{title:'Cafeteira elétrica'})])];
 assert.equal(aggregateSales(mixed,coverage,null).top_products[0].niche,'ambiguo');
 for(const row of [
  order('a','COMPLETED',[item()],{quantity:3}),
  order('a','COMPLETED',[item(),item()]),
  order('a','COMPLETED',[item('2',{commission_cents:'bad'})]),
  order('a','COMPLETED',[item()],{purchased_at:win.end_at}),
 ])assert.throws(()=>aggregateSales([row],coverage,null),/invalid_data/);
});

test('diagnóstico integrado: GETs restritos, fontes separadas, relatório sem links, segredos ou hashes',async()=>{
 const m=fakeDb({cap:1,clicks:[click(),click('1:3',{channel:'whatsapp',clicks:2})],
  publications:[pub(),pub('1:3',{channel:'threads'}),pub('ml-id',{source:'mercadolivre',channel:'threads'})],
  orders:[order(),order('b','PENDING',[item('3',{qty:1,commission_cents:300})])]});
 const r=await build(m);
 assert.equal(r.mode,'somente_leitura');
 assert.equal(r.catalog.rows,3);assert.equal(r.clicks.total_clicks,12);assert.equal(r.publications.published_shopee,2);
 assert.equal(r.sales.state,'ok');assert.equal(r.sales.coverage.state,'janela_coberta');
 assert.equal(r.sales.statuses.COMPLETED.orders,1);
 assert.equal(r.sales.statuses.PENDING.orders,1);
 assert.ok(r.niches.some(n=>n.vitrine_clicks===10&&n.published_shopee>=1));
 assert.ok(m.calls.every(c=>c.method==='GET'));
 const clicksQuery=m.calls.find(c=>c.table==='symba_vitrine_clicks').params;
 assert.deepEqual(clicksQuery.getAll('day'),['gte.'+win.start_day,'lt.'+win.end_day]);
 const orderQuery=m.calls.find(c=>c.table==='symba_shopee_orders').params;
 assert.deepEqual(orderQuery.getAll('purchased_at'),['gte.'+win.start_at,'lt.'+win.end_at]);
 assert.ok(!m.calls.some(c=>/affiliate_url|image_url|remote_id|product_url/.test(c.params.get('select'))));
 const html=renderLearningHTML(r),serialized=JSON.stringify(r);
 assert.match(html,/Fone Bluetooth &lt;teste&gt; &amp; acessórios/);
 for(const secret of [ENV.SUPABASE_SERVICE_ROLE_KEY,ENV.SUPABASE_URL,'a'.repeat(64),'b'.repeat(64),'order_key','affiliate_url'])
  assert.ok(!html.includes(secret)&&!serialized.includes(secret),'leaked '+secret);
 assert.match(learningSummary(r),/Sem taxa de conversão\/CTR/);
});

test('sync parcial: só lê interseção do último sync, com limite final inclusivo quando necessário',async()=>{
 const range_start='2026-12-22T14:00:00Z',range_end='2026-12-24T20:00:00Z';
 const m=fakeDb({syncRows:[{...sync,range_start,range_end}],orders:[
  order('a','COMPLETED',[item()],{purchased_at:'2026-12-21T12:00:00Z'}),
  order('b','COMPLETED',[item()],{purchased_at:range_end}),
  order('c','COMPLETED',[item()],{purchased_at:'2026-12-25T12:00:00Z'}),
 ]});
 const r=await build(m);
 assert.equal(r.sales.coverage.state,'janela_parcial');
 assert.equal(r.sales.coverage.end_inclusive,true);
 assert.equal(r.sales.statuses.COMPLETED.orders,1);
 const args=m.calls.find(c=>c.table==='symba_shopee_orders').params;
 assert.deepEqual(args.getAll('purchased_at'),['gte.'+new Date(range_start).toISOString(),'lte.'+new Date(range_end).toISOString()]);
});

test('sem sync, sem cobertura ou sync atrasado são distintos de zero vendas',async()=>{
 const none=fakeDb({syncRows:[]});
 const rn=await build(none);
 assert.equal(rn.sales.state,'sem_sincronizacao');assert.equal(rn.sales.rows,null);
 assert.ok(!none.calls.some(c=>c.table==='symba_shopee_orders'));
 assert.ok(rn.niches.every(n=>n.completed_items===null&&n.completed_commission_cents===null));
 const outside=fakeDb({syncRows:[{...sync,range_start:'2026-11-01T00:00:00Z',range_end:'2026-11-02T00:00:00Z',synced_at:'2026-11-03T00:00:00Z'}]});
 const ro=await build(outside);assert.equal(ro.sales.state,'sem_cobertura');
 assert.equal(ro.sales.coverage.state,'sem_intersecao');assert.equal(ro.sales.coverage.stale,true);
 assert.ok(!outside.calls.some(c=>c.table==='symba_shopee_orders'));
 const zero=await build(fakeDb({orders:[]}));
 assert.equal(zero.sales.state,'ok');assert.equal(zero.sales.statuses.COMPLETED.orders,0);
 assert.ok(zero.niches.every(n=>n.completed_items===0));
});

test('tabelas ausentes ou negadas não viram zero; outras fontes continuam disponíveis',async()=>{
 const r=await build(fakeDb({errors:{
  symba_offers:()=>responseError(403),
  symba_vitrine_clicks:()=>responseError(404),
  symba_shopee_sales_sync:()=>responseError(404),
 }}));
 assert.equal(r.catalog.state,'indisponivel');
 assert.equal(r.clicks.reason,'http_404');assert.equal(r.clicks.total_clicks,undefined);
 assert.equal(r.publications.state,'ok');assert.equal(r.publications.by_niche[0].niche,'sem_catalogo');
 assert.equal(r.sales.state,'indisponivel');
 assert.ok(r.niches.every(n=>n.vitrine_clicks===null&&n.completed_items===null));
 assert.match(learningSummary(r),/indisponivel \(http_404\)/);
});

test('falha após página válida descarta dataset inteiro e sanitiza erro',async()=>{
 let count=0;
 const m=fakeDb({cap:1,errors:{symba_vitrine_clicks:()=>{
  if(++count===1)return json([click()]);
  throw Error('secret/raw provider payload');
 }}});
 const r=await build(m);
 assert.equal(r.clicks.state,'indisponivel');
 assert.equal(r.clicks.reason,'transport');
 assert.equal(r.clicks.total_clicks,undefined);
 assert.ok(!JSON.stringify(r).includes('secret/raw provider payload'));
});

test('pedido inconsistente ou resposta malformada não produz total falso',async()=>{
 const r=await build(fakeDb({orders:[order('a','COMPLETED',[item()],{quantity:999})],
  errors:{symba_vitrine_clicks:()=>json({unexpected:true})}}));
 assert.equal(r.sales.state,'indisponivel');assert.equal(r.sales.reason,'invalid_data');
 assert.equal(r.sales.statuses,undefined);
 assert.equal(r.clicks.reason,'invalid_response');
});

test('impede host indevido e credenciais ausentes antes de qualquer chamada',async()=>{
 for(const env of [{...ENV,SUPABASE_URL:'https://example.com'},{...ENV,SUPABASE_URL:'https://test.supabase.co:1234'},{...ENV,SUPABASE_SERVICE_ROLE_KEY:''}]){
  await assert.rejects(buildLearningReport({env,now:NOW,fetchImpl:async()=>assert.fail('network denied')}),/Supabase|SUPABASE_URL/);
 }
});

test('sinais sem eventos ou pedidos concluídos não habilitam treinamento e indicam lacunas',async()=>{
 const r=await build(fakeDb({clicks:[],publications:[],orders:[order('a','PENDING')]}));
 assert.deepEqual({click:r.readiness.click_signal,publication:r.readiness.publication_signal,sales:r.readiness.sales_signal},
  {click:'sem_eventos',publication:'sem_entregas_shopee',sales:'sem_concluidos'});
 assert.equal(r.readiness.training_enabled,false);
 assert.equal(r.readiness.channel_conversion_attribution,'nao_disponivel');
 assert.equal(r.readiness.impressions,'nao_disponivel');
 assert.ok(r.readiness.actions.some(x=>x.includes('UTMs')));
 assert.ok(r.readiness.actions.some(x=>x.includes('pedidos concluídos')));
 assert.match(renderLearningHTML(r),/Próximos pontos de validação/);
});

test('falha na consulta de pedidos mantém evidência do sync, sem exibir comissões fabricadas',async()=>{
 const r=await build(fakeDb({errors:{symba_shopee_orders:()=>responseError(403)}}));
 assert.equal(r.sales.state,'indisponivel');assert.equal(r.sales.coverage.state,'janela_coberta');
 assert.equal(r.sales.statuses,undefined);assert.equal(r.readiness.sales_signal,'indisponivel');
 assert.ok(r.niches.every(n=>n.completed_commission_cents===null));
});
