
import assert from "node:assert/strict";
import test from "node:test";
import { QueryObserver } from "@tanstack/react-query";
import {
  createAdminQueryClient as createProductionAdminQueryClient,
  refreshAdminQueries,
} from "./adminQueryClient.js";
import {
  affectsSchemeRead,
  schemeReadKey,
} from "./services/schemeQueryKeys.js";
import {
  isCurrentRequestCredential,
  tokenExpiry,
} from "../../api/sessionState.js";

// Disable automatic garbage-collection timers for test clients only.
// Production cache configuration remains unchanged.
function createAdminQueryClient(options) {
  const client = createProductionAdminQueryClient(options);
  const defaults = client.getDefaultOptions();

  client.setDefaultOptions({
    ...defaults,
    queries: {
      ...defaults.queries,
      gcTime: Infinity,
    },
  });

  return client;
}

test("an admin cache shares in-flight reads, bounds inactive data and isolates another session", async () => {
  const client = createAdminQueryClient({ maxInactive: 2 });
  const other = createAdminQueryClient();

  try {
    let finish;
    let calls = 0;

    const query = {
      queryKey: ["first"],
      queryFn: () => {
        calls++;
        return new Promise(resolve => {
          finish = resolve;
        });
      },
    };

    const first = client.fetchQuery(query);
    const second = client.fetchQuery(query);

    finish({ private: true });

    assert.deepEqual(await Promise.all([first, second]), [
      { private: true },
      { private: true },
    ]);

    assert.equal(calls, 1);
    assert.equal(other.getQueryData(query.queryKey), undefined);

    client.setQueryData(["second"], 2);
    client.setQueryData(["third"], 3);

    assert.equal(client.getQueryCache().getAll().length, 2);
  } finally {
    client.clear();
    other.clear();
  }
});

test("clearing a session aborts its in-flight request and drops late data", async () => {
  const client = createAdminQueryClient();

  try {
    let signal;
    let resolve;

    const pending = client.fetchQuery({
      queryKey: ["private"],
      queryFn: options => {
        signal = options.signal;

        return new Promise(done => {
          resolve = done;
        });
      },
    });

    client.clear();
    resolve("late data");

    await assert.rejects(pending);

    assert.equal(signal.aborted, true);
    assert.equal(client.getQueryData(["private"]), undefined);
  } finally {
    client.clear();
  }
});

test("pricing writes invalidate affected scheme data, and old 401s cannot clear a new login", () => {
  const write = "/1/versions/3/services/uuid/operators/4/pricing";

  assert.equal(
    affectsSchemeRead(write, schemeReadKey("/1/services/uuid?version=3")),
    true
  );

  assert.equal(
    affectsSchemeRead(write, schemeReadKey("/1/customers")),
    false
  );

  assert.equal(
    affectsSchemeRead(write, schemeReadKey("/2/services/uuid")),
    false
  );

  assert.equal(
    affectsSchemeRead(write, schemeReadKey("?limit=10")),
    false
  );

  assert.equal(
    affectsSchemeRead("/1/deactivate", schemeReadKey("?limit=10")),
    true
  );

  assert.equal(
    affectsSchemeRead("/1/default", schemeReadKey("/2/customers?offset=0")),
    true
  );

  assert.equal(
    affectsSchemeRead("/1/deactivate", [
      "scheme-assignment-resolution",
      "9",
    ]),
    true
  );

  assert.equal(
    isCurrentRequestCredential("Bearer old", "new"),
    false
  );

  assert.equal(
    isCurrentRequestCredential("Bearer new", "new"),
    true
  );

  assert.equal(
    tokenExpiry(
      "header." +
        btoa(JSON.stringify({ exp: 1000 })) +
        ".signature"
    ),
    1_000_000
  );
});

test("mutation invalidation replaces a pre-write request without refreshing unrelated queries", async () => {
  const client = createAdminQueryClient();

  const queryKey = schemeReadKey("/1/services?limit=10");
  const unrelated = schemeReadKey("/2/services?limit=10");

  client.setQueryData(unrelated, "unrelated");

  let resolveOld;
  let oldSignal;
  let reads = 0;

  const observer = new QueryObserver(client, {
    queryKey,
    queryFn: ({ signal }) => {
      if (++reads === 2) {
        return "confirmed result";
      }

      oldSignal = signal;

      return new Promise(resolve => {
        resolveOld = resolve;
      });
    },
  });

  const unsubscribe = observer.subscribe(() => {});

  try {
    await refreshAdminQueries(client, {
      predicate: ({ queryKey: key }) =>
        affectsSchemeRead("/1/deactivate", key),
    });

    resolveOld("pre-write snapshot");

    await Promise.resolve();

    assert.equal(oldSignal.aborted, true);
    assert.equal(reads, 2);
    assert.equal(client.getQueryData(queryKey), "confirmed result");
    assert.equal(client.getQueryState(unrelated).isInvalidated, false);
  } finally {
    unsubscribe();
    client.clear();
  }
});

test("post-decision refresh reports failed reads and invalidates inactive KYC views for later", async () => {
  const client = createAdminQueryClient();

  const activeKey = ["admin-kyc", "list", "pending", 2];
  const inactiveKey = ["admin-kyc", "list", "reviewed-today", 1];

  const failure = new Error("Refresh failed");

  client.setQueryData(activeKey, { total: 11 });
  client.setQueryData(inactiveKey, { total: 0 });

  let fail = true;

  const observer = new QueryObserver(client, {
    queryKey: activeKey,
    queryFn: async () => {
      if (fail) {
        throw failure;
      }

      return { total: 10 };
    },
  });

  const unsubscribe = observer.subscribe(() => {});

  const filters = {
    queryKey: ["admin-kyc", "list"],
  };

  try {
    await assert.rejects(
      refreshAdminQueries(client, filters, {
        throwOnError: true,
      }),
      failure
    );

    assert.equal(client.getQueryData(activeKey).total, 11);
    assert.equal(
      client.getQueryState(inactiveKey).isInvalidated,
      true
    );

    fail = false;

    await refreshAdminQueries(client, filters, {
      throwOnError: true,
    });

    assert.equal(client.getQueryData(activeKey).total, 10);
    assert.equal(
      client.getQueryState(inactiveKey).isInvalidated,
      true
    );
  } finally {
    unsubscribe();
    client.clear();
  }
});
