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
  const doc = invoiceDocument(data, customer);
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
          <h2>Payment Invoice</h2>
          <p>{doc.date}</p>
        </div>
      </header>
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
        <strong>{doc.amount}</strong>
      </div>
      <div className="pt-receipt-settlement">
        <span>Wallet settlement</span>
        <strong>{doc.settlement}</strong>
      </div>
      {doc.notice && (
        <p className="pt-receipt-notice" role="status">
          {doc.notice}
        </p>
      )}
      <footer>{doc.footer}</footer>
    </article>
  );
}
export async function downloadReceipt(data, customer) {
  const { jsPDF } = await import("jspdf");
  const doc = invoiceDocument(data, customer);
  const pdf = new jsPDF({ unit: "mm", format: "a4" });
  const text = (value) =>
    String(value)
      .replaceAll("₹", "INR ")
      .replaceAll("·", " / ")
      .replace(/[–—]/g, "-");
  const left = 17,
    width = 176;
  let y = 23;
  const ensure = (height) => {
    if (y + height > 280) {
      pdf.addPage();
      y = 20;
    }
  };
  const write = (value, x, at, max = width, style = "normal", size = 10) => {
    pdf.setFont("helvetica", style);
    pdf.setFontSize(size);
    pdf.setTextColor(20, 35, 55);
    const lines = pdf.splitTextToSize(text(value), max);
    pdf.text(lines, x, at);
    return lines.length * size * 0.42;
  };
  const line = () => {
    pdf.setDrawColor(224, 229, 236);
    pdf.line(left, y, left + width, y);
    y += 8;
  };
  pdf.setFillColor(15, 118, 110);
  pdf.roundedRect(left, y - 8, 13, 13, 3, 3, "F");
  pdf.setTextColor(255, 255, 255);
  pdf.setFont("helvetica", "bold");
  pdf.setFontSize(19);
  pdf.text("P.", left + 2, y + 1);
  write("PayTeam", left + 17, y, 65, "bold", 20);
  write("Payments for everyday life", left + 17, y + 6, 72, "normal", 9);
  write("Payment Invoice", 117, y, 76, "bold", 18);
  write(doc.date, 117, y + 6, 76, "normal", 9);
  y += 17;
  line();
  const columns = [
    [left, doc.account, "Customer details"],
    [108, doc.details, "Payment details"],
  ];
  const top = y;
  let end = top;
  for (const [x, rows, title] of columns) {
    let at = top;
    write(title, x, at, 85, "bold", 12);
    at += 8;
    for (const [label, value] of rows) {
      at += write(label + ": " + value, x, at, 84) + 2;
    }
    end = Math.max(end, at);
  }
  y = end + 5;
  const headers = ["Transaction ID", "Amount", "Reference No.", "Status"];
  const values = [doc.gatewayId, doc.amount, doc.reference, doc.status];
  const widths = [57, 32, 64, 23];
  pdf.setFont("helvetica", "normal");
  pdf.setFontSize(9);
  const height =
    Math.max(
      ...values.map(
        (value, index) =>
          pdf.splitTextToSize(text(value), widths[index] - 6).length,
      ),
    ) *
      4 +
    9;
  ensure(height + 13);
  pdf.setFillColor(241, 245, 249);
  pdf.rect(left, y, width, 11, "F");
  let x = left;
  for (let j = 0; j < headers.length; j++) {
    write(headers[j], x + 3, y + 7, widths[j] - 6, "bold", 9);
    x += widths[j];
  }
  y += 11;
  x = left;
  for (let j = 0; j < values.length; j++) {
    write(values[j], x + 3, y + 6, widths[j] - 6, "normal", 9);
    x += widths[j];
  }
  pdf.setDrawColor(224, 229, 236);
  pdf.rect(left, y - 11, width, height + 11);
  y += height + 9;
  for (const [label, value] of doc.charges) {
    ensure(9);
    write(label, left, y, 110);
    write(value, 138, y, 55, "bold");
    y += 7;
  }
  ensure(22);
  pdf.setFillColor(
    ...(doc.status === "SUCCESS" ? [232, 247, 238] : [241, 245, 249]),
  );
  pdf.roundedRect(left, y, width, 14, 2, 2, "F");
  write(doc.totalLabel, left + 4, y + 9, 110, "bold", 12);
  write(doc.amount, 135, y + 9, 54, "bold", 12);
  y += 22;
  ensure(20);
  y += write("Wallet settlement: " + doc.settlement, left, y) + 4;
  if (doc.notice) {
    const lines = pdf.splitTextToSize(text(doc.notice), width);
    ensure(lines.length * 5 + 5);
    y += write(doc.notice, left, y) + 4;
  }
  ensure(13);
  line();
  write(doc.footer, left, y, width, "normal", 10);
  pdf.save(
    "PayTeam-" + data.request_id.replace(/[^A-Za-z0-9_-]/g, "_") + ".pdf",
  );
}
