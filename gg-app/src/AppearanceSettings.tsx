import { useId, useSyncExternalStore } from "react";
import { appearance, type Appearance } from "./appearance";
import { MotionRegulator } from "./MotionRegulator";
import { Choice, Pill, SetActions, SetRow, SetSection, Switch } from "./settings-ui";

type Field = keyof Appearance;

const controls: {
  field: Field;
  label: string;
  description: string;
  options: readonly (readonly [string, string])[];
  /** Dark theme: an on/off setting shows as a switch, "on" being the second option. */
  toggle?: boolean;
}[] = [
  {
    field: "theme",
    label: "Theme",
    description: "Dark is the default. Light keeps the same workspace and controls.",
    options: [
      ["dark", "Dark"],
      ["light", "Light"],
    ],
  },
  {
    field: "size",
    label: "Prose size",
    description: "Message text only. Code and compact controls keep their size.",
    options: [
      ["15", "15 px"],
      ["16", "16 px"],
    ],
  },
  {
    field: "tracking",
    label: "Letter spacing",
    description: "How close the letters sit in messages.",
    options: [
      ["current", "Snug"],
      ["normal", "Normal"],
    ],
  },
  {
    field: "paragraphs",
    label: "Paragraph spacing",
    description: "Space between paragraphs in replies.",
    options: [
      ["current", "Compact"],
      ["roomy", "Roomy"],
    ],
  },
  {
    field: "cap",
    label: "Wide-pane reading width",
    description: "Limit prose width only in panes at least 900 px wide.",
    options: [
      ["off", "Full width"],
      ["on", "Limited"],
    ],
    toggle: true,
  },
  {
    field: "markers",
    label: "Identity markers",
    description: "Small shapes distinguish you, the assistant and Ken.",
    options: [
      ["off", "Hidden"],
      ["on", "Shown"],
    ],
    toggle: true,
  },
  {
    field: "streaming",
    label: "Streamed words",
    description: "New words wipe in as they arrive, or appear at once.",
    options: [
      ["current", "Wipe in"],
      ["crisp", "Instant"],
    ],
  },
];

const HEADING = "Appearance and reading";
const LEDE = "Changes apply right away in both themes.";

export function AppearanceSettings(): React.ReactElement {
  const id = useId();
  const { preferences, persistenceWarning } = useSyncExternalStore(
    appearance.subscribe,
    appearance.getSnapshot,
  );
  const warning = persistenceWarning && (
    <p className="appearance-warning" role="status">
      {persistenceWarning}
    </p>
  );
  // Dark: the workshop manual's group of switches and two-stop selectors.
  if (preferences.theme === "dark") {
    return (
      <SetSection title={HEADING} lede={LEDE}>
        {controls.map(({ field, label, description, options, toggle }) => (
          <SetRow key={field} name={label} desc={description}>
            {toggle ? (
              <Switch
                label={label}
                checked={preferences[field] === options[1]?.[0]}
                onChange={(on) => appearance.update({ [field]: options[on ? 1 : 0]?.[0] })}
              />
            ) : (
              <Choice
                label={label}
                value={preferences[field]}
                options={options}
                onChange={(next) => appearance.update({ [field]: next })}
              />
            )}
          </SetRow>
        ))}
        <MotionRegulator motion={preferences.motion} speed={preferences.speed} />
        {warning}
        <SetActions>
          <Pill onClick={appearance.reset}>Reset appearance defaults</Pill>
        </SetActions>
      </SetSection>
    );
  }
  return (
    <section className="appearance-settings" aria-labelledby={`${id}-heading`}>
      <h3 id={`${id}-heading`} className="modal-label">
        {HEADING}
      </h3>
      <p className="modal-hint">{LEDE}</p>
      <div className="appearance-controls">
        {controls.map(({ field, label, description, options }) => (
          <div className="appearance-control" key={field}>
            <div>
              <label htmlFor={`${id}-${field}`}>{label}</label>
              <p id={`${id}-${field}-hint`} className="modal-hint">
                {description}
              </p>
            </div>
            <select
              id={`${id}-${field}`}
              value={preferences[field]}
              aria-describedby={`${id}-${field}-hint`}
              onChange={(event) => appearance.update({ [field]: event.target.value })}
            >
              {options.map(([value, text]) => (
                <option key={value} value={value}>
                  {field === "size" && value === "15" ? `${text} (default)` : text}
                </option>
              ))}
            </select>
          </div>
        ))}
      </div>
      {warning}
      <button type="button" className="modal-btn" onClick={appearance.reset}>
        Reset appearance defaults
      </button>
    </section>
  );
}
