import { useSearchParams } from "react-router-dom";
import AdminKycReview from "../../features/admin/components/AdminKycReview";

export default function AdminKycPage() {
  const [params] = useSearchParams();
  return <AdminKycReview key={JSON.stringify([params.get("from"), params.get("to"), params.get("step"), params.get("userId")])} />;
}
