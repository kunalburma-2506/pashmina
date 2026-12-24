"use client";
import { useEffect, useRef } from "react";
import Icon from "./Icon";

/** A panel that slides up from the bottom. Esc, the cross and a tap outside close it,
 *  except while it is locked (something is being saved whose answer must be seen). */
export default function Sheet({ open, title, locked = false, onClose, children }: { open: boolean; title: string; locked?: boolean; onClose: () => void; children: React.ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const pressedOutside = useRef(false); // selecting text can start inside and end outside
  useEffect(() => {
    const d = ref.current;
    if (open && !d?.open) d?.showModal();
    if (!open && d?.open) d.close();
  }, [open]);
  return (
    <dialog ref={ref} className="sheet" aria-label={title} onCancel={(e) => locked && e.preventDefault()} onClose={() => (locked ? ref.current?.showModal() : open && onClose())} onPointerDown={(e) => (pressedOutside.current = e.target === ref.current)} onClick={(e) => e.target === ref.current && pressedOutside.current && !locked && onClose()}>
      {open && (
        <div className="sheet-in">
          <div className="sheet-head">
            <h2>{title}</h2>
            <button type="button" className="icon-button" onClick={onClose} disabled={locked} aria-label="Close">
              <Icon name="close" />
            </button>
          </div>
          {children}
        </div>
      )}
    </dialog>
  );
}
