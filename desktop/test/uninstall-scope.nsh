; Exercise the real scope page and real Back/Next. The interceptor only
; consumes the chosen notification. It never writes the product's mode.
Var originalMode
Var oldChoice
Var requested
Var original
Var suppressed
Var clicked

Function un.observeScope
  Pop $clicked
  FileWriteUTF16LE $report "notify=$clicked,$installMode$\r$\n"
  ${if} $suppressed == 1
    StrCpy $suppressed 0
    FileWriteUTF16LE $report "suppressed=$clicked$\r$\n"
    Return
  ${endif}
  FileWriteUTF16LE $report "callback-enter=$clicked$\r$\n"
  Push $clicked
  Call un.yabScopeChanged
  FileWriteUTF16LE $report "callback-return=$installMode,$yabKeepAppData,$yabScopeRetry$\r$\n"
FunctionEnd

Function un.challengeScope
  StrCpy $requested $MultiUser.InstallModePage.AllUsers
  StrCpy $original $MultiUser.InstallModePage.CurrentUser
  ${if} $originalMode == "all"
    StrCpy $requested $MultiUser.InstallModePage.CurrentUser
    StrCpy $original $MultiUser.InstallModePage.AllUsers
  ${endif}
  ${if} $phase == "back"
    FileWriteUTF16LE $report "reopened=$yabScopeRetry,$yabKeepAppData,$yabDeleteDir$\r$\n"
    ${NSD_OnClick} $requested un.observeScope
    ${NSD_OnClick} $original un.observeScope
    StrCpy $phase "blocked"
    ${NSD_CreateTimer} un.checkRejection 120
    !insertmacro previewNavigate 1
    Return
  ${endif}
  ${if} $phase == ""
  ${andIf} $oldChoice == 1
    StrCpy $phase "bind"
    !insertmacro previewNavigate 1
    Return
  ${endif}
  ${if} $fault == "next"
    StrCpy $admin 0
  ${endif}
  FileWriteUTF16LE $report "start=$installMode,$yabKeepAppData,$yabDeleteDir$\r$\n"
  SendMessage $MultiUser.InstallModePage 0x8544 0 0 $0
  FileWriteUTF16LE $report "observer=$0$\r$\n"
  ${if} $fault == "disabled"
    EnableWindow $requested 0
  ${elseIf} $fault == "ambiguous"
    SendMessage $requested ${BM_SETCHECK} 1 0
  ${elseIf} $fault == "invalid"
    StrCpy $MultiUser.InstallModePage.CurrentUser 0
  ${elseIf} $fault == "directory"
    StrCpy $perMachineInstallationFolder "$EXEDIR\changed"
    StrCpy $perUserInstallationFolder "$EXEDIR\changed"
  ${else}
    ${NSD_OnClick} $requested un.observeScope
    ${NSD_OnClick} $original un.observeScope
    StrCpy $suppressed 1
    ${if} $fault == "cut"
      StrCpy $suppressed 0
    ${endif}
    FileWriteUTF16LE $report "request=$requested$\r$\n"
    SendMessage $requested ${BM_CLICK} 0 0
    SendMessage $MultiUser.InstallModePage 0x8544 0 0 $0
    FileWriteUTF16LE $report "pending=$0,$installMode$\r$\n"
  ${endif}
  System::Call 'user32::IsWindowEnabled(p $requested) i.r0'
  FileWriteUTF16LE $report "enabled-target=$0$\r$\n"
  ${if} $fault == "invalid"
    FileWriteUTF16LE $report "missing-user=$MultiUser.InstallModePage.CurrentUser$\r$\n"
  ${elseIf} $fault == "directory"
    FileWriteUTF16LE $report "directory=$perMachineInstallationFolder,$perUserInstallationFolder$\r$\n"
  ${endif}
  ${NSD_GetState} $requested $0
  ${NSD_GetState} $original $1
  FileWriteUTF16LE $report "radios=$0,$1$\r$\n"
  ${if} $fault == "back"
  ${orIf} $fault == "back-recover"
    StrCpy $phase "back"
    !insertmacro previewNavigate 3
  ${else}
    ${if} $fault == "return"
      FileWriteUTF16LE $report "reselect=$original$\r$\n"
      SendMessage $original ${BM_CLICK} 0 0
      StrCpy $phase "final"
    ${else}
      StrCpy $phase "blocked"
      ${NSD_CreateTimer} un.checkRejection 120
    ${endif}
    !insertmacro previewNavigate 1
  ${endif}
FunctionEnd

Function un.checkRejection
  ${NSD_KillTimer} un.checkRejection
  ${NSD_GetText} $RadioButtonLabel1 $0
  FileWriteUTF16LE $report "blocked=$yabScopeRetry,$yabKeepAppData,$yabDeleteDir,$yabDeleteScope,$yabDeleteConfirmed,$0$\r$\n"
  ${if} $fault == "recover"
  ${orIf} $fault == "back-recover"
    StrCpy $phase "final"
    FileWriteUTF16LE $report "reselect=$requested$\r$\n"
    SendMessage $requested ${BM_CLICK} 0 0
    !insertmacro previewNavigate 1
  ${else}
    StrCpy $phase "stop"
    !insertmacro previewNavigate 3
  ${endif}
FunctionEnd

Function un.challengeData
  FileWriteUTF16LE $report "visit=$phase,$installMode,$INSTDIR,$yabKeepAppData$\r$\n"
  ${if} $phase != "bind"
  ${andIf} $phase != "final"
    SetErrorLevel 19
    Quit
  ${endif}
  ${if} $phase == "bind"
  ${orIf} $fault == "recover"
  ${orIf} $fault == "back-recover"
    SendMessage $yabKeepAppDataCheckbox ${BM_CLICK} 0 0
    FileWriteUTF16LE $report "choice=$yabDeleteScope,$yabDeleteDir,$yabKeepAppData$\r$\n"
  ${endif}
  ${if} $phase == "bind"
    !insertmacro previewNavigate 3
  ${else}
    !insertmacro previewNavigate 1
  ${endif}
FunctionEnd
