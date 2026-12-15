import type { ApiBindings } from "../env";

export function isAdministrator(
  env: ApiBindings,
  provider: string,
  externalId: string,
) {
  if (provider !== (env.AUTH_PROVIDER ?? "linux_do")) return false;
  const ids = (
    provider === "fishpi" ? env.ADMIN_FISHPI_IDS : env.ADMIN_LINUX_DO_IDS
  )
    ?.split(",")
    .map((id) => id.trim());
  return Boolean(
    (provider === "linux_do" || provider === "fishpi") &&
      ids?.length &&
      ids.every((id) => /^[1-9]\d{0,18}$/.test(id)) &&
      ids.includes(externalId),
  );
}
