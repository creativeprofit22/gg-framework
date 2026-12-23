import { useTodayFocus, type TodayFocusSource } from "./useTodayFocus";

/** The workbench's clock: the pack's baked parts, held at ten past ten, over today's focus. */
export function HomeClock({ notes }: { readonly notes: TodayFocusSource }): React.ReactElement {
  const focus = useTodayFocus(notes);
  return (
    <div className="hero hero-clock">
      <div className="hero-text">
        <h1 className="sr-only">Workbench</h1>
        <div className="clock clk-clock-face">
          <span className="clk-clock-hand-hour" aria-hidden="true" />
          <span className="clk-clock-hand-minute" aria-hidden="true" />
          <span className="clk-clock-hub" aria-hidden="true" />
          <p className="focus clk-focus-plate">Today's focus</p>
          <p className="focus-text" title={focus || undefined}>
            {focus}
          </p>
        </div>
      </div>
    </div>
  );
}
