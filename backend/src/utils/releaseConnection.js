export async function releaseConnection(connection, rollback = false) {
  if (!connection) return;

  try {
    if (rollback) {
      await connection.rollback();
    }
    connection.release();
  } catch {
    try {
      connection.destroy();
    } catch {
      // Never reuse a connection after failed cleanup.
    }
  }
}
