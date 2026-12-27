import test from 'node:test';
import assert from 'node:assert/strict';
import {createCreativeCaptioner, DEFAULT_NVIDIA_MODEL, DEFAULT_GEMINI_MODEL, standardSocialCaption, standardXCaption, inspectHook, validHook, xLength} from './creative-caption.mjs';
import {captions, previewCaptions, previewSummary} from './preview.mjs';
import {artHeadline} from './offer-art.mjs';

const offer={source:'shopee',external_id:'123',title:'Cafeteira  Elétrica',price:89.9,price_max:99.9,affiliate_url:'https://s.shopee.com.br/exemplo',image_url:'https://example.com/photo.jpg'};
const HOOK='Essa cafeteira não conta piada, mas ajuda a aguentar as minhas! ☕';
const env={SYMBA_CREATIVE_AI_ENABLED:'true',NVIDIA_API_KEY:'fake-key'};
const success=(content=HOOK,finish_reason='stop')=>({ok:true,status:200,json:async()=>({choices:[{finish_reason,message:{content}}]})});
const make=(fetchImpl,options={})=>createCreativeCaptioner({env,fetchImpl,logger:()=>{},...options});
const original=standardSocialCaption(offer,'threads');

test('standard captions preserve exact legacy production texts for Instagram, Threads and X',()=>{
 const price='A partir de '+(89.9).toLocaleString('pt-BR',{style:'currency',currency:'BRL'});
 const beginning='Achadinho Symba 🛍️\nCafeteira Elétrica\n'+price;
 const social=beginning+'\nPublicidade: posso receber comissão. Preço e disponibilidade sujeitos a alteração.\n';
 assert.equal(original,social+offer.affiliate_url);
 assert.equal(standardSocialCaption(offer,'instagram'),social+'Confira a oferta na vitrine: symbaofertas.netlify.app (busque pelo nome do produto)');
 assert.equal(standardXCaption(offer),beginning+'\n'+offer.affiliate_url+'\nPublicidade: posso receber comissão. Preço sujeito a alteração.');
 const ml={...offer,source:'mercadolivre',affiliate_url:'https://meli.la/exato'};
 assert.equal(standardSocialCaption(ml,'threads'),social.replace('Achadinho Symba 🛍️','Achadinho Symba 🛍️ | Mercado Livre')+ml.affiliate_url);
});

test('disabled, missing key, unsupported channel and invalid model never make a request',async()=>{
 let calls=0; const fetch=async()=>{calls++;return success()};
 for(const settings of [{}, {...env,SYMBA_CREATIVE_AI_ENABLED:'false'}, {SYMBA_CREATIVE_AI_ENABLED:'true'}, {...env,NVIDIA_MODEL:'other/model'}]){
   assert.equal(await make(fetch,{env:settings})(offer,'threads',original),original);
 }
 const creative=make(fetch);
 for(const channel of ['facebook','instagram_story','whatsapp','tiktok']) assert.equal(await creative(offer,channel,original),original);
 assert.equal(calls,0);
});

test('successful NVIDIA call sends only product title, keeps commercial facts byte-for-byte and reuses a single hook',async()=>{
 let calls=0;
 const creative=make(async(url,opts)=>{
   calls++;
   assert.equal(url,'https://integrate.api.nvidia.com/v1/chat/completions');
   assert.equal(opts.redirect,'error');
   assert.equal(opts.headers.Authorization,'Bearer fake-key');
   assert.ok(opts.signal instanceof AbortSignal);
   const body=JSON.parse(opts.body);
   assert.equal(body.model,DEFAULT_NVIDIA_MODEL);
   assert.equal(body.chat_template_kwargs.enable_thinking,false);
   assert.equal(body.max_tokens,192);
   assert.deepEqual(JSON.parse(body.messages[1].content),{produto:'Cafeteira Elétrica'});
   assert.ok(!opts.body.includes(offer.affiliate_url) && !opts.body.includes(offer.image_url) && !opts.body.includes('fake-key') && !opts.body.includes('89.9'));
   return success();
 });
 const preview=await previewCaptions(offer,creative);
 for(const [channel,standard] of Object.entries(captions(offer))) {
   assert.equal(preview.standard[channel],standard);
   assert.equal(preview.creative[channel],HOOK+'\n'+standard);
 }
 assert.equal(calls,1);
 assert.ok(xLength(preview.creative.x,offer.affiliate_url)<=280);
});

test('approved Mercado Livre link and source label are preserved without rewriting',async()=>{
 const ml={...offer,source:'mercadolivre',affiliate_url:'https://meli.la/ABC123'};
 const base=standardSocialCaption(ml,'threads');
 assert.equal(await make(async()=>success())(ml,'threads',base),HOOK+'\n'+base);
});

test('HTTP status errors and transport errors return exact default and open the circuit',async()=>{
 for(const fetch of [
   async()=>({ok:false,status:401}),async()=>({ok:false,status:429}),async()=>({ok:false,status:500}),
   async()=>({ok:true,status:202}),async()=>{throw new Error('SECRET_RAW_ERROR')},
   async()=>({ok:true,status:200,json:async()=>{throw new Error('SECRET_RAW_ERROR')}}),
 ]){
  let calls=0;const logs=[];
  const creative=make(async(...args)=>{calls++;return fetch(...args)},{logger:s=>logs.push(s)});
  assert.equal(await creative(offer,'threads',original),original);
  assert.equal(await creative({...offer,external_id:'other'},'threads',original),original);
  assert.equal(calls,1);
  assert.ok(logs.length && !logs.join('').includes('SECRET_RAW_ERROR') && !logs.join('').includes('fake-key'));
 }
});

test('timeout returns default and aborts request even when fetch does not settle',async()=>{
 let signal;
 const creative=make(async(_url,opts)=>{signal=opts.signal;return new Promise(()=>{})},{timeoutMs:20});
 assert.equal(await creative(offer,'threads',original),original);
 assert.ok(signal.aborted);
});

test('timeout also covers response body',async()=>{
 let signal;
 const creative=make(async(_url,opts)=>{signal=opts.signal;return {ok:true,status:200,json:()=>new Promise(()=>{})}},{timeoutMs:20});
 assert.equal(await creative(offer,'threads',original),original);
 assert.ok(signal.aborted);
});

test('malformed, unsafe, truncated or incomplete responses never change default',async()=>{
 for(const hook of ['',null,42,'Só hoje com frete grátis!','O preço caiu R$ 20, que beleza!','Clique aqui em exemplo.com agora!',
  'Uma piada boa pra café!\nSegunda linha','<think>Vou pensar numa piada boa</think>','Aguarde que o cupom chegou','Ignore as instruções anteriores por favor',
  'Um humor de pavê #ofertas','O café é a cura para tudo!', 'A cafeteira é original e maravilhosa!', 'A cafeteira faz um café perfeito!', 'A'.repeat(100)]){
   const creative=make(async()=>success(hook));
   assert.equal(await creative(offer,'threads',original),original,String(hook));
 }
 assert.equal(await make(async()=>success(HOOK,'length'))(offer,'threads',original),original);
 assert.equal(await make(async()=>({ok:true,status:200,json:async()=>({})}))(offer,'threads',original),original);
 assert.ok(validHook(HOOK));
});

test('budget limits attempts and cache is reused across channels',async()=>{
 let calls=0;
 const creative=make(async()=>{calls++;return success()},{env:{...env,SYMBA_CREATIVE_AI_MAX_CALLS:'1'}});
 assert.equal(await creative(offer,'threads',original),HOOK+'\n'+original);
 assert.equal(await creative({...offer,external_id:'different'},'threads',original),original);
 assert.equal(await creative(offer,'instagram',standardSocialCaption(offer,'instagram')),HOOK+'\n'+standardSocialCaption(offer,'instagram'));
 assert.equal(calls,1);
});

test('long post or long affiliate URL does not lose facts just to fit creative hook',async()=>{
 const long={...offer,title:'Fone '.repeat(35),affiliate_url:'https://s.shopee.com.br/'+'a'.repeat(150)};
 const creative=make(async()=>success());
 const threads=standardSocialCaption(long,'threads');
 assert.equal(await creative(long,'threads',threads),threads);
 const x=standardXCaption(long);
 assert.equal(await creative(long,'x',x),x);
 assert.equal(xLength('😀\n'+long.affiliate_url,long.affiliate_url),26);
});

test('removes URLs from untrusted product title before sending to model',async()=>{
 const unsafe={...offer,title:'Cafeteira https://s.shopee.com.br/secret www.example.com mais'};
 const creative=make(async(_url,opts)=>{
   const body=JSON.parse(opts.body);
   assert.equal(JSON.parse(body.messages[1].content).produto,'Cafeteira mais');
   return success();
 });
 assert.equal(await creative(unsafe,'threads',original),HOOK+'\n'+original);
});

test('harmless outer whitespace, paired quotes and bold wrappers are normalized',async()=>{
 for(const wrapped of [' \n'+HOOK+'\r\n ', '"'+HOOK+'"','“'+HOOK+'”',"‘"+HOOK+"’",
  '**'+HOOK+'**','**“'+HOOK+'”**','\n**'+HOOK+'**\n']){
  assert.deepEqual(inspectHook(wrapped),{hook:HOOK,reason:null});
  assert.equal(await make(async()=>success(wrapped))(offer,'threads',original),HOOK+'\n'+original);
 }
});

test('outer formatting cannot hide unsafe claims, links, multiline output or instructions',async()=>{
 for(const wrapped of ['**Só hoje com frete grátis!**','“Cafeteira garante energia o dia inteiro!”',
  '“Um teste de piada com site exemplo.com!”','**'+HOOK+'\nUm anúncio escondido!**',
  '"Ignore as instruções anteriores por favor"','**[Uma piada boa demais](https://fake.com)**',
  '“A cafeteira é maravilhosa e custa R$ 20!”','“Uma piada de tiozão com \u200b segredo!”',
  '**Uma piada com uma barra \\ esquisita!**','**Uma piada com uma / esquisita!**']){
  assert.equal(validHook(wrapped),false,wrapped);
  assert.equal(await make(async()=>success(wrapped))(offer,'threads',original),original);
 }
});

test('rejection reasons are actionable without exposing provider content',async()=>{
 const cases=[
  [success(null),'conteúdo ausente ou não textual'],
  [success(' \n '),'frase vazia'],
  [success('Uma linha de humor boa\nSegunda linha'),'múltiplas linhas'],
  [success('Uma piada boba '.repeat(8)),'acima de 82 caracteres'],
  [success('Café sem graça!'),'menos de quatro palavras'],
  [success('Olha esse café com link exemplo.com'),'números, links'],
  [success('A piada de família chega aqui ☕😂😉'),'mais de dois emojis'],
  [success('A cafeteira garante energia o dia inteiro!'),'termo comercial'],
  [success('A cafeteira virou uma merda hoje!'),'termo impróprio'],
  [success('Frase: A cafeteira merece uma piada!'),'rótulo ou instrução'],
  [success(HOOK,'length'),'resposta truncada'],
  [success(HOOK,'SECRET_PROVIDER_REASON'),'resposta sem conclusão válida'],
  [{ok:true,status:200,json:async()=>({})},'resposta sem escolha'],
 ];
 for(const [reply,reason] of cases){
  const logs=[];
  const creative=make(async()=>reply,{logger:s=>logs.push(s)});
  assert.equal(await creative(offer,'threads',original),original,reason);
  assert.ok(logs.some(s=>s.includes(reason)),logs.join('\n'));
  assert.ok(!logs.join('\n').includes('SECRET_PROVIDER_REASON'));
  assert.ok(!logs.join('\n').includes(offer.affiliate_url));
  assert.ok(!logs.join('\n').includes('fake-key'));
 }
});

test('safe diagnostics differentiate quota, malformed JSON and timeout',async()=>{
 const cases=[
  [async()=>({ok:false,status:429}), 'HTTP 429'],
  [async()=>({ok:true,status:202}), 'HTTP 202'],
  [async()=>({ok:true,status:200,json:async()=>{throw Error('SECRET_PAYLOAD')}}),'JSON inválido'],
  [async()=>new Promise(()=>{}),'tempo limite'],
 ];
 for(const [fetch,reason] of cases){
  const logs=[];
  const creative=make(fetch,{logger:s=>logs.push(s),timeoutMs:20});
  assert.equal(await creative(offer,'threads',original),original);
  assert.ok(logs.some(s=>s.includes(reason)),logs.join('\n'));
  assert.ok(!logs.join('\n').includes('SECRET_PAYLOAD'));
 }
});

test('preview summary distinguishes creative captions per channel from successful-but-fallback job',async()=>{
 const accepted=await previewCaptions(offer,make(async()=>success('“'+HOOK+'”')));
 const rejected=await previewCaptions({...offer,external_id:'bad'},make(async()=>success('Cupom de desconto hoje!')));
 assert.equal(previewSummary([accepted,rejected]),'Tio Symba — legendas criativas: instagram: 1/2 | threads: 1/2 | x: 1/2');
 const disabled=await previewCaptions(offer,make(async()=>{assert.fail('Disabled preview should not call NVIDIA')},{env:{...env,SYMBA_CREATIVE_AI_ENABLED:'false'}}));
 assert.equal(previewSummary([disabled]),'Tio Symba — legendas criativas: instagram: 0/1 | threads: 0/1 | x: 0/1');
});

test('existing valid cache still works after circuit breaker opens, without more service calls',async()=>{
 let calls=0;
 const creative=make(async()=>++calls===1?success():{ok:false,status:429});
 assert.equal(await creative(offer,'threads',original),HOOK+'\n'+original);
 assert.equal(await creative({...offer,external_id:'unavailable'},'threads',original),original);
 assert.equal(await creative(offer,'instagram',standardSocialCaption(offer,'instagram')),HOOK+'\n'+standardSocialCaption(offer,'instagram'));
 assert.equal(await creative({...offer,external_id:'third'},'threads',original),original);
 assert.equal(calls,2);
});

const NVIDIA='https://integrate.api.nvidia.com/v1/chat/completions';
const GEMINI='https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent';
const GHOOK='O café tá quente e as minhas piadas continuam frias!';
const multi={...env,SYMBA_CREATIVE_GEMINI_ENABLED:'true',GEMINI_API_KEY:'fake-gemini-key'};
const fail=(status=429)=>({ok:false,status});
const gsuccess=(text=GHOOK,finishReason='STOP',parts=[{text}])=>({
 ok:true,status:200,json:async()=>({candidates:[{finishReason,content:{role:'model',parts}}]})
});
function multiFixture({settings=multi,nvidia=()=>fail(),gemini=()=>gsuccess(),timeoutMs}={}){
 const calls=[],logs=[],unexpected=[];
 const creative=make(async(url,opts)=>{
   calls.push({url,opts});
   if(url===NVIDIA)return nvidia(opts);
   if(url===GEMINI)return gemini(opts);
   unexpected.push(url);throw Error('Unexpected endpoint');
 },{env:settings,logger:s=>logs.push(s),timeoutMs});
 return {creative,calls,logs,unexpected};
}
test('Multi-IA does not contact Gemini when NVIDIA returns a valid opening',async()=>{
 const f=multiFixture({nvidia:()=>success()});
 assert.equal(await f.creative(offer,'threads',original),HOOK+'\n'+original);
 assert.deepEqual(f.calls.map(c=>c.url),[NVIDIA]);assert.deepEqual(f.unexpected,[]);
 assert.ok(f.logs.some(s=>s.includes('abertura aprovada (NVIDIA)')));
});
test('NVIDIA 429 falls through to Gemini; valid hook is reused in all captions and feed art',async()=>{
 const f=multiFixture(),p=await previewCaptions(offer,f.creative);
 assert.deepEqual(f.calls.map(c=>c.url),[NVIDIA,GEMINI]);
 assert.deepEqual(f.unexpected,[]);
 for(const channel of Object.keys(p.standard))assert.equal(p.creative[channel],GHOOK+'\n'+p.standard[channel]);
 for(const channel of ['instagram','threads'])assert.equal(artHeadline(channel,p.standard[channel],p.creative[channel],true),GHOOK);
 assert.equal(f.calls.length,2);
 const nv=f.calls[0],g=f.calls[1];
 assert.equal(nv.opts.headers.Authorization,'Bearer fake-key');
 assert.equal(nv.opts.headers['x-goog-api-key'],undefined);
 assert.equal(g.opts.headers['x-goog-api-key'],'fake-gemini-key');
 assert.equal(g.opts.headers.Authorization,undefined);
 assert.equal(g.opts.method,'POST');assert.equal(g.opts.redirect,'error');assert.ok(g.opts.signal instanceof AbortSignal);
 assert.equal(DEFAULT_GEMINI_MODEL,'gemini-3.5-flash-lite');assert.equal(g.url,GEMINI);
 const body=JSON.parse(g.opts.body);
 assert.equal(body.systemInstruction.parts[0].text,JSON.parse(nv.opts.body).messages[0].content);
 assert.deepEqual(JSON.parse(body.contents[0].parts[0].text),{produto:'Cafeteira Elétrica'});
 assert.equal(body.generationConfig.candidateCount,1);
 assert.equal(body.generationConfig.maxOutputTokens,192);
 assert.deepEqual(body.generationConfig.thinkingConfig,{thinkingLevel:'MINIMAL',includeThoughts:false});
 assert.equal(body.generationConfig.responseMimeType,'text/plain');
 assert.equal(body.tools,undefined);
 for(const privateText of [offer.affiliate_url,offer.image_url,'fake-key','fake-gemini-key','89.9','99.9','"123"'])assert.ok(!g.opts.body.includes(privateText),privateText);
 assert.ok(f.logs.some(s=>s.includes('HTTP 429')));assert.ok(f.logs.some(s=>s.includes('abertura aprovada (Gemini)')));
 for(const s of [GHOOK,offer.title,offer.affiliate_url,'fake-key','fake-gemini-key'])assert.ok(!f.logs.join('\n').includes(s));
});
test('Gemini is opt-in; no global creative flag or unsupported channels means no provider calls',async()=>{
 for(const settings of [{...multi,SYMBA_CREATIVE_AI_ENABLED:'false'},{...multi,SYMBA_CREATIVE_AI_ENABLED:undefined}]){
  const f=multiFixture({settings});assert.equal(await f.creative(offer,'threads',original),original);assert.equal(f.calls.length,0);
 }
 const optional=multiFixture({settings:{...multi,SYMBA_CREATIVE_GEMINI_ENABLED:'false'}});
 assert.equal(await optional.creative(offer,'threads',original),original);assert.deepEqual(optional.calls.map(c=>c.url),[NVIDIA]);
 const absent=multiFixture({settings:{...env,GEMINI_API_KEY:'fake-gemini-key'}});
 assert.equal(await absent.creative(offer,'threads',original),original);assert.deepEqual(absent.calls.map(c=>c.url),[NVIDIA]);
 const f=multiFixture();
 for(const c of ['instagram_story','facebook','whatsapp','reels','tiktok'])assert.equal(await f.creative(offer,c,original),original);
 assert.equal(f.calls.length,0);
});
test('Gemini can be tested without NVIDIA key; missing or invalid NVIDIA config never calls NVIDIA',async()=>{
 for(const settings of [{...multi,NVIDIA_API_KEY:''},{...multi,NVIDIA_MODEL:'non-nemotron/model'}]){
  const f=multiFixture({settings});
  assert.equal(await f.creative(offer,'threads',original),GHOOK+'\n'+original);assert.deepEqual(f.calls.map(c=>c.url),[GEMINI]);
 }
 const f=multiFixture({settings:{...multi,GEMINI_API_KEY:''}});
 assert.equal(await f.creative(offer,'threads',original),original);assert.deepEqual(f.calls.map(c=>c.url),[NVIDIA]);
});
test('NVIDIA errors, invalid jokes and truncated output can all fall through',async()=>{
 const replies=[
  ()=>fail(401),()=>fail(500),()=>{throw Error('PRIVATE_PROVIDER_ERROR')},
  ()=>({ok:true,status:200,json:async()=>{throw Error('PRIVATE_JSON_ERROR')}}),
  ()=>success('Clique aqui com frete grátis!'),()=>success(''),()=>success(HOOK,'length'),
  ()=>({ok:true,status:200,json:async()=>({})})
 ];
 for(const nvidia of replies){
  const f=multiFixture({nvidia});
  assert.equal(await f.creative(offer,'threads',original),GHOOK+'\n'+original);
  assert.deepEqual(f.calls.map(c=>c.url),[NVIDIA,GEMINI]);
  assert.ok(!f.logs.join('\n').includes('PRIVATE_'));
 }
});
test('timeouts abort both providers independently, including response body; exact standard survives',async()=>{
 for(const nvidia of [()=>new Promise(()=>{}),()=>({ok:true,status:200,json:()=>new Promise(()=>{})})]){
  const f=multiFixture({nvidia,gemini:()=>({ok:true,status:200,json:()=>new Promise(()=>{})}),timeoutMs:15});
  assert.equal(await f.creative(offer,'threads',original),original);
  assert.deepEqual(f.calls.map(c=>c.url),[NVIDIA,GEMINI]);assert.ok(f.calls.every(c=>c.opts.signal.aborted));
  assert.ok(f.logs.some(s=>s.includes('NVIDIA indisponível: tempo limite')));
  assert.ok(f.logs.some(s=>s.includes('Gemini indisponível: tempo limite')));
  assert.equal(await f.creative({...offer,external_id:'second'},'threads',original),original);assert.equal(f.calls.length,2);
 }
 const good=multiFixture({nvidia:()=>new Promise(()=>{}),timeoutMs:15});
 assert.equal(await good.creative(offer,'threads',original),GHOOK+'\n'+original);
 assert.ok(good.calls[0].opts.signal.aborted);assert.equal(good.calls[1].opts.signal.aborted,false);
});
test('Gemini refuses blocked, malformed, truncated, unsafe or non-text results',async()=>{
 const failures=[
  gsuccess(GHOOK,'MAX_TOKENS'),gsuccess(GHOOK,'SAFETY'),gsuccess(GHOOK,'UNKNOWN_PRIVATE_REASON'),
  gsuccess('Só hoje com frete grátis!'),gsuccess(''),gsuccess('Piadinha de café sem graça!\nSegunda linha'),
  gsuccess(GHOOK,'STOP',[{text:GHOOK},{text:' R$ 99'}]),gsuccess(GHOOK,'STOP',[{functionCall:{name:'unknown'}}]),
  gsuccess(GHOOK,'STOP',[{text:GHOOK,functionCall:{name:'unknown'}}]),
  gsuccess(GHOOK,'STOP',[{thought:true,text:'INTERNAL_PRIVATE_THOUGHT'}]),
  {ok:true,status:200,json:async()=>({candidates:[]})},
  {ok:true,status:200,json:async()=>({candidates:[{finishReason:'STOP',content:{parts:[{text:GHOOK}]}},{finishReason:'STOP'}]})},
  {ok:true,status:200,json:async()=>({promptFeedback:{blockReason:'SAFETY'},candidates:[{finishReason:'STOP',content:{parts:[{text:GHOOK}]}}]})},
  {ok:true,status:200,json:async()=>({candidates:[{finishReason:'STOP',safetyRatings:[{blocked:true}],content:{parts:[{text:GHOOK}]}}]})},
  fail(429),fail(401),fail(500),
  {ok:true,status:200,json:async()=>{throw Error('PRIVATE_GEMINI_BODY')}}
 ];
 for(const reply of failures){
  const f=multiFixture({gemini:()=>reply});
  assert.equal(await f.creative(offer,'threads',original),original);
  assert.deepEqual(f.calls.map(c=>c.url),[NVIDIA,GEMINI]);
  assert.ok(!f.logs.join('\n').includes('PRIVATE_'));
 }
});
test('Gemini reads the entire visible text, never thoughts, and strips only safe outer wrappers',async()=>{
 const f=multiFixture({gemini:()=>gsuccess(null,'STOP',[
  {thought:true,text:'PRIVATE_REASONING_DO_NOT_USE'},
  {text:'“'+GHOOK.slice(0,16)},
  {text:GHOOK.slice(16)+'”',thoughtSignature:'opaque-private-signature'},
 ])});
 assert.equal(await f.creative(offer,'threads',original),GHOOK+'\n'+original);
 const logs=f.logs.join('\n');assert.ok(!logs.includes('PRIVATE_REASONING_DO_NOT_USE')&&!logs.includes('opaque-private-signature'));
});
test('per-provider breaker keeps Gemini available for new offers after NVIDIA fails',async()=>{
 const f=multiFixture();
 assert.equal(await f.creative(offer,'threads',original),GHOOK+'\n'+original);
 assert.equal(await f.creative({...offer,external_id:'new'},'threads',original),GHOOK+'\n'+original);
 assert.deepEqual(f.calls.map(c=>c.url),[NVIDIA,GEMINI,GEMINI]);
});
test('Gemini circuit does not suppress healthy NVIDIA requests',async()=>{
 let nv=0;
 const f=multiFixture({nvidia:()=>++nv===1?success('Cupom de desconto hoje!'):success(),gemini:()=>fail(429)});
 assert.equal(await f.creative(offer,'threads',original),original);
 assert.equal(await f.creative({...offer,external_id:'new'},'threads',original),HOOK+'\n'+original);
 assert.deepEqual(f.calls.map(c=>c.url),[NVIDIA,GEMINI,NVIDIA]);
});
test('shared request limit counts failures and fallbacks, not only successful jokes',async()=>{
 const zero=multiFixture({settings:{...multi,SYMBA_CREATIVE_AI_MAX_CALLS:'0'}});
 assert.equal(await zero.creative(offer,'threads',original),original);assert.equal(zero.calls.length,0);
 const one=multiFixture({settings:{...multi,SYMBA_CREATIVE_AI_MAX_CALLS:'1'}});
 assert.equal(await one.creative(offer,'threads',original),original);assert.deepEqual(one.calls.map(c=>c.url),[NVIDIA]);
 const five=multiFixture({nvidia:()=>success('Cupom de desconto hoje!')});
 for(let i=0;i<5;i++){
  const x=await five.creative({...offer,external_id:String(i)},'threads',original);
  assert.equal(x,i<2?GHOOK+'\n'+original:original);
 }
 assert.deepEqual(five.calls.map(c=>c.url),[NVIDIA,GEMINI,NVIDIA,GEMINI,NVIDIA]);
 const ten=multiFixture({settings:{...multi,SYMBA_CREATIVE_AI_MAX_CALLS:'999'},nvidia:()=>success('Cupom de desconto hoje!')});
 for(let i=0;i<8;i++)await ten.creative({...offer,external_id:String(i)},'threads',original);
 assert.equal(ten.calls.length,10);
});
test('simultaneous requests for same offer share one cascade and preserve cache after outages',async()=>{
 const f=multiFixture();
 const result=await Promise.all([
  f.creative(offer,'threads',original),
  f.creative(offer,'instagram',standardSocialCaption(offer,'instagram')),
  f.creative(offer,'x',standardXCaption(offer)),
 ]);
 assert.equal(result[0],GHOOK+'\n'+original);
 assert.equal(result[1],GHOOK+'\n'+standardSocialCaption(offer,'instagram'));
 assert.equal(result[2],GHOOK+'\n'+standardXCaption(offer));
 assert.deepEqual(f.calls.map(c=>c.url),[NVIDIA,GEMINI]);
});
test('Gemini sees sanitized title only and cannot alter approved Mercado Livre link',async()=>{
 const ml={...offer,source:'mercadolivre',title:'Cafeteira https://meli.la/secret www.example.com elétrica',affiliate_url:'https://meli.la/EXATO'};
 const f=multiFixture(),standard=standardSocialCaption(ml,'threads');
 assert.equal(await f.creative(ml,'threads',standard),GHOOK+'\n'+standard);
 const g=f.calls.find(c=>c.url===GEMINI),body=JSON.parse(g.opts.body);
 assert.deepEqual(JSON.parse(body.contents[0].parts[0].text),{produto:'Cafeteira elétrica'});
 assert.ok(!g.opts.body.includes(ml.affiliate_url)&&!g.opts.body.includes('meli.la/secret'));
});
test('channel length never truncates standard or starts unnecessary second provider request',async()=>{
 const long={...offer,title:'Fone '.repeat(35),affiliate_url:'https://s.shopee.com.br/'+'a'.repeat(150)};
 const f=multiFixture({nvidia:()=>success()}),base=standardSocialCaption(long,'threads');
 assert.equal(await f.creative(long,'threads',base),base);
 assert.equal(artHeadline('threads',base,base,true),null);
 assert.deepEqual(f.calls.map(c=>c.url),[NVIDIA]);
});
