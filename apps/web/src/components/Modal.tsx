import { useEffect, useId, useRef, type ReactNode } from 'react';

interface ModalProps {
  open: boolean;
  title: string;
  onClose: () => void;
  children: ReactNode;
}

export function Modal({ open, title, onClose, children }: ModalProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;

    if (open && !dialog.open) {
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      onClose={() => {
        if (ref.current) ref.current.returnValue = '';
        onClose();
      }}
    >
      <div className="between" style={{ marginBottom: '1rem' }}>
        <h1 id={titleId} style={{ fontSize: '1.2rem', margin: 0 }}>
          {title}
        </h1>
        <button type="button" className="secondary" onClick={onClose}>
          Cerrar
        </button>
      </div>
      {open ? children : null}
    </dialog>
  );
}
