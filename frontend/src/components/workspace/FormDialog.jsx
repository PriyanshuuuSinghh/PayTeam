import { useEffect, useRef } from "react";

export default function FormDialog({
  title,
  close,
  wide,
  drawer,
  children,
  returnFocusRef,
  initialFocusRef,
}) {
  const ref = useRef(null);
  useEffect(() => {
    const element = ref.current;
    const trigger = returnFocusRef?.current;
    element.showModal();
    initialFocusRef?.current?.focus({ preventScroll: true });
    return () => {
      element.close();
      if (trigger?.isConnected) trigger.focus({ preventScroll: true });
    };
  }, [initialFocusRef, returnFocusRef]);
  return (
    <dialog
      ref={ref}
      aria-label={title}
      className={
        "gw-form-dialog" +
        (wide ? " gw-wide" : "") +
        (drawer ? " gw-side-drawer" : "")
      }
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
      onClick={(event) => {
        if (event.target !== ref.current) return;
        const bounds = ref.current.getBoundingClientRect();
        if (
          event.clientX < bounds.left ||
          event.clientX > bounds.right ||
          event.clientY < bounds.top ||
          event.clientY > bounds.bottom
        )
          close();
      }}
    >
      {children}
    </dialog>
  );
}
