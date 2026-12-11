import KycVerification from "../../myapp/kyc/KycVerification";
import "../../myapp/kyc/kycGlass.css";

export function UserKyc() {
  return (
    <div className="pk-kyc">
      <KycVerification />
    </div>
  );
}

export default UserKyc;
