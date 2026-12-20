import { useCallback, useRef, useState } from 'react';
import { useFocusEffect } from '@react-navigation/native';
import type { ToastMessage, ToastTone } from './components';

export function useReloadOnFocus(load: () => void | Promise<void>): void {
  const ref = useRef(load);
  ref.current = load;
  useFocusEffect(
    useCallback(() => {
      void ref.current();
    }, []),
  );
}

export function useToast() {
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const notify = useCallback((text: string, tone: ToastTone = 'info') => {
    setToast({ id: Date.now() + Math.random(), text, tone });
  }, []);
  const clear = useCallback(() => setToast(null), []);
  return { toast, notify, clear };
}
