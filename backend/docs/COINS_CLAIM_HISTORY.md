# Coins claim and history — automatic credit, acknowledgement only

The existing Add Money and BBPS settlement transactions still credit Coins to
the append-only ledger. A claim never creates another credit. The owner's mobile
app uses a server acknowledgement to decide whether to show the reward popup.
Historical credits remain credited; the first acknowledgement can be made on
an eligible historical receipt without granting any extra Coins.

## API

- POST /api/payments/coins/claim — authenticated active customer; Idempotency-Key
  required; JSON body { "sourceType": "PAYIN" | "BBPS", "requestId": "..." }.
  Returns claimed, alreadyClaimed, coinsEarned, totalCoinsBalance, ledgerEntryId,
  claimedAt. Only a successful transaction with an actual non-reversed credit
  can be acknowledged. A different owner returns 404. A non-successful source
  returns 400. An unposted or reversed credit returns 409. The first accepted
  acknowledgement records its key; that key cannot acknowledge a different
  reward. Replays, including with another key for the same credit, do not
  create another acknowledgement or modify financial balances.
- GET /api/payments/coins/history?pageSize=20&before=123 — authenticated active
  customer. Omit before on the first page; use the returned nextCursor for
  following pages. Page size 1–100. Returns totalCoinsBalance, pendingCoins,
  items and nextCursor. Coins are exact decimal strings with six decimal
  places, not floating-point numbers. Amount is a two-decimal INR string.
  Use the standard ApiResponse envelope and data field.
- GET /api/payments/:requestId and GET /api/bbps/orders/:orderId now include
  coinsClaimed and coinsClaimable. Only show the reward popup when
  coinsClaimable is true. A T+1 payment that is not yet credited is not claimable.
  The existing coinsEarned/coinsCredited fields retain their original precision.

History uses the actual posted ledger (credits minus reversals), not the
unsettled source order amount. Acknowledgement does not hold Coins pending;
pendingCoins is zero. BalanceAfter follows ledger ID order, and paging does not
reset the running balance. The existing dashboard coinsCredited metric remains
unchanged. Bonus, redemption, tiers, and milestones have no approved policy yet;
this feature does not invent them. If legacy ADJUSTMENT entries are present,
their direction requires review before reporting a balance.

## Integration

The independent Coins feature uses migration 063; BBPS 2 already owns migration
062. Integrate 062 before 063 in any environment with real migration history.
Do not run 063 alone against a database that will subsequently need 062. Never
modify applied migrations or delete data. CI uses disposable MySQL fixtures.

Test with npm test, the existing isolated PG5 and BBPS MySQL integration jobs,
and mobile receipt/history integration after the backend API is reviewed.
