-- The payable snapshot is committed together with the payout, never through
-- a separate customer API. Link it to the immutable preview accepted by the
-- customer; one preview can fund at most one payout. Existing rows stay NULL.
ALTER TABLE payout_quotes
  ADD COLUMN confirmed_preview_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL,
  ADD UNIQUE KEY uq_payout_confirmed_preview (confirmed_preview_id),
  ADD CONSTRAINT fk_payout_confirmed_preview_owner
    FOREIGN KEY (confirmed_preview_id, user_id, beneficiary_id)
    REFERENCES payout_quotes(id, user_id, beneficiary_id);
