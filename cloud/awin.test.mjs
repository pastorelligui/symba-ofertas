import test from "node:test";import assert from "node:assert/strict";import {normalizePromotion,collectAwin} from "./awin.mjs";
const item={promotionId:12,advertiser:{joined:true},title:"Oferta",urlTracking:"https://www.awin1.com/test",type:"promotion"};
test("oferta aprovada sem popularidade inventada",()=>{const r=normalizePromotion(item);assert.equal(r.score,null);assert.equal(r.external_id,"12")});
test("rejeita não afiliados e cupons sem código",()=>{assert.equal(normalizePromotion({...item,advertiser:{joined:false}}),null);assert.equal(normalizePromotion({...item,type:"voucher"}),null)});
test("coleta só anunciantes associados e Brasil",async()=>{const r=await collectAwin({id:"123",token:"fake",request:async(url,opts)=>{assert.equal(JSON.parse(opts.body).filters.membership,"joined");assert.deepEqual(JSON.parse(opts.body).filters.regionCodes,["BR"]);return {promotions:[item]}}});assert.equal(r.length,1)});
