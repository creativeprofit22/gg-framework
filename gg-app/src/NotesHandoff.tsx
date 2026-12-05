import { useEffect, useRef } from "react";

interface Props {
  value: string;
  updatedAt: string | null;
  unread: boolean;
  visible: boolean;
  // The visible section heading names the field, so it has exactly one label.
  labelledBy: string;
  onChange(value: string): void;
  onPresented(text: string, updatedAt: string): void;
}

export function NotesHandoff({
  value,
  updatedAt,
  unread,
  visible,
  labelledBy,
  onChange,
  onPresented,
}: Props): React.ReactElement {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const presentedGenerationRef = useRef<{ text: string; updatedAt: string } | null>(null);

  useEffect(() => {
    const alreadyPresented =
      presentedGenerationRef.current?.text === value &&
      presentedGenerationRef.current.updatedAt === updatedAt;
    if (
      visible &&
      unread &&
      updatedAt !== null &&
      value.trim().length > 0 &&
      textareaRef.current?.value === value &&
      !alreadyPresented
    ) {
      onPresented(value, updatedAt);
      presentedGenerationRef.current = { text: value, updatedAt };
    }
  }, [onPresented, unread, updatedAt, value, visible]);

  return (
    <div className="notes-field">
      <textarea
        ref={textareaRef}
        id="notes-handoff"
        aria-labelledby={labelledBy}
        value={value}
        placeholder="Where you stopped and what comes next"
        onChange={(event) => onChange(event.target.value)}
        spellCheck={true}
      />
    </div>
  );
}
