import { useParams } from "react-router-dom";
import AdminCustomerProfile from "../../features/admin/components/AdminCustomerProfile";

export default function AdminUserProfile() {
  const { id } = useParams();
  return <AdminCustomerProfile key={id} userId={id} />;
}
