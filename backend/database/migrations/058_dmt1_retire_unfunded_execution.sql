-- The old development budget was only a singleton concurrency lock. It holds
-- no transaction or accounting records and no current runtime reads it.
-- Keep the historical payout rows, events and request claims: they may describe
-- real transfers and still protect receipts, beneficiary history and retries.
--
-- Close the database write paths for NEW unfunded payouts and claims while
-- retaining existing rows and the ability to append authorized audit evidence
-- about existing historical transactions. Funded WALLET claims are unaffected.
CREATE TRIGGER IF NOT EXISTS dmt_legacy_payouts_no_insert
  BEFORE INSERT ON dmt_dev_unfunded_payouts FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Unfunded development payout execution has been retired';

CREATE TRIGGER IF NOT EXISTS dmt_payout_claims_wallet_only
  BEFORE INSERT ON dmt_payout_request_claims FOR EACH ROW
BEGIN
  IF NEW.funding_mode <> 'WALLET' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'New DMT payout claims require wallet funding';
  END IF;
END;

DROP TABLE IF EXISTS dmt_dev_unfunded_budget;
