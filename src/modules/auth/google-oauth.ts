import { OAuth2Client } from "google-auth-library";

export const GOOGLE_AUTH_ENDPOINT = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_SCOPE = "openid email profile";

export interface GoogleAuthUrlParams {
  state: string;
  codeChallenge: string;
}

export interface GoogleTokenExchangeParams {
  code: string;
  codeVerifier: string;
}

/** Identity information extracted from a verified Google ID token. */
export interface GoogleProfile {
  googleId: string;
  email: string;
  emailVerified: boolean;
  name: string | null;
  picture: string | null;
}

/**
 * Minimal seam around Google OAuth so tests can inject a fake client. The real
 * implementation uses Authorization Code + PKCE and verifies the ID token
 * signature/audience/expiry through google-auth-library.
 */
export interface GoogleOAuthClient {
  readonly configured: boolean;
  buildAuthUrl(params: GoogleAuthUrlParams): string;
  exchangeCode(params: GoogleTokenExchangeParams): Promise<GoogleProfile>;
}

export interface GoogleOAuthConfig {
  clientId?: string;
  clientSecret?: string;
  callbackUrl: string;
}

export function createGoogleOAuthClient(config: GoogleOAuthConfig): GoogleOAuthClient {
  const { clientId, clientSecret, callbackUrl } = config;
  const configured = Boolean(clientId && clientSecret);
  const oauthClient = configured
    ? new OAuth2Client({ clientId, clientSecret, redirectUri: callbackUrl })
    : null;

  return {
    configured,

    buildAuthUrl({ state, codeChallenge }: GoogleAuthUrlParams): string {
      const url = new URL(GOOGLE_AUTH_ENDPOINT);
      url.searchParams.set("client_id", clientId ?? "");
      url.searchParams.set("redirect_uri", callbackUrl);
      url.searchParams.set("response_type", "code");
      url.searchParams.set("scope", GOOGLE_SCOPE);
      url.searchParams.set("state", state);
      url.searchParams.set("code_challenge", codeChallenge);
      url.searchParams.set("code_challenge_method", "S256");
      url.searchParams.set("prompt", "select_account");
      return url.toString();
    },

    async exchangeCode({ code, codeVerifier }: GoogleTokenExchangeParams): Promise<GoogleProfile> {
      if (!oauthClient) {
        throw new Error("Google OAuth is not configured.");
      }

      const { tokens } = await oauthClient.getToken({
        code,
        codeVerifier,
        redirect_uri: callbackUrl,
      });

      if (!tokens.id_token) {
        throw new Error("Google did not return an ID token.");
      }

      const ticket = await oauthClient.verifyIdToken({
        idToken: tokens.id_token,
        audience: clientId,
      });
      const payload = ticket.getPayload();

      if (!payload?.sub) {
        throw new Error("Google ID token is missing the subject claim.");
      }

      return {
        googleId: payload.sub,
        email: (payload.email ?? "").trim().toLowerCase(),
        emailVerified: payload.email_verified === true,
        name: payload.name ?? null,
        picture: payload.picture ?? null,
      };
    },
  };
}
