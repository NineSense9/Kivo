export interface UpdateState {
  phase: "idle"|"checking"|"offer"|"downloading"|"waiting"|"countdown"|"installing"|"failed";
  message:string;
  version?:string;
  total?:number;
  bytes?:number;
  speed?:number;
  seconds?:number;
  cached?:boolean;
  canBypassOffline?:boolean;
  offerId?:string;
  notes?:string;
  canDownload?:boolean;
}
export interface DesktopPrefsState {
  autoStart: boolean;
  closeToTray: boolean;
  quickHotkey?: string;
  quickHotkeyRegistered?: boolean;
  quickHotkeyConflict?: boolean;
  onBattery?: boolean;
}
export interface KivoDesktopBridge {
  isDesktop: true;
  services?(action:"status"|"start"|"stop"|"restart"|"keep",value?:boolean):Promise<ServiceStatus>;
  history?<T>(
    action: "info" | "scan" | "status" | "cancel" | "search" | "pin" | "read" | "handoff" | "clear",
    args?: Record<string, unknown>,
  ): Promise<T>;
  updates?(action?: boolean | "check"|"release"|"cancel"|"dismiss"|"install-offline" | {offerId:string;decision:"update"|"later"|"skip"}): Promise<{ enabled: boolean; last?: number; message: string; state?:UpdateState }>;
  onUpdate?(cb:(state:UpdateState)=>void):()=>void;
  platform: string;
  petClick(): void;
  petDrag(dx: number, dy: number): void;
  petMenu(): void;
  setClickThrough(through: boolean): void;
  getFilePath?(file: File): string;
  statLocalFile?(filePath: string): Promise<{ exists: boolean; isFile: boolean; bytes: number; name: string } | null>;
  onCuaHotkey?(cb:(id:string)=>void):()=>void;
  localStopReceipt?(id:string):Promise<{stopped?:number} | null>;
  reportCuaStop?(message:string):void;
  cuaShortcut?():Promise<boolean>;
  confirmCuaPaint?(id: string): Promise<boolean>;
  setCuaOverlayVisible?(visible:boolean,target?:{x:number;y:number;width:number;height:number}): Promise<boolean>;
  openConsole(route?: string): void;
  openCall(): void;
  openQuickDispatch?(): void;
  hidePopover(): void;
  notify?(payload: { title: string; body?: string; route?: string }): void;
  pickDirectory?(defaultPath?: string): Promise<string | null>;
  consumedKey?(key:string):Promise<boolean>;
  roots?(action:"list"|"add"|"remove"|"copy",id?:string):Promise<Array<{rootId:string;dir:string}>>;
  skills?(action:"scan"|"poll"|"cancel"|"drives"|"catalog"|"targets"|"last-receipt"|"adopt"|"remove-managed"|"plan"|"sync"|"rollback"|"diff-skill"|"export-bundle"|"import-bundle"|"mcp-scan"|"mcp-preview"|"mcp-apply"|"mcp-rollback"|"mcp-kivo-status"|"mcp-kivo-configure",payload?:unknown):Promise<any>;
  memory?(action:"get"|"save"|"sync"|"global-rules-status"|"global-rules-preview"|"global-rules-apply"|"global-rules-remove"|"global-rules-rollback",payload?:unknown):Promise<any>;
  savedFile?(action:"open"|"read",entry:{taskId:string;name:string;bytes:number;sha256:string}):Promise<boolean|Uint8Array>;
  openSavedFolder?(taskId:string):Promise<boolean>;
  openPath?(targetPath: string): Promise<boolean>;
  getDesktopPrefs?(): Promise<DesktopPrefsState>;
  setDesktopPrefs?(patch: Partial<DesktopPrefsState>): Promise<DesktopPrefsState>;
  windowControl(action: "minimize" | "maximize" | "close"): void;
  onCursor(cb: (v: { x: number; y: number }) => void): () => void;
  onNavigate(cb: (route: string) => void): () => void;
  onStartCall(cb: () => void): () => void;
  onQuickDispatch?(cb: () => void): () => void;
  onPowerState?(cb: (s: { onBattery: boolean; event: string; at: number }) => void): () => void;
  onConfirmRequest?(
    cb: (req: {
      id: string;
      title: string;
      message: string;
      detail?: string;
      confirmLabel?: string;
      cancelLabel?: string;
      tone?: "info" | "warn" | "danger";
      alertOnly?: boolean;
    }) => void,
  ): () => void;
  replyConfirm?(id: string, confirmed: boolean): Promise<boolean>;
}

export const desktop: KivoDesktopBridge | undefined = (
  window as unknown as { kivoDesktop?: KivoDesktopBridge }
).kivoDesktop;

export type WorkerStatus = {
  state: "running"|"unhealthy"|"blocked"|"failed"|"conflict"|"external"|"starting"|"retrying"|"stopped";
  pid?:number; port?:number; restarts?:number; connected?:boolean; localOnly?:boolean;
};
export type ServiceStatus = {
  supported:boolean; active:boolean; keep:boolean; versionMismatch?:boolean;
  started?:number; cloud:WorkerStatus; node:WorkerStatus;
};
