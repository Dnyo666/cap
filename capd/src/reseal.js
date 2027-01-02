import { db, hgetall } from "#db";
import { ownStore } from "./account/scope.js";
import { MAIL_SCOPE } from "./mail/index.js";
import {
  SIGN_IN_SCOPE,
  saveSignInSettings,
  signInSettings,
} from "./people/sign-in-settings.js";
import {
  ADMIN_KEY_ID,
  TWO_FACTOR_SCOPE,
  twoFactorKey,
} from "./people/two-factor.js";
import { opensWithCurrentKey, resealSecret, sealSecret } from "./secret-box.js";
import { TIANDITU_SECRET_SCOPE } from "./server-settings.js";

const resealItems = async (key, scope) => {
  let items;
  try {
    items = JSON.parse((await db.get(key)) || "[]");
  } catch {
    return 0;
  }
  if (!Array.isArray(items)) return 0;
  let changed = 0;
  const next = items.map((item) => {
    const sealed = resealSecret(scope, item?.sealed);
    if (!sealed) return item;
    changed++;
    return { ...item, sealed };
  });
  if (changed) await db.set(key, JSON.stringify(next));
  return changed;
};

const resealHash = async (key, scope, field) => {
  let changed = 0;
  for (const [id, raw] of Object.entries((await hgetall(key)) ?? {})) {
    let item;
    try {
      item = JSON.parse(raw);
    } catch {
      continue;
    }
    const sealed = resealSecret(scope, item?.[field]);
    if (!sealed) continue;
    await db.send("HSET", [
      key,
      id,
      JSON.stringify({ ...item, [field]: sealed }),
    ]);
    changed++;
  }
  return changed;
};

const resealAgent = async (scope) => {
  const raw = await db.get(`ragent:${scope}`);
  const sealed = raw && resealSecret(scope, JSON.parse(raw).sealed);
  if (!sealed) return 0;
  await db.set(
    `ragent:${scope}`,
    JSON.stringify({ ...JSON.parse(raw), sealed }),
  );
  return 1;
};

export async function endSessionsOnKeyChange() {
  const mark = await db.get("auth:keymark");
  if (opensWithCurrentKey("@keymark", mark)) return;
  const fresh = sealSecret("@keymark", "1");
  if (!fresh) return;
  await db.set("auth:keymark", fresh);
  if (!mark) return;
  const sessions = await db.smembers("sessions");
  for (const hash of sessions) await db.del(`session:${hash}`);
  await db.del("sessions");
  const [apiKeys, grants] = await Promise.all([
    db.smembers("apikeys"),
    db.smembers("oauth:grants"),
  ]);
  console.log(
    `[cap] ADMIN_KEY changed, so Cap signed out ${sessions.length} dashboard ${sessions.length === 1 ? "session" : "sessions"}. ${apiKeys.length} API keys and ${grants.length} connected apps still work, so delete any you don't trust.`,
  );
}

const resealServerSettings = async () => {
  const raw = await db.get("settings:server");
  if (!raw) return 0;
  let saved;
  try {
    saved = JSON.parse(raw);
  } catch {
    return 0;
  }
  if (!saved || typeof saved !== "object") return 0;
  if (
    typeof saved.ipMapTiandituTkSealed === "string" &&
    saved.ipMapTiandituTkSealed
  ) {
    const sealed = resealSecret(
      TIANDITU_SECRET_SCOPE,
      saved.ipMapTiandituTkSealed,
    );
    if (!sealed) return 0;
    const { ipMapTiandituTk: _drop, ...rest } = saved;
    await db.set(
      "settings:server",
      JSON.stringify({ ...rest, ipMapTiandituTkSealed: sealed }),
    );
    return 1;
  }
  if (typeof saved.ipMapTiandituTk === "string" && saved.ipMapTiandituTk) {
    const sealed = sealSecret(TIANDITU_SECRET_SCOPE, saved.ipMapTiandituTk);
    if (!sealed) return 0;
    const { ipMapTiandituTk: _drop, ...rest } = saved;
    await db.set(
      "settings:server",
      JSON.stringify({ ...rest, ipMapTiandituTkSealed: sealed }),
    );
    return 1;
  }
  return 0;
};

export async function resealStored() {
  if (!process.env.ADMIN_KEY_PREVIOUS) return;
  let changed = await resealServerSettings();
  const projects = await db.smembers("projects");
  const scopes = new Set([
    "@instance",
    ...(await db.smembers("keys")),
    ...projects,
    ...projects.map(ownStore),
  ]);
  for (const scope of scopes) {
    const secret = resealSecret(
      scope,
      await db.hget(`key:${scope}`, "secretEnc"),
    );
    if (secret) {
      await db.send("HSET", [`key:${scope}`, "secretEnc", secret]);
      changed++;
    }
    for (const id of await db.smembers(`shares:${scope}`)) {
      const share = `share:${id}`;
      const sealed = resealSecret(share, await db.hget(share, "sealed"));
      if (!sealed) continue;
      await db.send("HSET", [share, "sealed", sealed]);
      changed++;
    }
    changed += await resealAgent(scope);
    changed += await resealItems(`webhooks:${scope}`, scope);
    changed += await resealItems(`feeds:${scope}`, scope);
    changed += await resealHash(`conn:${scope}`, scope, "secret");
    changed += await resealHash(`panels:${scope}`, scope, "sealed");
  }
  for (const id of [ADMIN_KEY_ID, ...(await db.smembers("people"))]) {
    const held = JSON.parse((await db.get(twoFactorKey(id))) || "null");
    const sealed = resealSecret(TWO_FACTOR_SCOPE, held?.sealed);
    if (!sealed) continue;
    await db.set(twoFactorKey(id), JSON.stringify({ ...held, sealed }));
    changed++;
  }
  const signIn = await signInSettings();
  const providers = signIn.providers.map((p) => {
    const sealed = resealSecret(SIGN_IN_SCOPE, p.sealed);
    if (sealed) changed++;
    return sealed ? { ...p, sealed } : p;
  });
  if (providers.some((p, i) => p !== signIn.providers[i]))
    await saveSignInSettings({ providers });
  const mail = JSON.parse((await db.get("settings:email")) || "null");
  const sealedMail = resealSecret(MAIL_SCOPE, mail?.sealed);
  if (sealedMail) {
    await db.set(
      "settings:email",
      JSON.stringify({ ...mail, sealed: sealedMail }),
    );
    changed++;
  }
  console.log(
    changed
      ? `[cap] re-encrypted ${changed} stored ${changed === 1 ? "secret" : "secrets"} with the new ADMIN_KEY. You can remove ADMIN_KEY_PREVIOUS now.`
      : "[cap] every stored secret already uses the current ADMIN_KEY. You can remove ADMIN_KEY_PREVIOUS.",
  );
}
