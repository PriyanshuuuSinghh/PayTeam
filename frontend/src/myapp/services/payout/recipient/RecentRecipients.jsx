import { ChevronRight, History } from "lucide-react";

function recentRecipientInitials(name) {
  const words = name.trim().split(/\s+/);
  return (
    words[0][0] + (words.length > 1 ? words.at(-1)[0] : "")
  ).toUpperCase();
}

export default function RecentRecipients({ recentRecipients, busy, onSelect }) {
  return (
    <section
      className="pt-pay-payout-recent"
      aria-labelledby="dmt-recent-recipients-heading"
    >
      <h2 id="dmt-recent-recipients-heading">
        <History size={15} aria-hidden="true" />
        Recent recipients
      </h2>
      <ul className="pt-pay-payout-recent-list">
        {recentRecipients.map((recipient) => (
          <li key={recipient.id}>
            <button
              type="button"
              className="pt-pay-payout-recent-row"
              disabled={busy}
              onClick={() => onSelect(recipient.number.slice(3))}
            >
              <span
                className="pt-pay-payout-recent-initials"
                aria-hidden="true"
              >
                {recentRecipientInitials(recipient.name)}
              </span>
              <span className="pt-pay-payout-recent-details">
                <span className="pt-pay-payout-recent-name">
                  {recipient.name}
                </span>
                <span className="pt-pay-payout-recent-number">
                  +91 {recipient.number.slice(3, 5)}XXXXXX
                  {recipient.number.slice(-2)}
                </span>
              </span>
              <ChevronRight size={17} aria-hidden="true" />
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
