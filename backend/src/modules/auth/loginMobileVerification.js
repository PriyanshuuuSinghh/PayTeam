// Called only after the login OTP store has matched an SMS-delivered challenge.
// The conditional update prevents a concurrent contact or account change from
// transferring verification to a different number. Existing timestamps remain.
export async function persistLoginMobileVerification(db, account) {
  const role = Number(account?.role_id);
  if (account?.status !== "active" || ![1, 2].includes(role) ||
      !/^[1-9]\d*$/.test(String(account.id)) ||
      !Number.isInteger(account.token_version) || account.token_version < 0 ||
      account.token_version > 0xffffffff ||
      typeof account.mobile !== "string" || !account.mobile.trim()) {
    return false;
  }
  const [result] = await db.execute(
    `UPDATE users SET mobile_verified_at = UTC_TIMESTAMP(3)
       WHERE id = ? AND token_version = ? AND role_id = ?
         AND BINARY mobile = BINARY ? AND status = 'active'
         AND mobile_verified_at IS NULL`,
    [account.id, account.token_version, role, account.mobile],
  );
  return result.affectedRows === 1;
}
