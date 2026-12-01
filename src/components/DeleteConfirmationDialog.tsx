import { Trash2 } from "lucide-react";
import { type ReactNode, useId, useLayoutEffect, useRef } from "react";
import styles from "./delete-confirmation-dialog.module.css";

type DeleteConfirmationDialogProps = {
  title: string;
  description: ReactNode;
  confirmLabel: string;
  error?: string | null;
  onConfirm: () => void;
  onCancel: () => void;
};

export function DeleteConfirmationDialog({
  title,
  description,
  confirmLabel,
  error,
  onConfirm,
  onCancel,
}: DeleteConfirmationDialogProps) {
  const titleId = useId();
  const descriptionId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    dialog.showModal();
    cancelRef.current?.focus({ preventScroll: true });
    return () => dialog.close();
  }, []);

  return (
    <dialog
      className={styles.dialog}
      ref={dialogRef}
      role="alertdialog"
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      onCancel={(event) => {
        event.preventDefault();
        onCancel();
      }}
    >
      <span className={styles.icon} aria-hidden="true"><Trash2 size={21} strokeWidth={1.8} /></span>
      <h2 id={titleId} className={styles.title}>{title}</h2>
      <div id={descriptionId} className={styles.description}>{description}</div>
      {error && <p className={styles.error} role="alert">{error}</p>}
      <div className={styles.actions}>
        <button className={styles.cancel} type="button" ref={cancelRef} onClick={onCancel}>
          Cancel
        </button>
        <button className={styles.confirm} type="button" onClick={onConfirm}>
          {confirmLabel}
        </button>
      </div>
    </dialog>
  );
}
