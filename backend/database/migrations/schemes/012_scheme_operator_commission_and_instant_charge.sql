ALTER TABLE scheme_operator_pricing
  ADD COLUMN commission JSON NULL AFTER charge,
  ADD COLUMN instant_charge JSON NULL AFTER cashback,
  ADD CONSTRAINT chk_scheme_operator_commission_object
    CHECK (commission IS NULL OR JSON_TYPE(commission) = 'OBJECT'),
  ADD CONSTRAINT chk_scheme_operator_instant_charge_object
    CHECK (instant_charge IS NULL OR JSON_TYPE(instant_charge) = 'OBJECT');
