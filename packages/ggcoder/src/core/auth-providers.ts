// Moved to @kenkaiiii/gg-core. This shim re-exports it so existing relative
// imports (`./auth-providers.js`) and the `./core/auth` export keep resolving
// unchanged.
export {
  AUTH_PROVIDERS,
  LOGIN_PROVIDERS,
  MEDIA_AUTH_PROVIDERS,
  KIE_AUTH_KEY,
  getAuthProvider,
  describeAuthMethods,
  authPriorityNote,
} from "@kenkaiiii/gg-core";
export type {
  AuthMethod,
  ApiKeyVariant,
  AuthProviderMeta,
  AuthMethodMeta,
} from "@kenkaiiii/gg-core";
