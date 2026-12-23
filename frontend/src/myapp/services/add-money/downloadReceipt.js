import { invoiceDocument } from "./payinInvoice.js";

export function downloadReceipt(data, customer) {
  return downloadInvoiceDocument(invoiceDocument(data, customer), data.request_id);
}

export async function downloadInvoiceDocument(doc, reference) {
  const { jsPDF } = await import("jspdf");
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
  write(doc.title ?? "Payment Invoice", 117, y, 76, "bold", 18);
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
  write(doc.totalAmount ?? doc.amount, 135, y + 9, 54, "bold", 12);
  y += 22;
  ensure(20);
  y += write((doc.settlementLabel ?? "Wallet settlement") + ": " + doc.settlement, left, y) + 4;
  if (doc.notice) {
    const lines = pdf.splitTextToSize(text(doc.notice), width);
    ensure(lines.length * 5 + 5);
    y += write(doc.notice, left, y) + 4;
  }
  ensure(13);
  line();
  write(doc.footer, left, y, width, "normal", 10);
  pdf.save(
    "PayTeam-" + String(reference ?? "invoice").replace(/[^A-Za-z0-9_-]/g, "_") + ".pdf",
  );
}
