// Display-only nearby suggestions; the user must explicitly choose the exact payable amount.
export function isRoundAmount(value) {
  return /^(?:0|[1-9]\d{0,9})(?:\.0{1,2})?$/.test(value) && Number(value) > 0 && Number(value) % 10 === 0;
}
export function nearbyAmounts(value, random = Math.random) {
  if (!isRoundAmount(value)) return [];
  const original = Number(value);
  const candidates = [-5,-4,-3,-2,-1,1,2,3,4,5].map(delta => original + delta)
    .filter(amount => amount > 0 && amount <= 9999999999 && (original < 10 || amount >= 10));
  for (let i=candidates.length-1; i>0; i--) { const j=Math.floor(random()*(i+1)); [candidates[i],candidates[j]]=[candidates[j],candidates[i]]; }
  return candidates.slice(0,5).sort((a,b)=>a-b).map(String);
}
