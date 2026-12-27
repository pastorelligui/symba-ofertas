import test from 'node:test';
import assert from 'node:assert/strict';
import {createCreativeCaptioner, DEFAULT_NVIDIA_MODEL, standardSocialCaption, standardXCaption, validHook, xLength} from './creative-caption.mjs';
import {captions, previewCaptions} from './preview.mjs';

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
