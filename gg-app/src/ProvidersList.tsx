import type { AuthProvider } from "./agent";
import { Pill, SetRow as Row, SetSection, Val } from "./settings-ui";
import { groupProviders, type ProviderGroupId } from "./provider-groups";

interface Props {
  providers: AuthProvider[];
  onOpen: (provider: AuthProvider) => void;
  onOpenLocal: () => void;
  onOpenHfPull: () => void;
  /** Local Fork: image and video providers, in their own group (kie.ai's key). */
  media?: { saved: boolean | null; onOpen: () => void };
}

/** The mockup's order: the US labs, Japan, gateways, China, then anything new. */
const ORDER: readonly ProviderGroupId[] = ["us", "jp", "gw", "cn", "other"];

function howConnected(p: AuthProvider): string {
  const method = p.activeMethod ?? p.connectedMethods?.[0];
  if (!p.connected) return "Not connected";
  return method === "oauth" ? "Connected with your account" : "Connected with an API key";
}

/**
 * The AI Providers page as the Studio lays it out: a section per region, one
 * hairline row per provider saying how it's connected, and its one action.
 * Local models and Hugging Face open their own setup.
 */
export function ProvidersList({
  providers,
  onOpen,
  onOpenLocal,
  onOpenHfPull,
  media,
}: Props): React.ReactElement {
  const groups = groupProviders(providers)
    .map((g) => ({ ...g, list: g.providers.filter((p) => p.value !== "huggingface") }))
    .filter((g) => g.list.length > 0)
    .sort((a, b) => ORDER.indexOf(a.group.id) - ORDER.indexOf(b.group.id));
  const hf = providers.find((p) => p.value === "huggingface");
  return (
    <div className="providers-list">
      {groups.map(({ group, list }) => {
        const on = list.filter((p) => p.connected).length;
        return (
          <SetSection key={group.id} title={group.name} count={`${on} of ${list.length}`}>
            {list.map((p) => (
              <Row key={p.value} name={p.label} desc={howConnected(p)} on={p.connected}>
                {p.connected && (
                  <Val glyph="✓" tone="ok">
                    Connected
                  </Val>
                )}
                <Pill
                  aria-label={`${p.connected ? "Manage" : "Connect"} ${p.label}`}
                  onClick={() => onOpen(p)}
                >
                  {p.connected ? "Manage" : "Connect"}
                </Pill>
              </Row>
            ))}
          </SetSection>
        );
      })}
      <SetSection title="On your machine">
        <Row
          name="Local models"
          desc="Ollama, LM Studio, llama.cpp, vLLM or any OpenAI-compatible endpoint"
        >
          <Pill aria-label="Set up local models" onClick={onOpenLocal}>
            Set up
          </Pill>
        </Row>
        <Row
          name="Hugging Face"
          desc={
            hf?.connected
              ? `${howConnected(hf)}. Download models to Ollama`
              : "Download models to Ollama"
          }
          on={hf?.connected}
        >
          {hf && (
            <Pill
              aria-label={`${hf.connected ? "Manage" : "Connect"} Hugging Face`}
              onClick={() => onOpen(hf)}
            >
              {hf.connected ? "Manage" : "Connect"}
            </Pill>
          )}
          <Pill aria-label="Browse Hugging Face models" onClick={onOpenHfPull}>
            Browse
          </Pill>
        </Row>
      </SetSection>
      {media && (
        <SetSection title="Image and video">
          <Row name="kie.ai" desc="Image and video generation" on={media.saved === true}>
            {media.saved && (
              <Val glyph="✓" tone="ok">
                Key saved
              </Val>
            )}
            <Pill
              aria-label={`kie.ai: image and video generation, ${
                media.saved === null ? "checking" : media.saved ? "key saved" : "no key saved"
              }`}
              onClick={media.onOpen}
            >
              {media.saved ? "Manage" : "Set up"}
            </Pill>
          </Row>
        </SetSection>
      )}
    </div>
  );
}
