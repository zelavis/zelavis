// Derived from Convex Auth (https://github.com/convex/convex-auth), packages/core/src/methods/email-magic-link/server.ts
// at 3b580cb6ab3483950df042974e4345a19d0bdc2e. Copyright 2026 Convex, Inc.
// Licensed under the Apache License, Version 2.0; see packages/zelavis/LICENSE-APACHE.
// Modified for Zelavis: handlers are Effects over transactions (T1-T4); result validators are Effect Schemas (T5); email delivery goes through the runtime's EmailOutbox link base (`magic-link` page); sign-in may answer an MFA arm (part 10) and respects the runtime's registration policy.
/**
 * The `emailMagicLink` sign-in method: a person signs in or signs up with a
 * one-time link received by email, with no password.
 *
 * @module
 */
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { EmailOutbox } from "../../app/email/contracts.js";
import { accountsModule } from "../accounts/accounts.js";
import type { AuthCall } from "../core/context.js";
import type { AuthCore } from "../core/setup.js";
import { custom } from "../email/challenge/index.js";
import type { ChallengeEmailCopy, ChallengeEmailSender, ChallengePage } from "../email/templates.js";
import { completeChallengeUserError, startChallengeUserError } from "../email/validation.js";
import {
  SignInComplete,
  SignInError,
  SignInPending,
  type CreateUserFn,
  type OnSignInFn,
} from "../lib/types.js";
import { invariant } from "../runtime/index.js";
import { emailUnavailableUserError } from "./email-password.js";

/** The name of this sign-in method. The user callbacks get it as `method.name`. */
export const METHOD_NAME = "emailMagicLink";

const AUTHENTICATED_BY = "email";

/** The purpose of the `custom` challenge that magic-link sign-in starts. */
export const MAGIC_LINK_PURPOSE = "zelavisAuth/emailMagicLink/signIn";

/** OWASP ASVS v5 6.5.5 requires at most 10 minutes for an out-of-band sign-in request. */
const SIGN_IN_TTL_MS = 10 * 60 * 1000;

const MAGIC_LINK_EMAIL: ChallengeEmailCopy = {
  kind: "email-verification",
  page: "magic-link" satisfies ChallengePage,
  subject: "Your sign-in link",
  intro: "Open this link to sign in:",
};

export type EmailMagicLinkOptions = {
  readonly emailOutbox?: Pick<EmailOutbox, "linkBase"> | undefined;
  readonly runtimeName?: string;
  readonly createUser?: CreateUserFn<EmailMagicLinkProfile>;
  readonly onSignIn?: OnSignInFn<EmailMagicLinkProfile>;
};

export type EmailMagicLinkProfile = {
  readonly displayName?: string | undefined;
};

export const sendMagicLinkResult = Schema.Union([
  Schema.Struct({ success: Schema.Literal(true), browserSecret: Schema.String }),
  Schema.Struct({ success: Schema.Literal(false), userError: Schema.Union([startChallengeUserError, emailUnavailableUserError]) }),
]);
export type SendMagicLinkResult = typeof sendMagicLinkResult.Type;

export const signInMagicLinkResult = Schema.Union([
  SignInComplete,
  SignInPending,
  SignInError(completeChallengeUserError),
]);
export type SignInMagicLinkResult = typeof signInMagicLinkResult.Type;

export function setupEmailMagicLink(core: AuthCore, options: EmailMagicLinkOptions = {}) {
  const runtimeName = options.runtimeName ?? "Zelavis";
  const bound = core.bindMethod<EmailMagicLinkProfile>({
    name: METHOD_NAME,
    createUser: options.createUser ?? accountsModule.createUser,
    ...("onSignIn" in options
      ? options.onSignIn === undefined ? {} : { onSignIn: options.onSignIn }
      : { onSignIn: accountsModule.onSignIn }),
  });

  const sender = Effect.fn("auth.methods.emailMagicLink.sender")(function* () {
    if (options.emailOutbox === undefined) return null;
    const linkBase = yield* options.emailOutbox.linkBase().pipe(Effect.catch(() => Effect.succeed(undefined)));
    return linkBase === undefined ? null : ({ linkBase, runtimeName } satisfies ChallengeEmailSender);
  });

  const emailAvailable = (): Effect.Effect<boolean> => Effect.map(sender(), (resolved) => resolved !== null);

  /** Send a one-time sign-in link to `email`. Does not reveal whether an account exists. */
  const sendEmailMagicLink = Effect.fn("auth.methods.emailMagicLink.send")(function* (
    call: AuthCall,
    { email }: { readonly email: string },
  ) {
    const resolved = yield* sender();
    if (resolved === null) {
      return { success: false, userError: { error: "EMAIL_UNAVAILABLE" } } satisfies SendMagicLinkResult;
    }
    return yield* bound.mutation(call, (tx) => Effect.gen(function* () {
      const started = yield* custom.start(tx, {
        email,
        purpose: MAGIC_LINK_PURPOSE,
        expectedUserId: null,
        copy: MAGIC_LINK_EMAIL,
        ttlMs: SIGN_IN_TTL_MS,
        emailSender: resolved,
      });
      if (!started.success) return { success: false, userError: started.userError } satisfies SendMagicLinkResult;
      return { success: true, browserSecret: started.browserSecret } satisfies SendMagicLinkResult;
    }));
  });

  /**
   * Complete a magic-link challenge: sign in the existing owner of the email,
   * or create a new account (admitted by registration policy) and record the
   * address as its primary verified email, all in one transaction.
   */
  const signInWithEmailMagicLink = Effect.fn("auth.methods.emailMagicLink.signIn")(function* (
    call: AuthCall,
    args: { readonly emailCode: string; readonly browserSecret: string; readonly displayName?: string | undefined },
  ) {
    return yield* bound.mutation(call, (tx, helpers) => Effect.gen(function* () {
      const peeked = yield* custom.peek(tx, {
        emailCode: args.emailCode,
        browserSecret: args.browserSecret,
        purpose: MAGIC_LINK_PURPOSE,
        currentUserId: null,
      });
      if (!peeked.success) {
        if (peeked.userError.error === "WRONG_USER") {
          return yield* invariant("Magic-link peek unexpectedly returned WRONG_USER with currentUserId=null.");
        }
        return { status: "error", userError: peeked.userError } satisfies SignInMagicLinkResult;
      }
      if (peeked.emailOwnerId !== null) {
        const completed = yield* custom.complete(tx, {
          emailCode: args.emailCode,
          browserSecret: args.browserSecret,
          purpose: MAGIC_LINK_PURPOSE,
          currentUserId: null,
        });
        if (!completed.success) {
          if (completed.userError.error === "WRONG_USER") {
            return yield* invariant("Magic-link complete unexpectedly returned WRONG_USER with currentUserId=null.");
          }
          return { status: "error", userError: completed.userError } satisfies SignInMagicLinkResult;
        }
        if (completed.emailOwnerId === null) {
          return yield* invariant("Magic-link owner disappeared within the same transaction.");
        }
        return yield* helpers.completeSignIn(tx, {
          userId: completed.emailOwnerId,
          profile: {},
          authenticatedBy: AUTHENTICATED_BY,
        });
      }
      // New user: admit sign-up, create user, claim link + record primary email, then sign in.
      const { userId } = yield* helpers.signUpWithoutSession(tx, { profile: { displayName: args.displayName } });
      const claimed = yield* custom._internal_dangerous_completeForNewUser(tx, {
        emailCode: args.emailCode,
        browserSecret: args.browserSecret,
        purpose: MAGIC_LINK_PURPOSE,
        userId,
      });
      if (!claimed.success) {
        return yield* invariant(`Unexpected error completing magic link for new user: ${claimed.userError.error}`);
      }
      return yield* helpers.completeSignIn(tx, {
        userId,
        profile: { displayName: args.displayName },
        authenticatedBy: AUTHENTICATED_BY,
      });
    }));
  });

  return { emailAvailable, sendEmailMagicLink, signInWithEmailMagicLink };
}

export type EmailMagicLinkMethod = ReturnType<typeof setupEmailMagicLink>;
