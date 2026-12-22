import pool from "../../../config/db.js";
import { reportingWindow, isoTime } from "./intelligence/window.js";
import { readActivity } from "./intelligence/overview.js";
import { readPayments } from "./intelligence/payments.js";
import { readCustomers } from "./intelligence/customers.js";
import { readFinancials } from "./intelligence/financials.js";

import { readRewards } from "./intelligence/rewards.js";

const readers = {
  overview: readActivity, payments: readPayments, customers: readCustomers,
  financials: readFinancials, explore: readActivity, rewards: readRewards,
};

// One view per request, one SQL statement, no provider calls or writes. No shared
// cache of financial data across sessions. Legacy endpoints remain compatible.
export async function getAnalyticsIntelligence(query, { db = pool, now = Date.now()/1000 } = {}) {
  const window = reportingWindow(query, now);
  const data = await readers[window.view](db, window);
  return {
    view: window.view,
    window: { startDate: window.startDate, endDate: window.endDate, timezone: window.timezone,
      start: window.start, end: window.cutoff, previousStart: window.previousStart, previousEnd: window.previousCutoff },
    asOf: isoTime(now),
    ...data,
  };
}
