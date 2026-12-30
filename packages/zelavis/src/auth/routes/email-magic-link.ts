/**
 * The email magic-link routes (Zelavis-own): passwordless unified sign-in /
 * sign-up via one-time browser-bound email link (`setupEmailMagicLink`).
 */
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { ZelavisServerRoute } from "../../core/index.js";
import { completeChallengeUserError, startChallengeUserError } from "../email/validation.js";
import { type EmailMagicLinkMethod } from "../methods/email-magic-link.js";
import { emailUnavailableUserError } from "../methods/email-password.js";
import { callOf } from "./core.js";
import { errorBody, noStore, respond } from "./errors.js";
import { type SessionTransport, signInResponse } from "./session-transport.js";
import { assertUserErrorsCovered, userErrorResponse } from "./user-errors.js";

export interface EmailMagicLinkRoutesOptions {
  readonly method: EmailMagicLinkMethod;
  readonly transport: SessionTransport;
}

const BODY_LIMIT = 4096;

const SendBody = Schema.Struct({ email: Schema.String });
const SignInBody = Schema.Struct({
  emailCode: Schema.String,
  browserSecret: Schema.String,
  displayName: Schema.optional(Schema.String.check(Schema.isMaxLength(200))),
});
const isSend = Schema.is(SendBody);
const isSignIn = Schema.is(SignInBody);

export function defineEmailMagicLinkRoutes(options: EmailMagicLinkRoutesOptions): ReadonlyArray<ZelavisServerRoute> {
  assertUserErrorsCovered(startChallengeUserError, completeChallengeUserError, emailUnavailableUserError);
  const { method, transport } = options;

  return [
    {
      id: "auth.emailMagicLink.send",
      method: "POST",
      path: "/email-magic-link/send",
      maxRequestBodyBytes: BODY_LIMIT,
      invalidJsonBodyCode: "invalid_request",
      spec: {
        operationId: "sendEmailMagicLink",
        summary: "Send a one-time email sign-in link (works for both sign-in and sign-up)",
        tags: ["auth"],
        requestBody: { required: true, schema: Schema.toJsonSchemaDocument(SendBody).schema },
        responses: {
          200: { description: "Link sent; browser keeps the returned browserSecret" },
          400: { description: "Invalid email address" },
          409: { description: "Email delivery is not available" },
          429: { description: "Too many attempts; see retry-after" },
        },
      },
      handler: (context) => respond(Effect.gen(function* () {
        if (!isSend(context.body)) return errorBody(400, "invalid_request", "An email address is required.");
        const result = yield* method.sendEmailMagicLink(callOf(context), context.body);
        return result.success
          ? { status: 200, headers: noStore, body: { browserSecret: result.browserSecret } }
          : userErrorResponse(result.userError);
      })),
    },
    {
      id: "auth.emailMagicLink.signIn",
      method: "POST",
      path: "/email-magic-link/sign-in",
      maxRequestBodyBytes: BODY_LIMIT,
      invalidJsonBodyCode: "invalid_request",
      spec: {
        operationId: "signInWithEmailMagicLink",
        summary: "Complete a magic-link challenge to sign in or create an account",
        tags: ["auth"],
        requestBody: { required: true, schema: Schema.toJsonSchemaDocument(SignInBody).schema },
        responses: {
          200: { description: "Signed in: the token bundle, or cookies in a browser page of this origin" },
          400: { description: "The link is not valid, or the code does not match" },
        },
      },
      handler: (context) => respond(Effect.gen(function* () {
        if (!isSignIn(context.body)) return errorBody(400, "invalid_request", "An emailCode and browserSecret are required.");
        const result = yield* method.signInWithEmailMagicLink(callOf(context), context.body);
        return result.status === "error" ? userErrorResponse(result.userError) : signInResponse(transport, context.request, result);
      })),
    },
  ];
}
