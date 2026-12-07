import test from 'node:test';
import assert from 'node:assert/strict';
import {normalize} from './shopee-sales.mjs';
const n={conversionId:'1',purchaseTime:Math.floor(Date.now()/1000)-60,orders:[{orderId:'test',orderStatus:'PENDING',items:[{itemId:'2',itemName:'Item',qty:2,itemTotalCommission:'1.25'},{itemId:'2',itemName:'Item',qty:1,itemTotalCommission:'0.75'}]}]};
test('aggregate repeated items, deduplicate orders, hash identifier',()=>{const rows=normalize([n,n]);assert.equal(rows.length,1);assert.equal(rows[0].estimated_commission_cents,200);assert.equal(rows[0].quantity,3);assert.equal(rows[0].products.length,1);assert.notEqual(rows[0].order_key,'test')});
test('reject conflicting snapshots',()=>assert.throws(()=>normalize([n,{...n,orders:[{...n.orders[0],orderStatus:'CANCELLED'}]}])));
test('reject missing commission',()=>assert.throws(()=>normalize([{...n,orders:[{...n.orders[0],items:[{itemId:'2',qty:1,itemTotalCommission:null}]}]}])));
