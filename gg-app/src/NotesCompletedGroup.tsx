import type { ReactNode } from "react";
import { NotesDisclosure, useSessionDisclosure } from "./NotesDisclosure";

export interface NotesCompletedGroupProps {
  /** DOM id of the collapsible region; the toggle points at it. */
  id: string;
  count: number;
  storageKey: string | null;
  forceOpen?: boolean;
  // "book-back" marks the Roadmap's Completed group as the logbook's back pages (dark only).
  variant?: "book-back";
  children: ReactNode;
}

/** Collapsed "Completed (n)" disclosure. Renders nothing when there is nothing completed. */
export function NotesCompletedGroup({
  id,
  count,
  storageKey,
  forceOpen = false,
  variant,
  children,
}: NotesCompletedGroupProps) {
  const [expanded, toggle] = useSessionDisclosure(storageKey, forceOpen);
  if (count === 0) return null;
  return (
    <NotesDisclosure
      id={id}
      className={`notes-completed-group${variant === "book-back" ? " notes-book-back" : ""}`}
      label={`Completed (${count})`}
      expanded={expanded}
      onToggle={toggle}
    >
      {children}
    </NotesDisclosure>
  );
}
