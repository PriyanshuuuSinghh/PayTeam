export default function BankDetails({ bank }) {
  return (
    <div>
      <p className="font-medium">
        {bank.bankName || "Saved bank"} · {bank.maskedAccount}
      </p>
      <p>IFSC {bank.ifsc || "unavailable"}</p>
      {bank.accountHolderName && (
        <p>
          {bank.status === "NOT_VERIFIED" ? "Entered holder" : "Account holder"}{" "}
          {bank.accountHolderName}
        </p>
      )}
    </div>
  );
}
