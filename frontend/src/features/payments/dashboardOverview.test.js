import test from 'node:test';
import assert from 'node:assert/strict';
import { mapDashboardOverview } from './dashboardOverview.js';
const overview = () => ({ balance:'0.00',settlementBalance:'96.53',transactionCount:'25',monthSpent:'0.00',savings:'0.00',coinsCredited:'0.000000',categories:['0.00','0.00'],trend:Array.from({length:7},(_,i)=>({day:`2026-12-0${i+2}`,amount:'0.00'})),transactions:[
  {kind:'payin',id:'7',requestId:'ABC-12345',gateway:'SILVER_PG_5',amount:'98.00',status:'SUCCESS',settlementType:'T_PLUS_1',settlementStatus:'AWAITING_FUNDS',createdAt:'2026-12-07T18:30:00Z'},
  {kind:'payout',id:'7',requestId:'PAYOUT-12',amount:'10.00',status:'FAILED',createdAt:'2026-12-08T01:00:00Z'}] });
test('zero balances remain real values, full count not recent length, and invoice links are scoped by type',()=>{
  const value=mapDashboardOverview(overview());
  assert.equal(value.balance,'0.00'); assert.equal(value.settlementBalance,'96.53'); assert.equal(value.transactionCount,25);
  assert.deepEqual(value.categories,[0,0]); assert.equal(value.trend.length,7);
  assert.equal(value.transactions[0].invoiceUrl,'/user/payments/invoice?requestId=ABC-12345');
  assert.equal(value.transactions[1].invoiceUrl,'/user/payments/dmt/invoice?payoutId=7');
  assert.equal(value.transactions[0].status,'Successful'); assert.notEqual(value.transactions[0].id,value.transactions[1].id);
});
test('instant provider success awaiting wallet credit remains pending, not a completed invoice',()=>{
  const data=overview(); Object.assign(data.transactions[0],{settlementType:'INSTANT',walletCredited:false,settlementStatus:'HELD'});
  assert.equal(mapDashboardOverview(data).transactions[0].status,'PENDING');
});
test('invalid response is rejected instead of inventing zeros',()=>{
  const data=overview(); data.balance=null;
  assert.throws(()=>mapDashboardOverview(data),/Invalid dashboard amount/);
});
