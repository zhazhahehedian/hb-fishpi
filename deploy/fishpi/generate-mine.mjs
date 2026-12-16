import { generateKeyPairSync, randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export function generateMineKeys() {
  const key = () =>
    generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey.export({
      format: "jwk",
    });
  return {
    identity: { ...key(), kid: "mine-id-1" },
    claim: key(),
    ticket: randomBytes(32).toString("hex"),
  };
}

if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  writeFileSync(process.argv[2], JSON.stringify(generateMineKeys()), {
    mode: 0o600,
    flag: "wx",
  });
}
