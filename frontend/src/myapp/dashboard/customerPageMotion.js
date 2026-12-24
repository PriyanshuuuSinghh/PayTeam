// One small, bounded entrance sequence for customer financial pages.
// Do not animate layout, glass blur, shadows or the surrounding workspace.
const ease = [0.22, 1, 0.36, 1];

export function customerPanelMotion(reduced, order = 0) {
  return {
    initial: reduced ? false : { opacity: 0.72, y: 7 },
    animate: { opacity: 1, y: 0 },
    transition: {
      duration: reduced ? 0 : 0.38,
      delay: reduced ? 0 : Math.min(order, 6) * 0.028,
      ease,
    },
  };
}

// Keep controls visible while the balance is loading. As the first real
// balance begins rolling, settle the existing controls into their final
// position. Eligibility does not participate in the animation.
export function walletActionMotion(reduced, balanceReady, index) {
  return {
    initial: reduced ? false : { opacity: 0.82, y: 6 },
    animate: { opacity: 1, y: reduced || balanceReady ? 0 : 3 },
    transition: {
      duration: reduced ? 0 : 0.4,
      delay: reduced ? 0 : index * 0.035,
      ease,
    },
  };
}
