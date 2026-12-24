// The scripted AI connection the native smokes seed: an xAI key whose requests a daemon wrapper
// redirects to a loopback server. Keep in step with gg-engine's dev-app-driver/fake-provider.ts.
export const fixtureBaseUrl = "https://fixture-provider.invalid/v1";
export const fixtureEndpoint = `${fixtureBaseUrl}/responses`;
export const fixtureAuth = {
  xai: {
    accessToken: "fixture-not-a-credential",
    refreshToken: "",
    expiresAt: 4_102_444_800_000,
    baseUrl: fixtureBaseUrl,
  },
};

/** A visible text reply. The Responses reader drops text not tied to a message item. */
export function fixtureTextEvents(text) {
  return [
    { type: "response.output_item.added", item: { type: "message", id: "msg_fixture" } },
    { type: "response.output_text.delta", item_id: "msg_fixture", delta: text },
  ];
}
