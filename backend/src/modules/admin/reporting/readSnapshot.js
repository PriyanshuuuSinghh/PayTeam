// Consistent read-only snapshot for reports assembled from multiple SELECTs.
// Do not change the isolation level of subsequent pooled transactions.
export async function withReportingSnapshot(db, read) {
  // Injected single-session readers (including unit-test doubles) can own
  // their transaction externally.
  if (typeof db.getConnection !== "function") return read(db);
  const connection = await db.getConnection();
  let reusable = false;
  try {
    await connection.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");
    await connection.query("START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY");
    const result = await read(connection);
    await connection.commit();
    reusable = true;
    return result;
  } catch (error) {
    try { await connection.rollback(); } catch { /* discard uncertain session */ }
    throw error;
  } finally {
    // A failed setup can leave a next-transaction isolation override behind.
    if (reusable) connection.release();
    else connection.destroy();
  }
}
