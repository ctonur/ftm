/** Identity vocabulary shared by auth and users (kept here so the two modules do not depend on each other for types). */
export const APP_ROLES = ['CITIZEN', 'REVIEWER', 'ADMIN'] as const;
export type AppRole = (typeof APP_ROLES)[number];

export interface VerifiedPrincipal {
  /** Keycloak user id (`sub`) – the only identity the API trusts. */
  subject: string;
  email: string | null;
  emailVerified: boolean;
  name: string | null;
  roles: AppRole[];
  /** Identity provider used for this session (e.g. "google"), if brokered. */
  identityProvider: string | null;
  /** OAuth client that obtained the token (azp). */
  clientId: string | null;
}
