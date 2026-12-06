import test from "node:test";
import assert from "node:assert/strict";
import {scoreOffer} from "./score.mjs";
test("sem indicadores não inventa pontuação",()=>assert.equal(scoreOffer({}).score,null));
test("desconto sozinho não prova tendência",()=>{const r=scoreOffer({discount:60});assert.equal(r.trend_measured,false);assert.equal(r.evidence_weight,20);});
test("crescimento usa observações reais",()=>{const r=scoreOffer({sales:2000,observed_at:"2026-12-06T12:00:00Z"},{sales:1000,observed_at:"2026-12-06T10:00:00Z"});assert.equal(r.trend_measured,true);assert.ok(r.score<=100);});
test("redução no contador não é crescimento",()=>assert.equal(scoreOffer({sales:1,observed_at:"2026-12-06T12:00:00Z"},{sales:200,observed_at:"2026-12-06T10:00:00Z"}).trend_measured,false));
