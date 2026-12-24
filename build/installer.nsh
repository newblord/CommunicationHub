; Closes Communication Hub before its files are replaced or removed. Used by the installer and the uninstaller.
; electron-builder's own check asks first, and only finds the app in the folder being installed to.

; 0 in _RETURN if the app is running for the person at the screen, wherever it's installed.
!macro hubFind _RETURN
  nsExec::Exec `"$SYSDIR\cmd.exe" /C tasklist /FI "SESSION eq $R8" /FI "IMAGENAME eq ${APP_EXECUTABLE_FILENAME}" /FO CSV /NH | "$SYSDIR\findstr.exe" /I /C:"${APP_EXECUTABLE_FILENAME}"`
  Pop ${_RETURN}
!macroend

!macro hubClose
  Push $R6
  Push $R7
  Push $R8
  Push $R9
  System::Call 'kernel32::GetCurrentProcessId() i .R7'
  System::Call 'kernel32::ProcessIdToSessionId(i R7, *i .R8)'
  !insertmacro hubFind $R9
  ${If} $R9 == 0
    DetailPrint "$(appClosing)"

    ; Ask it to quit, so it can finish saving. Only from 1.1 on: 1.0 doesn't know --quit and would open its window.
    ReadRegStr $R6 HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation
    ${IfNot} ${FileExists} "$R6\${APP_EXECUTABLE_FILENAME}"
      StrCpy $R6 "$INSTDIR"
    ${EndIf}
    ClearErrors
    GetDLLVersion "$R6\${APP_EXECUTABLE_FILENAME}" $R7 $R9 ; $R7 is major * 65536 + minor
    ${If} ${Errors}
      StrCpy $R7 0
    ${EndIf}
    StrCpy $R9 0 ; still running
    ${If} $R7 >= 65537
      Exec '"$R6\${APP_EXECUTABLE_FILENAME}" --quit'
      ${For} $R7 1 10
        Sleep 500
        !insertmacro hubFind $R9
        ${If} $R9 != 0
          ${Break}
        ${EndIf}
      ${Next}
    ${EndIf}

    ; Still open: end it. Not with /T, which would also end a browser the app started for a meeting.
    StrCpy $R7 0
    ${While} $R9 == 0
      IntOp $R7 $R7 + 1
      nsExec::Exec `"$SYSDIR\taskkill.exe" /F /FI "SESSION eq $R8" /IM "${APP_EXECUTABLE_FILENAME}"`
      Pop $R9
      Sleep 700
      !insertmacro hubFind $R9
      ${If} $R9 == 0
      ${AndIf} $R7 >= 4
        ${If} ${Cmd} `MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "$(appCannotBeClosed)" /SD IDCANCEL IDCANCEL`
          SetErrorLevel 1
          Quit
        ${EndIf}
        StrCpy $R7 0
      ${EndIf}
    ${EndWhile}
    Sleep 300 ; Windows lets go of the files a moment after the app ends
  ${EndIf}
  Pop $R9
  Pop $R8
  Pop $R7
  Pop $R6
!macroend

!macro customCheckAppRunning
  !insertmacro hubClose
!macroend

; "Install for all users" restarts the installer as administrator, and that copy skips the check above.
!macro customInit
  ${If} ${UAC_IsInnerInstance}
    !insertmacro hubClose
  ${EndIf}
!macroend
