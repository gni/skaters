import { dispatchNativeBack } from './back';

export interface NativeNavigation {
  dismissKeyboard(): boolean | Promise<boolean>;
  canNavigateBack(): boolean;
  navigateBack(): void | Promise<void>;
  currentPath(): string;
  navigateToMap(): void | Promise<void>;
}

export function createNativeBackHandler(navigation: NativeNavigation): () => Promise<void> {
  let pending = false;

  return async () => {
    if (pending) return;
    pending = true;
    try {
      if (await navigation.dismissKeyboard()) return;
      if (dispatchNativeBack()) return;

      const path = navigation.currentPath();
      if (navigation.canNavigateBack()) {
        await navigation.navigateBack();
        return;
      }

      if (path !== '/' && path !== '/login') {
        await navigation.navigateToMap();
      }
      // Remain in the application at its root. Never terminate it here.
    } finally {
      pending = false;
    }
  };
}
