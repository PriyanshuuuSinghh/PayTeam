import {
  invoiceStatus,
  invoiceSettlement,
  invoiceDocument,
} from "./payinInvoice";

export function Amounts({ data, quote = false }) {
  if (data.methods)
    return (
      <div className="space-y-3">
        <p className="font-medium">
          {quote ? "Payable amount" : "Original quoted amount"}: ₹{data.amount}{" "}
          · {data.settlementType === "INSTANT" ? "Instant" : "T+1"}
        </p>
        <p className="pt-pay-muted">
          {quote
            ? data.uniformPricing
              ? "The same charges and Coins apply to every available checkout method."
              : "Choose your payment method on the secure checkout. Its listed charges apply."
            : "Original pricing estimates; not confirmation of payment or wallet credit."}
        </p>
        {(data.uniformPricing ? data.methods.slice(0, 1) : data.methods).map(
          (method) => (
            <div key={method.operator.id} className="pt-pay-rate">
              <strong>
                {data.uniformPricing
                  ? "All checkout methods"
                  : method.operator.name}
              </strong>
              <div className="flex justify-between gap-3">
                <span>Service charge</span>
                <span>₹{method.serviceCharge}</span>
              </div>
              {data.settlementType === "INSTANT" && (
                <div className="flex justify-between gap-3">
                  <span>Instant charge</span>
                  <span>₹{method.instantCharge}</span>
                </div>
              )}
              {method.totalCharges != null && (
                <div className="flex justify-between gap-3">
                  <span>Total deductions</span>
                  <span>₹{method.totalCharges}</span>
                </div>
              )}
              <div className="pt-pay-credit">
                <span>
                  {quote ? "Expected wallet credit" : "Quoted wallet credit"}
                </span>
                <strong>₹{method.walletCredit}</strong>
              </div>
              <div className="flex justify-between gap-3">
                <span>{quote ? "Expected Coins" : "Quoted Coins"}</span>
                <span>{method.coinsEarned}</span>
              </div>
            </div>
          ),
        )}
      </div>
    );
  return (
    <dl className="space-y-2 text-sm">
      <div className="flex justify-between gap-4">
        <dt>
          {!quote && invoiceStatus(data) === "SUCCESS"
            ? "Amount paid"
            : "Requested amount"}
        </dt>
        <dd>₹{data.amount}</dd>
      </div>
      {data.paymentMethod && (
        <div className="flex justify-between gap-4">
          <dt>Payment method</dt>
          <dd>{data.paymentMethod}</dd>
        </div>
      )}
      {data.settlementType && (
        <div className="flex justify-between gap-4">
          <dt>Wallet loading</dt>
          <dd>{data.settlementType === "INSTANT" ? "Instant" : "T+1"}</dd>
        </div>
      )}
      {data.serviceCharge != null && (
        <div className="flex justify-between gap-4">
          <dt>Service charge</dt>
          <dd>₹{data.serviceCharge}</dd>
        </div>
      )}
      {data.settlementType === "INSTANT" && data.instantCharge != null && (
        <div className="flex justify-between gap-4">
          <dt>Instant charge</dt>
          <dd>₹{data.instantCharge}</dd>
        </div>
      )}
      {data.totalDeductions != null && (
        <div className="flex justify-between gap-4">
          <dt>Total deductions</dt>
          <dd>₹{data.totalDeductions}</dd>
        </div>
      )}
      <div className="flex justify-between gap-4">
        <dt>
          {quote || invoiceSettlement(data) !== "Wallet credited"
            ? "Expected wallet credit"
            : "Wallet credit"}
        </dt>
        <dd className="font-semibold">
          {data.walletCredit == null
            ? "Not confirmed"
            : "₹" + data.walletCredit}
        </dd>
      </div>
      <div className="flex justify-between gap-4">
        <dt>
          {quote || invoiceSettlement(data) !== "Wallet credited"
            ? "Expected coins"
            : "Coins earned"}
        </dt>
        <dd>{data.coinsEarned ?? "Not confirmed"}</dd>
      </div>
      {!quote && data.cashback != null && data.cashback !== "0.00" && (
        <div className="flex justify-between gap-4">
          <dt>Cashback</dt>
          <dd>₹{data.cashback}</dd>
        </div>
      )}
    </dl>
  );
}
// The provider chooses the actual method on its hosted page. Review the
// original server-calculated amounts without creating a second pricing engine.
export function ReviewAmounts({ data }) {
  const methods = Array.isArray(data.methods) ? data.methods : [];
  if (!methods.length) return <Amounts data={data} quote />;
  if (data.uniformPricing) {
    const method = methods[0];
    return (
      <>
        <p className="pt-pay-muted">
          These amounts apply regardless of the payment method selected at
          checkout.
        </p>
        <dl className="pt-pay-card-summary">
          <div>
            <dt>Service charge</dt>
            <dd>₹{method.serviceCharge}</dd>
          </div>
          {data.settlementType === "INSTANT" && (
            <div>
              <dt>Instant charge</dt>
              <dd>₹{method.instantCharge}</dd>
            </div>
          )}
          <div>
            <dt>Wallet credit</dt>
            <dd>₹{method.walletCredit}</dd>
          </div>
          <div>
            <dt>Coins</dt>
            <dd>{method.coinsEarned}</dd>
          </div>
        </dl>
      </>
    );
  }
  const order = ["UPI", "VISA", "RUPAY", "MASTERCARD", "CORPORATE"];
  const sorted = [...methods].sort((a, b) => {
    const rank = (item) => {
      const i = order.indexOf(item.operator.code);
      return i < 0 ? order.length : i;
    };
    return rank(a) - rank(b);
  });
  return (
    <>
      <p className="pt-pay-muted">
        Your payment method determines the exact deductions and wallet credit.
      </p>
      <div className="pt-pay-operator-table pt-pay-review-table">
        <table aria-label="Quoted charges by payment method">
          <thead>
            <tr>
              <th scope="col">Operator</th>
              <th scope="col">Service charge</th>
              {data.settlementType === "INSTANT" && (
                <th scope="col">Instant charge</th>
              )}
              <th scope="col">Wallet credit</th>
              <th scope="col">Coins</th>
            </tr>
          </thead>
          <tbody>
            {sorted.map((method) => (
              <tr key={method.operator.code}>
                <th scope="row">{method.operator.name}</th>
                <td>₹{method.serviceCharge}</td>
                {data.settlementType === "INSTANT" && (
                  <td>₹{method.instantCharge}</td>
                )}
                <td>₹{method.walletCredit}</td>
                <td>{method.coinsEarned}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
function InvoiceDetails({ rows }) {
  return (
    <dl className="pt-receipt-details">
      {rows.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}
export function PaymentInvoice({ data, customer }) {
  return <ReceiptDocument doc={invoiceDocument(data, customer)} />;
}

export function ReceiptDocument({ doc, outcomeBanner }) {
  return (
    <article className="pt-receipt" aria-label="Payment invoice">
      <header className="pt-receipt-heading">
        <div className="pt-receipt-brand">
          <img src="/payteam-mark.svg" alt="" width="44" height="44" />
          <div>
            <strong>PayTeam</strong>
            <small>Payments for everyday life</small>
          </div>
        </div>
        <div className="pt-receipt-title">
          <h2>{doc.title ?? "Payment Invoice"}</h2>
          <p>{doc.date}</p>
        </div>
      </header>
      {outcomeBanner}
      <div className="pt-receipt-columns">
        <section>
          <h3>Customer details</h3>
          <InvoiceDetails rows={doc.account} />
        </section>
        <section>
          <h3>Payment details</h3>
          <InvoiceDetails rows={doc.details} />
        </section>
      </div>
      <div className="pt-receipt-table-wrap">
        <table className="pt-receipt-table">
          <thead>
            <tr>
              <th scope="col">Transaction ID</th>
              <th scope="col">Amount</th>
              <th scope="col">Reference No.</th>
              <th scope="col">Status</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>{doc.gatewayId}</td>
              <td>{doc.amount}</td>
              <td>{doc.reference}</td>
              <td>
                <span className="pt-pay-status" data-status={doc.status}>
                  {doc.status}
                </span>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      {doc.charges.length > 0 && (
        <div className="pt-receipt-charges">
          <InvoiceDetails rows={doc.charges} />
        </div>
      )}
      <div className="pt-receipt-total" data-status={doc.status}>
        <strong>{doc.totalLabel}</strong>
        <strong>{doc.totalAmount ?? doc.amount}</strong>
      </div>
      <div className="pt-receipt-settlement">
        <span>{doc.settlementLabel ?? "Wallet settlement"}</span>
        <strong>{doc.settlement}</strong>
      </div>
      {doc.notice && !outcomeBanner && (
        <p className="pt-receipt-notice" role="status">
          {doc.notice}
        </p>
      )}
      <footer>{doc.footer}</footer>
    </article>
  );
}
