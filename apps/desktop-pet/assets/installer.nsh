; Kivo NSIS running-process detector & 1-click graceful shutdown macro.
; Because Kivo supports close-to-tray + detached resident.cjs + CuaBridge.exe, normal WM_CLOSE hides the window
; instead of exiting. This hook detects any running executables under $INSTDIR, offers a single-click confirmation
; to close background Kivo processes automatically, releases file locks, and proceeds directly with the upgrade.

!ifndef KIVO_INSTALLER_NSH_INCLUDED
!define KIVO_INSTALLER_NSH_INCLUDED
!include "getProcessInfo.nsh"
Var /GLOBAL kivoInstallerPid
!endif

!macro customCheckAppRunning
  ${GetProcessInfo} 0 $kivoInstallerPid $1 $2 $3 $4
  ${if} $3 != "${APP_EXECUTABLE_FILENAME}"
    ${if} ${isUpdated}
      Sleep 1200
    ${endIf}

    nsExec::Exec `"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -Command "$$inst = '$INSTDIR'; $$hit = Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object { $$_.ProcessId -ne $kivoInstallerPid -and $$_.Name -notlike 'Uninstall*' -and $$_.ExecutablePath -and $$_.ExecutablePath.StartsWith($$inst, [System.StringComparison]::OrdinalIgnoreCase) }; if ($$hit) { exit 0 } else { exit 1 }"`
    Pop $R0

    ${if} $R0 == 0
      ${ifNot} ${isUpdated}
      ${andIfNot} ${Silent}
        MessageBox MB_OKCANCEL|MB_ICONINFORMATION "检测到 Kivo 正在后台运行。$\r$\n$\r$\n点击「确定」自动退出后台 Kivo 并继续覆盖安装（您的设备配对、提示词库、备忘录与测智记录均完整保留）；点击「取消」中止安装。" /SD IDOK IDOK +2
        Quit
      ${endIf}

      DetailPrint "正在安全退出后台 Kivo 进程..."
      nsExec::Exec `"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -Command "$$inst = '$INSTDIR'; Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object { $$_.ProcessId -ne $kivoInstallerPid -and $$_.Name -notlike 'Uninstall*' -and $$_.ExecutablePath -and $$_.ExecutablePath.StartsWith($$inst, [System.StringComparison]::OrdinalIgnoreCase) } | ForEach-Object { Stop-Process -Id $$_.ProcessId -Force -ErrorAction SilentlyContinue }"`
      Pop $R1
      nsExec::Exec `"$SYSDIR\cmd.exe" /C taskkill /F /IM "CuaBridge.exe" /FI "USERNAME eq %USERNAME%" >nul 2>&1 & taskkill /F /IM "ReadGuard.exe" /FI "USERNAME eq %USERNAME%" >nul 2>&1`
      Pop $R1
      Sleep 800
    ${endIf}
  ${endIf}
!macroend
