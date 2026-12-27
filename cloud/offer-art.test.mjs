import test from 'node:test';
import assert from 'node:assert/strict';
import {artHeadline,renderOfferArt,previewFeedArts} from './offer-art.mjs';
import {createCreativeCaptioner,standardSocialCaption,offerPrice,offerTitle} from './creative-caption.mjs';
import {previewCaptions} from './preview.mjs';

const offer={source:'shopee',external_id:'test',title:'Cafeteira  Elétrica',price:89.9,price_max:99.9,affiliate_url:'https://s.shopee.com.br/exemplo',image_url:'https://down-br.img.susercontent.com/file/fixture.jpg'};
const hook='O café passa, mas minhas piadas continuam! ☕';
const headline='O café passa, mas minhas piadas continuam!';
const original=standardSocialCaption(offer,'threads');
const text=hook+'\n'+original;
const raw=Buffer.from('test image fixture');
const ok=stdout=>({status:0,stdout:Buffer.from(stdout)});

test('the art reuses only the already-accepted hook, strips emoji only from the art',()=>{
 assert.equal(artHeadline('threads',original,text,true),headline);
 const instagram=standardSocialCaption(offer,'instagram');
 assert.equal(artHeadline('instagram',instagram,hook+'\n'+instagram,true),headline);
 assert.ok(text.startsWith(hook+'\n'));
 assert.equal(artHeadline('threads',original,text,false),null);
 assert.equal(artHeadline('threads',original,original,true),null);
 for(const channel of ['x','instagram_story','facebook','whatsapp','tiktok']){
  assert.equal(artHeadline(channel,original,text,true),null);
 }
});

test('tampered, unrelated, unsafe or multiline caption cannot become an art headline',()=>{
 for(const value of [null,hook,hook+'\n'+original+'alterado','Só hoje com frete grátis!\n'+original,
  'Uma piada boa demais\nLinha extra\n'+original,'**'+hook+'**\n'+original,'Uma piada 日本語 que virou história!\n'+original]){
  assert.equal(artHeadline('threads',original,value,true),null);
 }
});

test('the original renderer receives exact title and price and omits any headline by default',()=>{
 const calls=[];
 const spawn=(command,args,options)=>{
  assert.equal(command,'python3');
  assert.ok(args[0].endsWith('/cloud/publish-art.py'));
  assert.equal(options.input,raw);
  calls.push(JSON.parse(args[1]));
  return ok('default-jpeg');
 };
 assert.equal(renderOfferArt(raw,offer,{spawn}).toString(),'default-jpeg');
 assert.deepEqual(calls,[{title:offerTitle(offer),price:offerPrice(offer),story:false}]);
 calls.length=0;
 assert.equal(renderOfferArt(raw,offer,{spawn,story:true,headline}).toString(),'default-jpeg');
 assert.deepEqual(calls,[{title:offerTitle(offer),price:offerPrice(offer),story:true}]);
});

test('creative rendering failure tries the old art, never another NVIDIA request',()=>{
 const calls=[],logs=[];
 const spawn=(_cmd,args)=>{
  const meta=JSON.parse(args[1]);calls.push(meta);
  return meta.headline?{status:1,stdout:Buffer.alloc(0),stderr:Buffer.from('private debug data')}:ok('default-jpeg');
 };
 assert.equal(renderOfferArt(raw,offer,{spawn,headline,logger:s=>logs.push(s)}).toString(),'default-jpeg');
 assert.deepEqual(calls,[{title:offerTitle(offer),price:offerPrice(offer),story:false,headline},{title:offerTitle(offer),price:offerPrice(offer),story:false}]);
 assert.ok(logs[0].includes('arte padrão'));
 assert.ok(!logs.join('').includes('private debug data'));
});

test('preview renders one shared creative art for BOTH feeds, with one model call',async()=>{
 let aiCalls=0,imageCalls=0;
 const model=createCreativeCaptioner({env:{SYMBA_CREATIVE_AI_ENABLED:'true',NVIDIA_API_KEY:'fake'},logger:()=>{},fetchImpl:async()=>{
  aiCalls++;return {ok:true,status:200,json:async()=>({choices:[{finish_reason:'stop',message:{content:hook}}]})};
 }});
 const preview=await previewCaptions(offer,model);
 const renders=[];
 const arts=await previewFeedArts(offer,preview,{
  fetchImpl:async(url,opts)=>{
   imageCalls++;assert.equal(url.href,offer.image_url);assert.equal(opts.redirect,'error');assert.ok(!opts.headers);
   return new Response(raw,{headers:{'content-type':'image/jpeg'}});
  },
  render:(data,o,opts={})=>{assert.deepEqual(data,raw);assert.equal(o,offer);renders.push(opts.headline||null);return Buffer.from(opts.headline||'default')},
 });
 assert.equal(aiCalls,1);
 assert.equal(imageCalls,1);
 assert.deepEqual(renders,[null,headline]);
 assert.equal(arts.feeds.instagram.image,arts.feeds.threads.image);
 assert.equal(arts.feeds.instagram.creative,true);
 assert.equal(arts.feeds.threads.creative,true);
});

test('identical renderer output is counted as standard, not creative; rejected caption likewise',async()=>{
 const standard={instagram:standardSocialCaption(offer,'instagram'),threads:original};
 const creative={instagram:hook+'\n'+standard.instagram,threads:original};
 const arts=await previewFeedArts(offer,{standard,creative},{
  fetchImpl:async()=>new Response(raw,{headers:{'content-type':'image/jpeg'}}),
  render:()=>Buffer.from('same-standard-image'),
 });
 assert.equal(arts.feeds.instagram.creative,false);
 assert.equal(arts.feeds.threads.creative,false);
 assert.equal(arts.feeds.instagram.image,arts.baseline);
 assert.equal(arts.feeds.threads.image,arts.baseline);
});

test('preview fetch denies unsafe domains, credentials and nonstandard ports before network',async()=>{
 for(const image_url of ['http://down-br.img.susercontent.com/x','https://127.0.0.1/secret','https://fake.susercontent.com.evil.example/x','https://user@down-br.img.susercontent.com/x','https://down-br.img.susercontent.com:1234/x']){
  await assert.rejects(previewFeedArts({...offer,image_url},{standard:{},creative:{}},{fetchImpl:async()=>assert.fail('unsafe URL fetched')}),/não permitido/);
 }
 await assert.rejects(previewFeedArts(offer,{standard:{},creative:{}},{fetchImpl:async()=>new Response('not image',{headers:{'content-type':'text/html'}})}),/inválida/);
});

test('a creative art can differ per channel without using the model again',async()=>{
 const standard={instagram:standardSocialCaption(offer,'instagram'),threads:original};
 const creative={instagram:standard.instagram,threads:text};
 const renders=[];
 const arts=await previewFeedArts(offer,{standard,creative},{
  fetchImpl:async()=>new Response(raw,{headers:{'content-type':'image/jpeg'}}),
  render:(_data,_o,opts={})=>{renders.push(opts.headline||null);return Buffer.from(opts.headline||'default')},
 });
 assert.deepEqual(renders,[null,headline]);
 assert.equal(arts.feeds.instagram.creative,false);
 assert.equal(arts.feeds.threads.creative,true);
});
