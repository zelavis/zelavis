// Derived from Convex Auth (https://github.com/convex/convex-auth), packages/core/src/methods/discord/server.ts
// at 3b580cb6ab3483950df042974e4345a19d0bdc2e. Copyright 2026 Convex, Inc.
// Licensed under the Apache License, Version 2.0; see packages/zelavis/LICENSE-APACHE.
// Modified for Zelavis: the profile validator is an Effect Schema (T5); a missing userinfo entry is a thrown Error that becomes a defect (T8). The setup lives in methods/oauth.ts, which binds every provider; only the profile mapping is here.
/**
 * The `discord` sign-in method's profile.
 *
 * @module
 */
import * as Schema from "effect/Schema";
import type { DiscordUserInfo } from "../discord/constants.js";

export type { DiscordUserInfo };

/** The name of this sign-in method. The runtime's user callbacks get it as `method.name`. */
export const METHOD_NAME = "discord";

const CDN_URL = "https://cdn.discordapp.com";

/**
 * The account profile that the `discord` method produces. Discord is plain
 * OAuth (no id_token), so identity comes from its userinfo endpoint. This is
 * the exact shape the mapping emits, so the app can validate against it
 * precisely.
 */
export const DiscordProfile = Schema.Struct({
  /** Discord's numeric snowflake user id, the stable provider account id. */
  id: Schema.String,
  username: Schema.String,
  name: Schema.String,
  email: Schema.optional(Schema.String),
  /** True only when Discord reported `verified: true` for a non-empty email. */
  emailVerified: Schema.Boolean,
  avatarUrl: Schema.String,
});

export type DiscordProfile = typeof DiscordProfile.Type;

const SNOWFLAKE = /^[0-9]+$/u;

/** Map Discord's userinfo responses to {@link DiscordProfile}. */
export function normalizeDiscordProfile(
  userInfoResponses: DiscordUserInfo | undefined,
): DiscordProfile {
  const user = userInfoResponses?.user;
  if (user === undefined) {
    throw new Error("Discord userinfo response is missing the `user` entry");
  }
  if (typeof user.id !== "string" || !SNOWFLAKE.test(user.id)) {
    throw new Error("Discord userinfo `user` entry is missing a valid id");
  }
  // `||` rather than `??`, so an empty email counts as no email.
  const email = user.email || undefined;
  return {
    id: user.id,
    username: user.username,
    // `||` rather than `??`, so an empty `global_name` falls back too.
    name: user.global_name || user.username,
    email,
    emailVerified: email !== undefined && user.verified === true,
    avatarUrl: avatarUrl(user),
  };
}

/**
 * The URL of the user's avatar. A user with no avatar of their own gets one of
 * Discord's default avatars, picked the way Discord picks it.
 */
function avatarUrl(user: DiscordUserInfo["user"]): string {
  if (typeof user.avatar === "string" && user.avatar !== "") {
    const extension = user.avatar.startsWith("a_") ? "gif" : "png";
    return `${CDN_URL}/avatars/${user.id}/${encodeURIComponent(user.avatar)}.${extension}`;
  }
  const legacyDiscriminator =
    typeof user.discriminator === "string" &&
    SNOWFLAKE.test(user.discriminator) &&
    user.discriminator !== "0"
      ? user.discriminator
      : undefined;
  const index =
    legacyDiscriminator === undefined
      ? Number((BigInt(user.id) >> BigInt(22)) % BigInt(6))
      : Number(legacyDiscriminator) % 5;
  return `${CDN_URL}/embed/avatars/${index}.png`;
}
