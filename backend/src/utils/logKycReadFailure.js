// Never log SQL, error messages, parameters, tokens or identity data.
export default function logKycReadFailure(
  stage,
  error,
  logger = console,
  env = process.env,
) {
  if (env.APP_ENV !== "development") return;
  const details = { stage };
  if (
    typeof error?.code === "string" &&
    /^[A-Z][A-Z0-9_]{0,63}$/.test(error.code)
  )
    details.code = error.code;
  if (Number.isInteger(error?.errno)) details.errno = error.errno;
  if (
    typeof error?.sqlState === "string" &&
    /^[A-Z0-9]{5}$/.test(error.sqlState)
  )
    details.sqlState = error.sqlState;
  if (
    typeof error?.name === "string" &&
    /^[A-Za-z][A-Za-z0-9_]{0,39}$/.test(error.name)
  )
    details.errorName = error.name;
  logger.error("[PayTeam KYC status diagnostic]", details);
}
