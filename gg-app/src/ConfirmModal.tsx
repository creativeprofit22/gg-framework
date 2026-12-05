import type { ReactNode } from "react";
import { Modal } from "./Modal";
import { ModalDismissButton } from "./modal-embed";
import { FormActions, Pill, SetNote } from "./settings-ui";

interface Props {
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  busy?: boolean;
  content?: ReactNode;
  className?: string;
  onConfirm: () => void;
  onClose: () => void;
}

/**
 * Centered yes/no confirmation built on the shared Modal. Presentational — the
 * caller owns what "confirm" does. Used for destructive/irreversible actions
 * like starting a new session (which clears the current transcript).
 */
export function ConfirmModal({
  title,
  message,
  confirmLabel = "Confirm",
  cancelLabel = "Cancel",
  busy = false,
  content,
  className,
  onConfirm,
  onClose,
}: Props): React.ReactElement {
  return (
    <Modal title={title} onClose={onClose} className={className}>
      {/* A plain block in light; the baked drawer page and keys in the dark theme. */}
      <div className="confirm-drawer-page clk-drawer-page">
        <SetNote>{message}</SetNote>
        {content}
        <FormActions>
          <ModalDismissButton className="clk-cancel-key" onClick={onClose}>
            {cancelLabel}
          </ModalDismissButton>
          <Pill className="clk-new-session-plate" primary disabled={busy} onClick={onConfirm}>
            {busy ? "\u2026" : confirmLabel}
          </Pill>
        </FormActions>
      </div>
    </Modal>
  );
}
