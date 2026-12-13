export type ToastKind = 'error' | 'success' | 'info';

export interface StatusToast {
  id: string;
  kind: ToastKind;
  title?: string;
  message: string;
}

type ToastListener = (toast: StatusToast) => void;

const listeners = new Set<ToastListener>();

export function showToast(kind: ToastKind, message: string, title?: string): void {
  const toast: StatusToast = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    kind,
    title,
    message,
  };
  for (const listener of listeners) {
    listener(toast);
  }
}

export function subscribeToasts(listener: ToastListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
