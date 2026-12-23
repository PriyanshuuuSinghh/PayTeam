import { withReportingSnapshot } from "../reporting/readSnapshot.js";
import pool from "../../../config/db.js";
import { reportingWindow, isoTime } from "./intelligence/window.js";
import { readActivity } from "./intelligence/overview.js";
import { readPayments } from "./intelligence/payments.js";
import { readCustomerGrowth } from "./intelligence/customerGrowth.js";
import { readCustomers } from "./intelligence/customers.js";
import { readFinancials } from "./intelligence/financials.js";

import { readRewards } from "./intelligence/rewards.js";

async function readTransactions(db, window) {
  return withReportingSnapshot(db, async connection => {
    const activity = await readActivity(connection, window);
    const paymentDetails = await readPayments(connection, window);
    return { ...activity, paymentDetails };
  });
}

const readers = {
  transactions: readTransactions, growth: readCustomerGrowth, settlements: readFinancials,
  overview: readTransactions, payments: readPayments, customers: readCustomers,
  financials: readFinancials, explore: readActivity, rewards: readRewards,
};

// One view per request; Overview and Transactions combine two aggregate reads in one read-only snapshot.
// No provider calls or writes. No shared
// cache of financial data across sessions. Legacy endpoints remain compatible.
export async function getAnalyticsIntelligence(query, { db = pool, now = Date.now()/1000 } = {}) {
  const window = reportingWindow(query, now, { allowGateway: true });
  const data = await readers[window.view](db, window);
  return {
    view: window.view, gateway: window.gateway,
    window: { startDate: window.startDate, endDate: window.endDate, timezone: window.timezone,
      start: window.start, end: window.cutoff, previousStart: window.previousStart, previousEnd: window.previousCutoff },
    asOf: isoTime(now),
    ...data,
  };
}
