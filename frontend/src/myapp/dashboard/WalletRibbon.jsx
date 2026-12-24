import { memo, useEffect, useRef } from "react";

import { mountWalletArtworkMotion } from "../../components/common/walletArtworkMotion.js";
import "../../components/common/walletArtwork.css";

export default memo(function WalletRibbon() {
  const ref = useRef(null);
  useEffect(() => mountWalletArtworkMotion(ref.current), []);
  return (
    <img
      ref={ref}
      className="ptg-wallet-ribbon"
      src="/decorations/customer-wallet-ribbon.webp"
      alt=""
      aria-hidden="true"
      draggable={false}
      decoding="async"
      width={640}
      height={640}
    />
  );
});
