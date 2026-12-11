import { BadgeCheck, ClipboardCheck, Clock3, FileText } from "lucide-react";

export const kycReviewCards = [
  {
    view: "awaiting-review",
    key: "awaitingReview",
    title: "Awaiting review",
    Icon: ClipboardCheck,
    color: "bg-blue-100 text-blue-800",
  },
  {
    view: "new-submissions",
    key: "newSubmissions",
    title: "New submissions",
    Icon: FileText,
    color: "bg-blue-100 text-blue-800",
  },
  {
    view: "in-review",
    key: "inReview",
    title: "In review",
    Icon: Clock3,
    color: "bg-amber-50 text-amber-700",
  },
  {
    view: "reviewed-today",
    key: "reviewedToday",
    title: "Reviewed today",
    Icon: BadgeCheck,
    color: "bg-emerald-50 text-emerald-700",
  },
];
