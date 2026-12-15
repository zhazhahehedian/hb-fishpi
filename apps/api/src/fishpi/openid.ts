import { normalizeAvatarUrl } from "@hb/contracts";

const ns = "http://specs.openid.net/auth/2.0";
const endpoint = "https://fishpi.cn/openid";
const scope = "profile.read";

function returnTo(origin: string, state: string) {
  return `${origin}/api/auth/callback?state=${state}`;
}

export function fishpiLogin(origin: string, state: string) {
  const url = new URL(`${endpoint}/login`);
  url.search = new URLSearchParams({
    "openid.ns": ns,
    "openid.mode": "checkid_setup",
    "openid.return_to": returnTo(origin, state),
    "openid.realm": origin,
    "openid.identity": `${ns}/identifier_select`,
    "openid.claimed_id": `${ns}/identifier_select`,
    "fishpi.scope": scope,
  }).toString();
  return url.toString();
}

function invalid(): never {
  throw new Error("Invalid FishPi assertion");
}

export function verificationBody(
  params: URLSearchParams,
  origin: string,
  state: string,
) {
  const fields: Record<string, string> = {};
  if (params.getAll("state").length !== 1) invalid();
  for (const [key, value] of params) {
    if (!key.startsWith("openid.")) continue;
    if (Object.hasOwn(fields, key) || !value) invalid();
    fields[key] = value;
  }
  const signed = fields["openid.signed"]?.split(",");
  if (
    fields["openid.ns"] !== ns ||
    fields["openid.mode"] !== "id_res" ||
    fields["openid.op_endpoint"] !== endpoint ||
    fields["openid.return_to"] !== returnTo(origin, state) ||
    !fields["openid.sig"] ||
    ![
      "op_endpoint",
      "claimed_id",
      "identity",
      "return_to",
      "response_nonce",
      "assoc_handle",
    ].every((name) => signed?.includes(name) && fields[`openid.${name}`]) ||
    fields["openid.identity"] !== fields["openid.claimed_id"]
  )
    invalid();
  fields["openid.mode"] = "check_authentication";
  return fields;
}

export function verifiedToken(text: string) {
  const values = new Map<string, string>();
  for (const line of text.trim().split(/\r?\n/)) {
    const i = line.indexOf(":");
    const key = line.slice(0, i);
    if (i < 1 || values.has(key)) invalid();
    values.set(key, line.slice(i + 1));
  }
  const token = values.get("access_token");
  if (
    values.get("ns") !== ns ||
    values.get("is_valid") !== "true" ||
    values.get("token_type")?.toLowerCase() !== "bearer" ||
    !values.get("scope")?.split(/[ ,]+/).includes(scope) ||
    !token ||
    !/^[!-~]{1,8192}$/.test(token)
  )
    invalid();
  return token;
}

export function fishpiProfile(body: unknown, identity: string) {
  const response = body as {
    code?: unknown;
    data?: Record<string, unknown>;
  } | null;
  const data = response?.data;
  if (response?.code !== 0 || !data) invalid();
  const { userId, userName, userNickname, userAvatarURL } = data;
  if (
    typeof userId !== "string" ||
    !/^[1-9]\d{0,18}$/.test(userId) ||
    identity !== `${endpoint}/id/${userId}` ||
    typeof userName !== "string" ||
    !userName ||
    userName.length > 100 ||
    userName.trim() !== userName ||
    /\p{Cc}/u.test(userName)
  )
    invalid();
  return {
    externalId: userId,
    username: userName,
    displayName:
      typeof userNickname === "string" &&
      userNickname.trim() &&
      userNickname.length <= 200 &&
      !/\p{Cc}/u.test(userNickname)
        ? userNickname.trim()
        : userName,
    avatarUrl: normalizeAvatarUrl(userAvatarURL),
    active: true as const,
    email: null,
    trustLevel: null,
    silenced: null,
  };
}

export async function verifyFishpi(
  params: URLSearchParams,
  origin: string,
  state: string,
) {
  const fields = verificationBody(params, origin, state);
  const request = async (path: string, init: RequestInit) => {
    const res = await fetch(endpoint + path, {
      ...init,
      redirect: "manual",
      signal: AbortSignal.timeout(20000),
    });
    if (!res.ok) invalid();
    return res;
  };
  const verified = await request("/verify", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(fields),
  });
  const token = verifiedToken(await verified.text());
  const profile = await request("/user/profile", {
    headers: { Authorization: `Bearer ${token}` },
  });
  return fishpiProfile(await profile.json(), fields["openid.identity"] ?? "");
}
