// Call with the user's wallet row already locked. A current read includes
// reservations committed before that lock was acquired, even in a transaction
// that opened an earlier MySQL REPEATABLE READ snapshot.
async function activePayoutReservationPaise(connection, userId) {
  const [rows] = await connection.execute(
    `SELECT CAST(amount_paise AS CHAR) AS amount_paise
    FROM payout_reservations WHERE user_id = CAST(? AS UNSIGNED) AND state = 'HELD' FOR SHARE`,
    [userId],
  );
  return rows.reduce((total, row) => total + BigInt(row.amount_paise), 0n);
}

export { activePayoutReservationPaise };
