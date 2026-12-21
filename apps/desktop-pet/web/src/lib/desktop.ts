export interface KivoDesktopBridge {
  isDesktop: true;
  history?<T>(
    action: "info" | "scan" | "status" | "cancel" | "search" | "pin" | "read" | "clear",
    args?: Record<string, unknown>,
  ): Promise<T>;
  updates?(action?: boolean | "check"): Promise<{ enabled: boolean; last?: number; message: string }>;
  platform: string;
  petClick(): void;
  petDrag(dx: number, dy: number): void;
  petMenu(): void;
  setClickThrough(through: boolean): void;
  openConsole(route?: string): void;
  openCall(): void;
  hidePopover(): void;
  notify?(payload: { title: string; body?: string; route?: string }): void;
  pickDirectory?(defaultPath?: string): Promise<string | null>;
  openPath?(targetPath: string): Promise<boolean>;
  getDesktopPrefs?(): Promise<{ autoStart: boolean; closeToTray: boolean }>;
  setDesktopPrefs?(
    patch: Partial<{ autoStart: boolean; closeToTray: boolean }>,
  ): Promise<{ autoStart: boolean; closeToTray: boolean }>;
  windowControl(action: "minimize" | "maximize" | "close"): void;
  onCursor(cb: (v: { x: number; y: number }) => void): () => void;
  onNavigate(cb: (route: string) => void): () => void;
  onStartCall(cb: () => void): () => void;
}

export const desktop: KivoDesktopBridge | undefined = (
  window as unknown as { kivoDesktop?: KivoDesktopBridge }
).kivoDesktop;
