import pool from "../../config/db.js";
import { guardPaymentDatabaseCall as guardedCall } from "./payment.errors.js";
import { createPayoutReceiptRepository } from "./payout/payoutReceipt.repository.js";
import { createAccountVerification } from "./payout/accountVerification.js";
import { createDmtCustomerRepository } from "./payout/dmtCustomer.js";
import { createPayoutFundingRepository } from "./payout/payoutFunding.repository.js";
import { createPayoutDispatchRepository } from "./payout/payoutDispatch.repository.js";
import { createLegacyPaymentSchemeRepository } from "./operations/legacyPaymentScheme.repository.js";
import { createSchemeManagedAddMoneyRepository } from "./operations/schemeManagedAddMoney.repository.js";
import { createPaymentOperationsRepository } from "./operations/paymentOperations.repository.js";
import { createBillPaymentRepository, mapEnquiry } from "./operations/billPayment.repository.js";
import { mapPayment } from "./operations/paymentTransactionPersistence.js";

function createMysqlPaymentRepository(
  db = pool,
  {
    verifyPayoutClearingEvidence,
    payoutPolicy,
    accountVerificationQuoteTtlSeconds,
    accountVerificationExecution,
  } = {},
) {
  const { findPayoutForUser } = createPayoutReceiptRepository(db);
  db = guardDatabaseErrors(db);
  async function transaction(work) {
    const connection = await db.getConnection();
    try {
      await connection.beginTransaction();
      const result = await work(connection);
      await connection.commit();
      return result;
    } catch (error) {
      try {
        await connection.rollback();
      } catch {
        /* Preserve the original failure. */
      }
      throw error;
    } finally {
      connection.release();
    }
  }

  return Object.freeze({
    ...createDmtCustomerRepository({ transaction }),
    ...createAccountVerification({
      db,
      transaction,
      quoteTtlSeconds: accountVerificationQuoteTtlSeconds,
      execution: accountVerificationExecution,
    }),
    ...createLegacyPaymentSchemeRepository({ db, transaction }),
    ...createSchemeManagedAddMoneyRepository({ db, transaction }),
    ...createPaymentOperationsRepository({ db, transaction }),
    ...createPayoutFundingRepository({ db, transaction, payoutPolicy, verifyPayoutClearingEvidence }),
    ...createPayoutDispatchRepository({ db, transaction }),
    findPayoutForUser,
    ...createBillPaymentRepository({ db, transaction }),
  });
}

function guardDatabaseErrors(raw) {
  const guarded = {
    execute: (...args) => guardedCall(() => raw.execute(...args)),
    getConnection: async () => {
      const connection = await guardedCall(() => raw.getConnection());
      return new Proxy(connection, {
        get(target, property) {
          const value = Reflect.get(target, property);
          if (
            property === "execute" ||
            property === "query" ||
            property === "beginTransaction" ||
            property === "commit" ||
            property === "rollback"
          ) {
            return (...args) => guardedCall(() => value.apply(target, args));
          }
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
    },
  };
  return guarded;
}

export { createMysqlPaymentRepository, mapPayment, mapEnquiry };
export default createMysqlPaymentRepository;
