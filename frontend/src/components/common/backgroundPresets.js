const PALETTES = {
  light: {
    bg: "#d8e6f9",
    colors: ["#a5c7f2", "#a7cbfb", "#6fabef", "#bdd1eb"],
  },
  dark: { bg: "#13233b", colors: ["#25466c", "#304d77", "#1b3555", "#29466a"] },
};
const rgb = (hex) =>
  [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
export function selectWorkspaceBackground(
  path,
  { admin = false, kyc = false } = {},
) {
  if (kyc) return "kyc";
  if (
    /^\/(?:admin\/(?:reports|analytics|wallet|withdrawals|refunds|reconciliation)|user\/(?:payments|wallet|transactions))(?:\/|$)/i.test(
      path,
    )
  )
    return "quiet";
  return admin ? "admin" : "customer";
}
const INTENSITY = Object.freeze({ auth: 0.85, kyc: 0.75, customer: 0.4, admin: 0.3, quiet: 0.23 });
export function backgroundFallback(preset, theme) {
  const config = {
    ...PALETTES[theme === "dark" ? "dark" : "light"],
    intensity: INTENSITY[preset] ?? INTENSITY.customer,
  };
  const base = rgb(config.bg);
  const tint = (hex) =>
    `rgb(${rgb(hex)
      .map((v, i) =>
        Math.round(255 * (base[i] + (v - base[i]) * config.intensity)),
      )
      .join(", ")})`;
  return `radial-gradient(ellipse at 20% 15%, ${tint(config.colors[0])}, transparent 65%), radial-gradient(ellipse at 85% 75%, ${tint(config.colors[1])}, transparent 68%), ${config.bg}`;
}
