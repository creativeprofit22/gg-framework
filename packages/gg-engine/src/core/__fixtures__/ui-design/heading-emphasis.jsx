export function Headings({ on, word }) {
  return (
    <>
      <h1 id="flag-cn">
        Ship <span className={cn("block", on && "font-black")}>{word}</span>
      </h1>
      <h2 id="flag-style">
        Ship <span style={{ fontWeight: 700 }}>faster</span>
      </h2>
      <h2>
        <strong>Ship {word}</strong>{" "}
      </h2>
      <h2>
        Ship <span style={{ color: "inherit" }}>{word}</span>
      </h2>
    </>
  );
}
