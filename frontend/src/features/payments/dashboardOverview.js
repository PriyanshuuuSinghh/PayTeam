import { gatewayName, invoicePath, invoiceStatus } from './pg5Invoice.js';
const moneyPattern = /^\d+\.\d{2}$/;
const dateFormat = new Intl.DateTimeFormat('en-IN',{timeZone:'Asia/Kolkata',dateStyle:'medium',timeStyle:'short'});
const dayFormat = new Intl.DateTimeFormat('en-IN',{timeZone:'UTC',day:'numeric',month:'short'});
function money(value) {
  if (typeof value !== 'string' || !moneyPattern.test(value)) throw new Error('Invalid dashboard amount');
  return value;
}
function chartAmount(value) {
  const exact = BigInt(money(value).replace('.',''));
  if (exact > BigInt(Number.MAX_SAFE_INTEGER)) return null;
  return Number(exact)/100;
}
function rowStatus(status) {
  return status === 'SUCCESS' ? 'Successful' : status === 'FAILED' ? 'Failed' : status;
}
export function mapDashboardOverview(data) {
  if (!data || !/^\d+$/.test(String(data.transactionCount)) || !/^\d+(?:\.\d{1,6})?$/.test(String(data.coinsCredited)) ||
      !Array.isArray(data.categories) || data.categories.length!==2 || !Array.isArray(data.trend) || data.trend.length!==7 || !Array.isArray(data.transactions)) throw new Error('Invalid dashboard response');
  const count = BigInt(data.transactionCount);
  if (count > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('Unsupported transaction count');
  const categories = data.categories.map(chartAmount);
  const trend = data.trend.map(row=>({label:dayFormat.format(new Date(row.day+'T00:00:00Z')),amount:chartAmount(row.amount)}));
  const transactions = data.transactions.map(row=>{
    if (!['payin','payout'].includes(row.kind) || !/^\d+$/.test(String(row.id)) || typeof row.requestId!=='string' || typeof row.status!=='string') throw new Error('Invalid dashboard transaction');
    const date = new Date(row.createdAt);
    return { id:`${row.kind}:${row.id}`, date:row.createdAt && Number.isFinite(date.getTime())?dateFormat.format(date):'—',
      service:row.kind==='payout'?'Payout':'Add Money', description:row.kind==='payout'?row.requestId:gatewayName(row.gateway)+' · '+row.requestId,
      invoiceUrl:row.kind==='payout'?'/user/payments/dmt/invoice?payoutId='+encodeURIComponent(row.id):invoicePath(row.requestId),
      amount:money(row.amount),status:rowStatus(row.kind==='payin'?invoiceStatus(row):row.status) };
  });
  return {balance:money(data.balance),settlementBalance:money(data.settlementBalance),transactionCount:Number(count),
    monthSpent:money(data.monthSpent),savings:money(data.savings),coinsCredited:String(data.coinsCredited),
    categories:categories.every(v=>v!==null)?categories:null,trend:trend.every(v=>v.amount!==null)?trend:null,transactions};
}
