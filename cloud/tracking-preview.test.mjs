import test from 'node:test';
import assert from 'node:assert/strict';
import {reportWindow} from './learning-preview.mjs';
import {parseMediaMetrics,parseInstagramBio,parseThreadsClicks,makeLinkIndex,selectMaturePosts,buildTrackingReport,trackingSummary,renderTrackingHTML} from './tracking-preview.mjs';

const NOW=Date.parse('2026-12-27T13:00:00Z'),WIN=reportWindow(NOW,7);
const ENV={SUPABASE_URL:'https://test.supabase.co',SUPABASE_SERVICE_ROLE_KEY:'test-db-secret',INSTAGRAM_USER_ID:'9000000001',INSTAGRAM_ACCESS_TOKEN:'test-ig-secret',THREADS_ACCESS_TOKEN:'test-threads-secret'};
const A='https://s.shopee.com.br/unique-synthetic',B='https://s.shopee.com.br/ambiguous-synthetic',C='https://meli.la/ml-synthetic';
const catalog=[{external_id:'1:2',title:'Fone <script>alert(1)</script>',affiliate_url:A},{external_id:'1:3',title:'Panela',affiliate_url:B},{external_id:'2:4',title:'Outro produto',affiliate_url:B}];
const publication=(channel='instagram',id='1:2',remote='9000000011',extra={})=>({source:'shopee',external_id:id,channel,remote_id:remote,status:'published',created_at:'2026-12-23T12:00:00Z',...extra});
const click=(extra={})=>({day:'2026-12-23',source:'shopee',external_id:'1:2',channel:'instagram',clicks:4,...extra});
const scalar=(name,value,extra={})=>({name,period:'lifetime',values:[{value}],...extra});
const metrics=(...data)=>({data});
const bio=(results)=>metrics({name:'profile_activity',period:'lifetime',total_value:{value:20,breakdowns:[{dimension_keys:['action_type'],results}]}});
const tap=value=>({dimension_values:['BIO_LINK_CLICKED'],value});
const urlClicks=(items,extra={})=>metrics({name:'clicks',period:'day',link_total_values:items.map(([link_url,value])=>({link_url,value})),...extra});
const json=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{'Content-Type':'application/json'}});
const index=makeLinkIndex(catalog);

test('media distinguishes reported zero, missing values, invalid periods and conflicting aggregates',()=>{
 const r=parseMediaMetrics(metrics(scalar('views',0),scalar('reach','12'),scalar('likes',-3),scalar('comments',3,{period:'day'}),scalar('saved',8,{total_value:{value:9}}),scalar('shares',1,{values:[{value:1},{value:2}]})),'instagram');
 assert.equal(r.state,'parcial');
 assert.deepEqual(r.values,{views:0,reach:12,likes:null,comments:null,saved:null,shares:null,profile_visits:null});
 assert.equal(parseMediaMetrics(metrics(),'threads').state,'sem_metricas');
 assert.equal(parseMediaMetrics(metrics(...['views','likes','replies','reposts','quotes','shares'].map(m=>({name:m,period:'lifetime',total_value:{value:0}}))),'threads').state,'ok');
});
test('reject incomplete pages and duplicate media metrics',()=>{
 assert.throws(()=>parseMediaMetrics({...metrics(scalar('views',3)),paging:{next:'https://invalid.example/token'}},'threads'),/paginated/);
 assert.throws(()=>parseMediaMetrics(metrics(scalar('views',1),scalar('views',2)),'threads'),/invalid_response/);
});
test('Instagram only accepts the explicit BIO_LINK_CLICKED breakdown, including zero',()=>{
 assert.deepEqual(parseInstagramBio(bio([tap(0),{dimension_values:['CALL'],value:20}])),{state:'ok',value:0});
 assert.deepEqual(parseInstagramBio(bio([tap(5)])),{state:'ok',value:5});
 for(const body of [bio([{dimension_values:['CALL'],value:20}]),bio([tap(-1)]),bio([tap(1),tap(2)]),metrics(scalar('profile_visits',20)),metrics({name:'profile_activity',period:'lifetime',total_value:{value:20}})])assert.deepEqual(parseInstagramBio(body),{state:'nao_retornado',value:null});
});
test('Threads matches only exact unique catalog links, classifies destinations without following them',()=>{
 const r=parseThreadsClicks(urlClicks([[A,5],[B,3],[A+'?different=true',2],[C,4],['https://symbaofertas.netlify.app/?utm_source=threads',6],['https://s.shopee.com.br.evil.example/foo',7],['http://s.shopee.com.br/foo',1]]),index);
 assert.equal(r.state,'ok');assert.equal(r.total,28);assert.equal(r.links,7);
 assert.deepEqual(r.by_destination,{shopee:{links:3,clicks:10},mercadolivre:{links:1,clicks:4},vitrine:{links:1,clicks:6},other:{links:1,clicks:7},invalid:{links:1,clicks:1}});
 assert.deepEqual(r.shopee_exact_match,{unique_clicks:5,ambiguous_clicks:3,unmatched_clicks:2,catalog_unavailable_clicks:0});
 assert.deepEqual(r.top_matched_products,[{external_id:'1:2',title:catalog[0].title,clicks:5}]);
 for(const url of [A,B,C,'evil.example'])assert.ok(!JSON.stringify(r).includes(url));
});
test('Threads no returned aggregate is not zero; explicit zero is retained',()=>{
 assert.deepEqual(parseThreadsClicks(metrics(),index),{state:'nao_retornado',total:null});
 assert.deepEqual(parseThreadsClicks(urlClicks([]),index),{state:'sem_links_reportados',total:null});
 assert.deepEqual(parseThreadsClicks(urlClicks([[A,0]]),index).total,0);
 assert.equal(parseThreadsClicks(urlClicks([[A,3]]),undefined).shopee_exact_match.catalog_unavailable_clicks,3);
 for(const body of [urlClicks([[A,1],[A,2]]),urlClicks([[A,-1]]),urlClicks([[null,1]]),{...urlClicks([[A,1]]),paging:{next:'https://invalid.example'}}])assert.throws(()=>parseThreadsClicks(body,index));
});
test('post sample is limited, mature, deterministic and excludes duplicate remote IDs',()=>{
 const rows=[publication(),publication('instagram','1:3','9000000012',{created_at:'2026-12-25T15:00:00Z'}),publication('instagram','1:4','bad'),publication('instagram','1:5','9000000013'),publication('instagram','1:6','9000000013'),publication('threads','1:2','9000000011')];
 const groups=selectMaturePosts(rows,WIN,NOW,5);
 assert.deepEqual([groups.instagram.recorded,groups.instagram.mature,groups.instagram.too_recent,groups.instagram.invalid_id,groups.instagram.posts.length],[5,1,1,3,1]);
 assert.equal(groups.threads.mature,1);assert.equal(groups.instagram.posts[0].external_id,'1:2');
 assert.throws(()=>selectMaturePosts([publication('facebook')],WIN,NOW,5),/invalid_data/);
});
function simulate({env=ENV,products=catalog,posts=[publication(),publication('threads','1:2','9000000021')],clicks=[click()],dbErrors={},override,cap=500}={}){
 const calls=[],issues=[],pauses=[];
 const tables={symba_offers:products,symba_publications:posts,symba_vitrine_clicks:clicks};
 const fetchImpl=async(url,opts)=>{
  try {
   const u=new URL(url),p=u.searchParams;
   calls.push({host:u.hostname,path:u.pathname,params:p});
   assert.equal(opts.method,'GET');assert.equal(opts.redirect,'error');assert.equal(opts.body,undefined);assert.ok(opts.signal);
   assert.equal(p.has('access_token'),false);
   if(u.hostname==='test.supabase.co'){
    assert.equal(opts.headers.apikey,env.SUPABASE_SERVICE_ROLE_KEY);
    assert.equal(opts.headers.Authorization,'Bearer '+env.SUPABASE_SERVICE_ROLE_KEY);
    const table=u.pathname.split('/').at(-1);assert.ok(Object.hasOwn(tables,table));
    if(table==='symba_publications'){
     assert.equal(p.get('created_at'),'gte.'+WIN.start_at);assert.deepEqual(p.getAll('created_at'),['gte.'+WIN.start_at,'lt.'+WIN.end_at]);
     assert.equal(p.get('channel'),'in.(instagram,threads)');assert.equal(p.get('status'),'eq.published');
    }else assert.equal(p.get('source'),'eq.shopee');
    if(dbErrors[table])return json({error:'private failure'},dbErrors[table]);
    const start=Number(p.get('offset'));return json(tables[table].slice(start,start+Math.min(cap,Number(p.get('limit')))));
   }
   const ig=u.hostname==='graph.facebook.com';
   assert.ok(ig||u.hostname==='graph.threads.net','unexpected host: '+u.hostname);
   assert.equal(opts.headers.Authorization,'Bearer '+(ig?(env.INSTAGRAM_INSIGHTS_ACCESS_TOKEN||env.INSTAGRAM_ACCESS_TOKEN):env.THREADS_ACCESS_TOKEN));
   const prefix=ig?'/v26.0/':'/v1.0/';assert.ok(u.pathname.startsWith(prefix));
   const path=u.pathname.slice(prefix.length);
   if(path==='9000000002/threads_insights'){
    assert.equal(ig,false);assert.equal(p.get('metric'),'clicks');
    assert.equal(p.get('since'),String(Date.parse(WIN.start_at)/1000));assert.equal(p.get('until'),String(Date.parse(WIN.end_at)/1000));
    assert.ok([...p.keys()].every(k=>['metric','since','until','after'].includes(k)));
   }
   const answer=override?.({ig,path,p});if(answer)return answer;
   if(path===(ig?env.INSTAGRAM_USER_ID:'me')){
    assert.equal(p.get('fields'),'id,username');
    return json({id:ig?env.INSTAGRAM_USER_ID:'9000000002',username:'symbagifts'});
   }
   if(path==='9000000002/threads_insights'){
    assert.equal(ig,false);assert.equal(p.get('metric'),'clicks');
    assert.equal(p.get('since'),String(Date.parse(WIN.start_at)/1000));assert.equal(p.get('until'),String(Date.parse(WIN.end_at)/1000));
    return json(urlClicks([[A,5],[B,3],[C,2]]));
   }
   assert.ok(posts.some(r=>r.remote_id+'/insights'===path&&r.channel===(ig?'instagram':'threads')),'unexpected lookup: '+path);
   if(p.get('metric')==='profile_activity'){
    assert.equal(ig,true);assert.equal(p.get('breakdown'),'action_type');return json(bio([tap(2)]));
   }
   const expected=ig?'views,reach,likes,comments,saved,shares,profile_visits':'views,likes,replies,reposts,quotes,shares';
   assert.equal(p.get('metric'),expected);
   return json(metrics(scalar('views',21),scalar('likes',0)));
  }catch(e){issues.push(e);throw e;}
 };
 const run=async()=>{
  const r=await buildTrackingReport({env,fetchImpl,now:NOW,sleepImpl:async ms=>{pauses.push(ms);}});
  assert.deepEqual(issues,[]);return r;
 };
 return {run,calls,pauses};
}
test('integrated GET-only diagnostic reports independent account, feed and vitrine signals',async()=>{
 const f=simulate({cap:1}),r=await f.run();
 assert.equal(r.mode,'somente_leitura');assert.equal(r.catalog.rows,3);assert.equal(r.publications.rows,2);
 assert.equal(r.vitrine.total_clicks,4);assert.equal(r.channels.threads.account_clicks.total,10);
 assert.equal(r.channels.threads.account_clicks.shopee_exact_match.unique_clicks,5);
 assert.deepEqual(r.channels.instagram.summary.views,{reported_posts:1,total:21});
 assert.deepEqual(r.channels.instagram.summary.bio_link_clicks,{reported_posts:1,total:2});
 assert.deepEqual(r.channels.instagram.summary.likes,{reported_posts:1,total:0});
 assert.deepEqual(r.channels.instagram.summary.reach,{reported_posts:0,total:null});
 assert.equal(r.channels.instagram.requests,3);assert.equal(r.channels.threads.requests,3);
 assert.equal(r.channels.instagram.credential_source,'publicador');
 assert.deepEqual(r.channels.threads.account_clicks.pagination,{pages_read:1,termination:'complete',cursor_pages:0});
 assert.equal(f.pauses.length,4);assert.ok(f.pauses.every(x=>x===300));
 const html=renderTrackingHTML(r),artifact=JSON.stringify(r)+html+trackingSummary(r);
 for(const s of [A,B,C,'test-db-secret','test-ig-secret','test-threads-secret','9000000011','9000000021','9000000001','9000000002'])assert.ok(!artifact.includes(s),s);
 assert.ok(!html.includes('<script>'));assert.ok(html.includes('&lt;script&gt;'));assert.ok(html.includes('https://symbaofertas.netlify.app/?utm_source=instagram'));
});
test('wrong Instagram account and Threads throttling do not trigger post requests',async()=>{
 const f=simulate({override:({ig,path})=>ig&&path===ENV.INSTAGRAM_USER_ID?json({id:ENV.INSTAGRAM_USER_ID,username:'other'}):path.endsWith('/threads_insights')?json({error:{code:4,message:'secret '+A}},429):null});
 const r=await f.run();
 assert.deepEqual(r.channels.instagram.account,{state:'indisponivel',reason:'account_mismatch'});
 assert.equal(r.channels.instagram.requests,1);assert.equal(r.channels.threads.requests,2);
 assert.equal(r.channels.threads.media_stop,'http_429');assert.equal(r.channels.threads.posts[0].media.state,'nao_consultado');
 assert.ok(!JSON.stringify(r).includes(A));assert.equal(r.vitrine.total_clicks,4);
});
test('unsupported bio metric disables only breakdown; missing catalog/vitrine remain explicit',async()=>{
 const f=simulate({posts:[publication(),publication('instagram','1:3','9000000012'),publication('threads','1:2','9000000021')],dbErrors:{symba_offers:403,symba_vitrine_clicks:404},override:({ig,p})=>ig&&p.get('metric')==='profile_activity'?json({error:{code:100}},400):null});
 const r=await f.run();
 assert.equal(r.catalog.state,'indisponivel');assert.equal(r.vitrine.rows,null);
 assert.equal(r.channels.instagram.bio_stop,'graph_100');assert.equal(r.channels.instagram.sample.attempted,2);
 assert.deepEqual(r.channels.instagram.summary.views,{total:42,reported_posts:2});
 assert.deepEqual(r.channels.instagram.summary.bio_link_clicks,{total:null,reported_posts:0});
 assert.equal(r.channels.threads.account_clicks.shopee_exact_match.catalog_unavailable_clicks,8);
});
test('unsupported account metric does not suppress independent feed metrics',async()=>{
 const r=await simulate({override:({path})=>path.endsWith('/threads_insights')?json({error:{code:100}},400):null}).run();
 assert.equal(r.channels.threads.account_clicks.reason,'graph_100');
 assert.deepEqual(r.channels.threads.summary.views,{reported_posts:1,total:21});
});
test('paginated account metric is not followed or represented as a total',async()=>{
 const r=await simulate({override:({path})=>path.endsWith('/threads_insights')?json({...urlClicks([[A,5]]),paging:{next:'https://invalid.example/token'}}):null}).run();
 assert.deepEqual(r.channels.threads.account_clicks,{state:'indisponivel',reason:'pagination_invalid',total:null,pagination:{pages_read:1,termination:'incomplete',cursor_pages:0}});
 assert.equal(r.channels.threads.requests,3);
});
test('missing tokens make no Meta calls; unavailable history is not zero',async()=>{
 const env={...ENV,INSTAGRAM_ACCESS_TOKEN:'',THREADS_ACCESS_TOKEN:''};
 const f=simulate({env,dbErrors:{symba_publications:404}}),r=await f.run();
 assert.equal(r.publications.rows,null);
 assert.ok(f.calls.every(c=>c.host==='test.supabase.co'));
 assert.equal(r.channels.instagram.account.reason,'credentials');assert.equal(r.channels.threads.account.reason,'credentials');
});
test('single-page request count is 33 and latest post sample capped at 10 per feed',async()=>{
 const posts=['instagram','threads'].flatMap((channel,i)=>Array.from({length:12},(_,j)=>publication(channel,'1:'+(j+1),String(9000010000+100*i+j),{created_at:'2026-12-23T'+String(j).padStart(2,'0')+':00:00Z'})));
 const f=simulate({env:{...ENV,SYMBA_TRACKING_SAMPLE:'10'},posts}),r=await f.run();
 assert.equal(r.channels.instagram.requests,21);assert.equal(r.channels.threads.requests,12);
 for(const c of Object.values(r.channels)){
  assert.equal(c.sample.selected,10);assert.equal(c.sample.mature,12);assert.equal(c.posts[0].external_id,'1:12');assert.equal(c.posts.at(-1).external_id,'1:3');
 }
 assert.equal(f.pauses.length,31);
});
test('empty history still permits Threads account metrics; rejects unbounded input',async()=>{
 const r=await simulate({posts:[],clicks:[]}).run();
 assert.equal(r.vitrine.total_clicks,0);assert.equal(r.channels.instagram.requests,1);assert.equal(r.channels.threads.requests,2);
 assert.equal(r.channels.threads.account_clicks.total,10);
 await assert.rejects(buildTrackingReport({env:{...ENV,SYMBA_TRACKING_SAMPLE:'100'},now:NOW}),/Selecione/);
});

const accountPath='9000000002/threads_insights';
const start=Date.parse(WIN.start_at)/1000,end=Date.parse(WIN.end_at)/1000;
const nextUrl=(query={},host='graph.threads.net',path='/v1.0/'+accountPath)=>{
 const u=new URL('https://'+host+path);
 u.search=new URLSearchParams({metric:'clicks',since:String(start),until:String(end),...query});
 return u.href;
};
const continued=(rows,next,after)=>({...urlClicks(rows),paging:{next,...(after===undefined?{}:{cursors:{after}})}});
const accountCalls=f=>f.calls.filter(c=>c.path.endsWith('/threads_insights'));

test('cursor pagination merges distinct links only, rebuilding the fixed query without provider URL/token',async()=>{
 const cursor='opaque+cursor=1',next=nextUrl({after:cursor,access_token:'paging-token-must-not-leak',appsecret_proof:'private-proof'},'graph.threads.com');
 const f=simulate({override:({path,p})=>path===accountPath?json(!p.has('after')?continued([[A,5]],next,cursor):urlClicks([[B,3],[C,2]])):null});
 const r=await f.run(),x=r.channels.threads.account_clicks;
 assert.equal(x.state,'ok');assert.equal(x.total,10);assert.equal(x.links,3);
 assert.deepEqual(x.pagination,{pages_read:2,termination:'complete',cursor_pages:1});
 assert.deepEqual(accountCalls(f).map(c=>c.params.get('after')),[null,cursor]);
 assert.ok(accountCalls(f).every(c=>c.host==='graph.threads.net'));
 const artifact=JSON.stringify(r)+trackingSummary(r)+renderTrackingHTML(r);
 for(const secret of [A,B,C,next,cursor,'paging-token-must-not-leak','private-proof'])assert.ok(!artifact.includes(secret));
});
test('complete account response with adjacent time-window navigation is not paginated further',async()=>{
 for(const [since,until] of [[end,end+(end-start)],[start-(end-start),start]]){
  const f=simulate({override:({path})=>path===accountPath?json(continued([[A,5]],nextUrl({since:String(since),until:String(until)}))):null});
  const r=await f.run(),x=r.channels.threads.account_clicks;
  assert.equal(x.total,5);assert.equal(x.state,'ok');assert.deepEqual(x.pagination,{pages_read:1,termination:'adjacent_window',cursor_pages:0});assert.equal(accountCalls(f).length,1);
 }
});
test('overlapping, inconsistent and unproven time windows invalidate the account total',async()=>{
 for(const query of [{since:String(start+60),until:String(end)},{since:String(end+1),until:String(end+10),after:'cursor'},{since:String(start),until:String(end)},{since:'yesterday',until:String(end)}]){
  const r=await simulate({override:({path})=>path===accountPath?json(continued([[A,5]],nextUrl(query))):null}).run();
  assert.equal(r.channels.threads.account_clicks.reason,'pagination_window');assert.equal(r.channels.threads.account_clicks.total,null);
 }
});
test('unexpected hosts, path, metrics, ambiguous paging params, or malformed cursor are rejected',async()=>{
 const urls=[
  nextUrl({after:'x'},'graph.threads.net.evil.example'),
  nextUrl({after:'x'},'graph.threads.net','/v1.0/912345/threads_insights'),
  nextUrl({metric:'views',after:'x'}),
  nextUrl({after:'x',offset:'1'}),
  nextUrl({after:'x'})+'&after=y',
  nextUrl({after:''}),
  nextUrl({after:'x%0A'})+'#fragment',
  nextUrl({after:'x'}),
 ];
 for(const [i,next] of urls.entries()){
  const f=simulate({override:({path})=>path===accountPath?json(continued([[A,5]],next,i===urls.length-1?'mismatched':undefined)):null});
  const r=await f.run();
  assert.equal(r.channels.threads.account_clicks.reason,'pagination_invalid',next);
  assert.equal(r.channels.threads.account_clicks.total,null);assert.equal(accountCalls(f).length,1);
 }
});
test('empty intermediate pages may continue and missing metric is not zero',async()=>{
 const f=simulate({override:({path,p})=>path===accountPath?json(p.has('after')?urlClicks([[A,0]]):{data:[],paging:{next:nextUrl({after:'continue-empty'})}}):null});
 const r=await f.run();assert.equal(r.channels.threads.account_clicks.total,0);
 assert.equal(accountCalls(f).length,2);
 const n=await simulate({override:({path})=>path===accountPath?json({data:[],paging:{next:nextUrl({since:String(end),until:String(end+100)})}}):null}).run();
 assert.equal(n.channels.threads.account_clicks.state,'nao_retornado');assert.equal(n.channels.threads.account_clicks.total,null);
});
test('duplicate link or repeated cursor invalidates all accumulated clicks',async()=>{
 const duplicate=await simulate({override:({path,p})=>path===accountPath?json(p.has('after')?urlClicks([[A,5]]):continued([[A,5]],nextUrl({after:'next'}))):null}).run();
 assert.equal(duplicate.channels.threads.account_clicks.reason,'duplicate_link');assert.equal(duplicate.channels.threads.account_clicks.total,null);
 const loop=await simulate({override:({path,p})=>path===accountPath?json(continued([[p.has('after')?B:A,5]],nextUrl({after:'loop'}))):null}).run();
 assert.equal(loop.channels.threads.account_clicks.reason,'pagination_loop');assert.equal(loop.channels.threads.account_clicks.total,null);
});
test('failure on later click page discards totals and preserves independent media insights when safe',async()=>{
 for(const [status,code] of [[400,100],[429,4]]){
  const f=simulate({override:({path,p})=>path===accountPath?(p.has('after')?json({error:{code,message:'sensitive raw URL '+A}},status):json(continued([[A,5]],nextUrl({after:'second'})))):null});
  const r=await f.run(),x=r.channels.threads.account_clicks;
  assert.equal(x.total,null);assert.equal(x.reason,status===429?'http_429':'graph_100');assert.equal(x.pagination.pages_read,1);
  assert.equal(r.channels.threads.summary.views.total,status===429?null:21);
  assert.ok(!JSON.stringify(r).includes(A));
 }
});
test('38 total requests maximum with six click pages, no partial total at cap',async()=>{
 const posts=['instagram','threads'].flatMap((channel,i)=>Array.from({length:10},(_,j)=>publication(channel,'1:'+(j+1),String(9000010000+100*i+j))));
 let page=0;
 const f=simulate({env:{...ENV,SYMBA_TRACKING_SAMPLE:'10'},posts,override:({path})=>path===accountPath?json(continued([['https://s.shopee.com.br/fixture'+(++page),1]],nextUrl({after:'page-'+page}))):null});
 const r=await f.run(),x=r.channels.threads.account_clicks;
 assert.equal(page,6);assert.equal(x.reason,'safe_limit');assert.equal(x.total,null);assert.equal(x.pagination.pages_read,6);
 assert.equal(r.channels.instagram.requests+r.channels.threads.requests,38);
});
test('six complete pages allowed; 5000 distinct URL safety limit',async()=>{
 let page=0;
 const f=simulate({override:({path})=>path===accountPath?json(++page<6?continued([['https://s.shopee.com.br/fixture'+page,1]],nextUrl({after:'page-'+page})):urlClicks([[A,1]])):null});
 const r=await f.run();assert.equal(r.channels.threads.account_clicks.total,6);
 const huge=await simulate({override:({path})=>path===accountPath?json(urlClicks(Array.from({length:5001},(_,i)=>['https://s.shopee.com.br/fixture'+i,1]))):null}).run();
 assert.equal(huge.channels.threads.account_clicks.reason,'safe_limit');assert.equal(huge.channels.threads.account_clicks.total,null);
});
test('dedicated Instagram insights token is preferred only for Instagram and not exported',async()=>{
 const env={...ENV,INSTAGRAM_INSIGHTS_ACCESS_TOKEN:'dedicated-insights-fixture'};
 const r=await simulate({env}).run();
 assert.equal(r.channels.instagram.credential_source,'dedicado');
 assert.equal(r.channels.instagram.summary.views.total,21);
 assert.ok(!(JSON.stringify(r)+trackingSummary(r)+renderTrackingHTML(r)).includes(env.INSTAGRAM_INSIGHTS_ACCESS_TOKEN));
});
test('dedicated token rejection never falls back to publishing token',async()=>{
 const env={...ENV,INSTAGRAM_INSIGHTS_ACCESS_TOKEN:'denied-insights-fixture'};
 const r=await simulate({env,override:({ig,path})=>ig&&path.endsWith('/insights')?json({error:{code:10}},400):null}).run();
 assert.equal(r.channels.instagram.credential_source,'dedicado');assert.equal(r.channels.instagram.requests,2);
 assert.equal(r.channels.instagram.media_stop,'graph_10');assert.equal(r.channels.instagram.summary.views.total,null);
 assert.ok(trackingSummary(r).includes('INSTAGRAM_INSIGHTS_ACCESS_TOKEN'));
 assert.equal(r.channels.threads.account_clicks.total,10);
});
test('dedicated token can be used without publishing token and empty optional secret uses old behavior',async()=>{
 const only=await simulate({env:{...ENV,INSTAGRAM_ACCESS_TOKEN:'',INSTAGRAM_INSIGHTS_ACCESS_TOKEN:'read-only-fixture'}}).run();
 assert.equal(only.channels.instagram.credential_source,'dedicado');assert.equal(only.channels.instagram.summary.views.total,21);
 const old=await simulate({env:{...ENV,INSTAGRAM_INSIGHTS_ACCESS_TOKEN:''}}).run();
 assert.equal(old.channels.instagram.credential_source,'publicador');
});
