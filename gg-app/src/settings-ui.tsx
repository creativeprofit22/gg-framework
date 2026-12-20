import { createContext, useContext, useRef, useSyncExternalStore } from "react";
import type {
  ButtonHTMLAttributes,
  InputHTMLAttributes,
  ReactNode,
  TextareaHTMLAttributes,
} from "react";
/**
 * Local Fork: loaded on click, so a plain modal (Modal -> modal-embed -> here)
 * doesn't pull in the whole agent bridge, which binds the window on import.
 */
async function openUrl(href: string): Promise<void> {
  await (await import("./agent")).openUrl(href);
}
import { appearance } from "./appearance";
import { Icon } from "./Icon";

/*
 * The parts every Settings page is built from, as in the Studio mockup's
 * settings.js: titled sections of hairline rows, what a row is on the left and
 * its controls on the right, in one column. Pills are the only buttons,
 * fields the only inputs, switches the only on/off.
 */

/**
 * Inside Settings (page and dialog), in the dark theme, switches and choices
 * wear the clockwork pack's baked faces; light and other dialogs keep Studio's look.
 */
const SettingsManual = createContext(false);

export function SettingsManualProvider({
  children,
}: {
  readonly children: ReactNode;
}): React.ReactElement {
  const dark =
    useSyncExternalStore(appearance.subscribe, appearance.getSnapshot).preferences.theme === "dark";
  return <SettingsManual.Provider value={dark}>{children}</SettingsManual.Provider>;
}

export function SetSection({
  title,
  count,
  lede,
  action,
  children,
}: {
  readonly title: string;
  /** Quiet text after the title, e.g. "2 of 3". */
  readonly count?: string;
  /** One plain sentence on what the group is for, under its heading. */
  readonly lede?: string;
  readonly action?: ReactNode;
  readonly children: ReactNode;
}): React.ReactElement {
  const heading = (
    <h3>
      {title}
      {count && <small>{count}</small>}
    </h3>
  );
  return (
    <section className="cs-sec" aria-label={title}>
      {action ? (
        <div className="cs-sec-heading">
          {heading}
          {action}
        </div>
      ) : (
        heading
      )}
      {lede && <p className="cs-lede">{lede}</p>}
      {children}
    </section>
  );
}

export function SetRow({
  name,
  desc,
  on = false,
  stack = false,
  children,
}: {
  readonly name: ReactNode;
  readonly desc?: ReactNode;
  /** Connected or running: the name reads brighter. */
  readonly on?: boolean;
  /** The row's control is wide and goes on the line below (see SetWide). */
  readonly stack?: boolean;
  readonly children?: ReactNode;
}): React.ReactElement {
  return (
    <div className={`cs-row${on ? " on" : ""}${stack ? " stack" : ""}`}>
      <div className="cs-txt">
        <b>{name}</b>
        {desc && <span>{desc}</span>}
      </div>
      {children && <div className="cs-ctl">{children}</div>}
    </div>
  );
}

/** A full-width line under a `stack` row: a long field, a list, a grid. */
export function SetWide({ children }: { readonly children: ReactNode }): React.ReactElement {
  return <div className="cs-row bare">{children}</div>;
}

/** The page's closing buttons, right-aligned under its last row. */
export function SetActions({ children }: { readonly children: ReactNode }): React.ReactElement {
  return <div className="cs-row end">{children}</div>;
}

export function Pill({
  primary = false,
  className,
  type = "button",
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  readonly primary?: boolean;
  readonly ref?: React.Ref<HTMLButtonElement>;
}): React.ReactElement {
  return (
    <button
      type={type}
      className={`cs-pill${className ? ` ${className}` : ""}`}
      data-primary={primary || undefined}
      {...rest}
    />
  );
}

/** A pill that opens a page in the browser, marked ↗. */
export function LinkPill({
  href,
  children,
}: {
  readonly href: string;
  readonly children: ReactNode;
}): React.ReactElement {
  return (
    <Pill onClick={() => void openUrl(href)}>
      {children}
      <span className="out" aria-hidden="true">
        {"↗"}
      </span>
    </Pill>
  );
}

/** An inline link in a row's words that opens in the browser. */
export function SetLink({
  href,
  children,
}: {
  readonly href: string;
  readonly children: ReactNode;
}): React.ReactElement {
  return (
    <a
      className="ilink"
      href={href}
      onClick={(e) => {
        e.preventDefault();
        void openUrl(href);
      }}
    >
      {children}
    </a>
  );
}

export function Field({
  wide = false,
  className,
  ...rest
}: InputHTMLAttributes<HTMLInputElement> & { readonly wide?: boolean }): React.ReactElement {
  return (
    <input
      className={`cs-field${wide ? " wide" : ""}${className ? ` ${className}` : ""}`}
      spellCheck={false}
      autoComplete="off"
      {...rest}
    />
  );
}

/** A state, in the sidebar's marks: a check done ("✓"), ? needs you, × failed; off has no mark. */
export function Val({
  glyph,
  tone,
  children,
}: {
  readonly glyph?: string;
  readonly tone?: "ok" | "ask" | "bad";
  readonly children: ReactNode;
}): React.ReactElement {
  return (
    <span className="cs-val" data-tone={tone}>
      {glyph && (
        <span className="g" aria-hidden="true">
          {glyph === "✓" ? <Icon name="check" /> : glyph}
        </span>
      )}
      {children}
    </span>
  );
}

export function Switch({
  checked,
  label,
  disabled = false,
  onChange,
}: {
  readonly checked: boolean;
  /** Its name for screen readers: the row's name. */
  readonly label: string;
  readonly disabled?: boolean;
  readonly onChange: (next: boolean) => void;
}): React.ReactElement {
  const manual = useContext(SettingsManual);
  return (
    <button
      type="button"
      className={manual ? "toggle clk-switch" : "toggle"}
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
    />
  );
}

/** A choice of two or three, as pills; the chosen one held. */
export function Choice<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  readonly label: string;
  readonly value: T;
  readonly options: readonly (readonly [T, string])[];
  readonly onChange: (next: T) => void;
}): React.ReactElement {
  const manual = useContext(SettingsManual);
  const group = useRef<HTMLDivElement>(null);
  const held = options.some(([id]) => id === value);
  // A radio group is one tab stop; the arrow keys move the choice (WAI-ARIA radio group).
  function step(from: number, by: number): void {
    const next = options[(from + by + options.length) % options.length];
    if (!next) return;
    onChange(next[0]);
    group.current
      ?.querySelectorAll<HTMLButtonElement>('[role="radio"]')
      [options.indexOf(next)]?.focus();
  }
  return (
    <div className="cs-choice" role="radiogroup" aria-label={label} ref={group}>
      {options.map(([id, name], at) => (
        <button
          key={id}
          type="button"
          role="radio"
          className={manual ? "clk-theme-selector-stop" : "cs-pill"}
          // A plain fill says which is chosen; dust on both read as noise.
          data-dust="off"
          aria-checked={id === value}
          tabIndex={id === value || (!held && at === 0) ? 0 : -1}
          onClick={() => onChange(id)}
          onKeyDown={(e) => {
            if (e.key === "ArrowRight" || e.key === "ArrowDown") step(at, 1);
            else if (e.key === "ArrowLeft" || e.key === "ArrowUp") step(at, -1);
            else return;
            e.preventDefault();
          }}
        >
          {name}
        </button>
      ))}
    </div>
  );
}

/** A line under the rows saying something went wrong, or what to do next. */
export function SetNote({
  tone,
  children,
}: {
  readonly tone?: "bad" | "ask";
  readonly children: ReactNode;
}): React.ReactElement {
  return (
    <p className="cs-note" data-tone={tone} role={tone === "bad" ? "alert" : undefined}>
      {children}
    </p>
  );
}

/** A multi-line field, in the fields' ring and fill. */
export function TextArea({
  className,
  ...rest
}: TextareaHTMLAttributes<HTMLTextAreaElement> & {
  readonly ref?: React.Ref<HTMLTextAreaElement>;
}): React.ReactElement {
  return <textarea className={`cs-field area${className ? ` ${className}` : ""}`} {...rest} />;
}

/**
 * A dialog's input, in one column: its name (with a quiet aside on the right,
 * e.g. a count or an Add pill) over the field, then a hint.
 */
export function FormField({
  label,
  optional = false,
  count,
  htmlFor,
  labelId,
  aside,
  hint,
  hintId,
  children,
}: {
  readonly label: string;
  readonly optional?: boolean;
  /** Quiet words after the name in place of "(optional)", e.g. "(3 of 20)". */
  readonly count?: string;
  /** The field the name labels; without one the name is plain text with `labelId`. */
  readonly htmlFor?: string;
  readonly labelId?: string;
  readonly aside?: ReactNode;
  readonly hint?: ReactNode;
  readonly hintId?: string;
  readonly children?: ReactNode;
}): React.ReactElement {
  const quiet = count ?? (optional ? "(optional)" : undefined);
  const name = (
    <>
      {label}
      {quiet && (
        <>
          {" "}
          <small>{quiet}</small>
        </>
      )}
    </>
  );
  return (
    <div className="cs-form-field">
      <div className="cs-form-head">
        {htmlFor ? (
          <label htmlFor={htmlFor} id={labelId}>
            {name}
          </label>
        ) : (
          <span id={labelId}>{name}</span>
        )}
        {aside && <span className="cs-form-aside">{aside}</span>}
      </div>
      {children}
      {hint && (
        <p id={hintId} className="cs-form-hint">
          {hint}
        </p>
      )}
    </div>
  );
}

/** A dialog's closing buttons, right-aligned. */
export function FormActions({ children }: { readonly children: ReactNode }): React.ReactElement {
  return <div className="cs-form-actions">{children}</div>;
}
