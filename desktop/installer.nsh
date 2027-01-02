!include "${__FILEDIR__}\installer-ui.nsh"
!include "${__FILEDIR__}\installer-data.nsh"
!ifndef BUILD_UNINSTALLER
  !ifdef YAB_INSTALL_COPY_DEBUG
    !include "${__FILEDIR__}\installer-copy-debug.nsh"
  !endif
!endif

!macro yabReadRadio CONTROL ENABLED OUTPUT
  System::Call 'user32::GetParent(p ${CONTROL}) p.r0'
  ${if} $0 P<> $MultiUser.InstallModePage
    Return
  ${endif}
  System::Call 'user32::IsWindowEnabled(p ${CONTROL}) i.r0'
  ${if} $0 != ${ENABLED}
    Return
  ${endif}
  System::Call 'user32::SendMessageTimeoutW(p ${CONTROL}, i ${BM_GETCHECK}, p 0, p 0, i 0x22, i 500, *p .r${OUTPUT}) p.r0'
  ${if} $0 P= 0
    Return
  ${endif}
!macroend

!ifmacrondef yabReadScopeTarget
  !macro yabReadScopeTarget HIVE DISPLAYED
    ClearErrors
    ReadRegStr $0 ${HIVE} "${INSTALL_REGISTRY_KEY}" InstallLocation
    ${if} ${Errors}
    ${orIf} $0 S!= ${DISPLAYED}
      StrCpy $0 ""
    ${endif}
  !macroend
!endif

!ifmacrondef yabClaimKeepCheckbox
  !macro yabClaimKeepCheckbox
    SendMessage $yabDataDialog 0x8545 $0 0 $1
    ${if} $1 != 0
      SendMessage $yabDataDialog 0x8544 $0 $1 $1
    ${endif}
  !macroend
!endif

!ifmacrondef yabReadKeepCheckbox
  !macro yabReadKeepCheckbox
    ; A zero BM_GETCHECK result alone cannot distinguish unchecked from failure.
    System::Call 'user32::GetParent(p $yabKeepAppDataCheckbox) p.r0'
    SendMessage $yabDataDialog 0x8549 $yabKeepAppDataCheckbox 0 $1
    ${if} $0 P<> 0
    ${andIf} $0 P= $yabDataDialog
    ${andIf} $1 P= $yabDataDialog
      System::Call 'user32::SendMessageTimeoutW(p $yabKeepAppDataCheckbox, i ${BM_GETCHECK}, p 0, p 0, i 0x22, i 500, *p .r1) p.r0'
      ${if} $0 P<> 0
        StrCpy $yabDataReading $1
      ${endif}
    ${endif}
  !macroend
!endif

!ifmacrondef yabRemoveDataMarkers
  !macro yabRemoveDataMarkers
    IfFileExists "$INSTDIR\config" +4 0
    IfFileExists "$INSTDIR\data" +3 0
    Delete "$INSTDIR\.yab-data-owner"
    Delete "$INSTDIR\desktop-update.json"
  !macroend
!endif


; The builder calls this after its own SetDetailsPrint none. Restore only the
; live status line, keeping its application-running checks and file operations.
!macro customCheckAppRunning
  ; This can run during initialization or on the section's worker thread.
  !ifdef __UNINSTALL__
    Call un.yabInitTheme
  !else
    Call yabInitTheme
  !endif
  SetDetailsPrint textonly
  DetailPrint "$(yabChecking)"
  YabInstallUI::Stage /NOUNLOAD "$(yabChecking)"
  !insertmacro IS_POWERSHELL_AVAILABLE
  !insertmacro _CHECK_APP_RUNNING
  ; This hook also runs inside un.checkAppRunning. Select by the real
  ; function context, not MUI's mutable page prefix.
  !ifdef __UNINSTALL__
    DetailPrint "$(yabRemoving)"
    YabInstallUI::Stage /NOUNLOAD "$(yabRemoving)"
  !else
    DetailPrint "$(yabPreparing)"
    YabInstallUI::Stage /NOUNLOAD "$(yabPreparing)"
  !endif
!macroend

!macro customInstall
  ; electron-builder leaves unchanged shortcut paths untouched on upgrade.
  !ifdef APP_ID
    ${if} $keepShortcuts == "true"
      ${if} $oldStartMenuLink == $newStartMenuLink
      ${andIf} ${FileExists} "$newStartMenuLink"
        WinShell::SetLnkAUMI "$newStartMenuLink" "${APP_ID}"
      ${endIf}
      ${ifNot} ${isNoDesktopShortcut}
      ${andIf} $oldDesktopLink == $newDesktopLink
      ${andIf} ${FileExists} "$newDesktopLink"
        WinShell::SetLnkAUMI "$newDesktopLink" "${APP_ID}"
      ${endIf}
    ${endIf}
  !endif
  !ifmacrodef UAC_AsUser_Call
    !insertmacro yabPrepareInstallData
  !endif
  ; Only installed copies may launch automatic installer updates.
  Push $R9
  ClearErrors
  FileOpen $R9 "$INSTDIR\resources\yab-install-location" w
  ${ifNot} ${Errors}
    FileWriteUTF16LE $R9 "$INSTDIR"
    FileClose $R9
  ${endif}
  Pop $R9
  ; A missing marker safely disables updates without invalidating installed files.
  ClearErrors
  YabInstallUI::Phase /NOUNLOAD "$(yabFinishing)" 98 99
!macroend

; Optional observation points for the isolated policy fixtures.
!ifmacrondef yabPolicyTrace
  !macro yabPolicyTrace EVENT
  !macroend
!endif

; Windows scales native dialogs per monitor. The plugin refreshes its own
; artwork and layout after the system finishes scaling their controls.
!macro customHeader
  ManifestDPIAware true
  ManifestDPIAwareness "PerMonitorV2,System"
  ; Language packs otherwise choose SimSun, including its bitmap strikes.
  ; MUI uses these same language fonts for its separately created bold titles.
  SetFont "Microsoft YaHei UI" 9
  !ifmacrodef _CHECK_APP_RUNNING
    ; Defining the hook above makes the builder skip these default declarations.
    Var pid
    !include "getProcessInfo.nsh"
  !endif
  !insertmacro yabUIHeader
  !ifndef BUILD_UNINSTALLER
    !ifdef YAB_INSTALL_COPY_DEBUG
      !insertmacro yabCopyDebugFunctions
    !endif
    Function .onInstSuccess
      YabInstallUI::Complete /NOUNLOAD "$(yabInstalled)"
      !ifdef isForceRun
        ${if} $yabUpdateProgress == 1
          Call StartApp
        ${endif}
      !endif
    FunctionEnd
  !endif
  !ifdef BUILD_UNINSTALLER
    !include nsDialogs.nsh
    Var yabKeepAppData
    Var yabKeepAppDataCheckbox
    Var yabDataDialog
    Var yabUninstallLocation
    Var yabDataReading
    Var yabDeleteConfirmed
    Var yabDeleteDir
    Var yabDeleteScope
    Var yabEntryDir
    Var yabRegisteredUser
    Var yabRegisteredMachine
    Var yabRequestedScope

    Function un.yabResetDataChoice
      StrCpy $yabKeepAppData ${BST_CHECKED}
      StrCpy $yabDeleteConfirmed ""
      StrCpy $yabDeleteDir ""
      StrCpy $yabDeleteScope ""
    FunctionEnd

    ; Back may return to the scope selector. Only restore a choice made
    ; for the very same installation, never transfer it to a new target.
    Function un.yabPrepareDataChoice
      StrCpy $yabDeleteConfirmed ""
      ${if} $yabDeleteDir S!= $INSTDIR
      ${orIf} $yabDeleteScope S!= $installMode
      ${orIf} $INSTDIR == ""
        Call un.yabResetDataChoice
      ${endif}
    FunctionEnd

    !ifdef YAB_UNINSTALL_SCOPE_PAGE
      Var yabScopeActive
      Var yabScopeRetry
      Var yabScopeMode
      Var yabScopeSender
      Var yabScopeDirectory

      ; The template selects its initial radio before SHOW. The native page
      ; tracks subsequent notifications even if nsDialogs misses a callback.
      Function un.yabScopeShow
        GetFunctionAddress $0 un.yabScopeBack
        nsDialogs::OnBack $0
        !insertmacro yabDescribeScope $installMode
        GetFunctionAddress $0 un.yabScopeChanged
        YabInstallUI::BindChoices /NOUNLOAD $MultiUser.InstallModePage $MultiUser.InstallModePage.AllUsers $MultiUser.InstallModePage.CurrentUser $0
        Pop $0
        ${if} $0 != 1
        ${orIf} $yabScopeActive == 1
        ${orIf} $yabScopeRetry == 1
          Call un.yabRejectScope
        ${endif}
        StrCpy $yabScopeActive 1
      FunctionEnd

      Function un.yabRejectScope
        Call un.yabResetDataChoice
        StrCpy $yabScopeRetry 1
        SendMessage $RadioButtonLabel1 ${WM_SETTEXT} 0 "STR:$(yabReselectScope)"
      FunctionEnd

      ; An unchecked radio and a failed read both return zero from SendMessage.
      ; Check the current page, both controls and the success of each read.
      Function un.yabReadScope
        StrCpy $yabScopeMode ""
        System::Call 'user32::GetParent(p $MultiUser.InstallModePage) p.r0'
        ${if} $0 P<> $HWNDPARENT
        ${orIf} $MultiUser.InstallModePage.AllUsers P= $MultiUser.InstallModePage.CurrentUser
          Return
        ${endif}
        !insertmacro yabReadRadio $MultiUser.InstallModePage.AllUsers $HasTwoAvailableOptions 1
        !insertmacro yabReadRadio $MultiUser.InstallModePage.CurrentUser 1 2
        ${if} $1 == 1
        ${andIf} $2 == 0
        ${andIf} $HasTwoAvailableOptions == 1
          StrCpy $yabScopeMode "all"
        ${elseIf} $1 == 0
        ${andIf} $2 == 1
          StrCpy $yabScopeMode "CurrentUser"
        ${endif}
      FunctionEnd

      Function un.yabScopeChanged
        Pop $yabScopeSender
        ; Claim this synchronous notification before reading either radio.
        SendMessage $MultiUser.InstallModePage 0x8545 $yabScopeSender 0 $0
        ${if} $0 == 0
          Call un.yabRejectScope
          Return
        ${endif}
        Push $0
        Call un.yabReadScope
        ${if} $yabScopeMode == "all"
        ${andIf} $yabScopeSender P= $MultiUser.InstallModePage.AllUsers
        ${elseIf} $yabScopeMode == "CurrentUser"
        ${andIf} $yabScopeSender P= $MultiUser.InstallModePage.CurrentUser
        ${else}
          Pop $0
          Call un.yabRejectScope
          Return
        ${endif}
        Pop $0
        SendMessage $MultiUser.InstallModePage 0x8544 $yabScopeSender $0 $0
        ${if} $0 == 2
          ; Another click had no callback. Even a change back to the old
          ; target cannot restore its previous permission to delete data.
          Call un.yabResetDataChoice
        ${elseIf} $0 != 1
          Call un.yabRejectScope
          Return
        ${endif}
        !insertmacro yabDescribeScope $yabScopeMode
        Call un.yabRecordScope
      FunctionEnd

      Function un.yabRecordScope
        ${if} $installMode S!= $yabScopeMode
          Call un.yabResetDataChoice
        ${endif}
        StrCpy $installMode $yabScopeMode
        StrCpy $yabScopeRetry ""
      FunctionEnd

      Function un.yabCheckScope
        SendMessage $MultiUser.InstallModePage 0x8544 0 0 $0
        ${if} $0 != 1
        ${orIf} $yabScopeRetry == 1
        ${orIf} $yabScopeActive != 1
          Goto invalid_scope
        ${endif}
        Call un.yabReadScope
        ${if} $yabScopeMode == ""
        ${orIf} $yabScopeMode S!= $installMode
        ${orIf} $yabRegisteredUser == $yabRegisteredMachine
          Goto invalid_scope
        ${endif}
        ${if} $yabScopeMode == "all"
          StrCpy $MultiUser.InstallModePage.ReturnValue 1
          StrCpy $yabScopeDirectory $yabRegisteredMachine
          !insertmacro yabReadScopeTarget HKLM $perMachineInstallationFolder
        ${else}
          StrCpy $MultiUser.InstallModePage.ReturnValue 0
          StrCpy $yabScopeDirectory $yabRegisteredUser
          !insertmacro yabReadScopeTarget HKCU $perUserInstallationFolder
        ${endif}
        ${if} $yabScopeDirectory == ""
        ${orIf} $0 S!= $yabScopeDirectory
          Goto invalid_scope
        ${endif}
        !ifmacrodef GetDParameter
          !insertmacro GetDParameter $0
          ${if} $0 != ""
          ${andIf} $0 S!= $yabScopeDirectory
            Goto invalid_scope
          ${endif}
        !endif
        Return
        invalid_scope:
        Call un.yabRejectScope
      FunctionEnd

      Function un.yabScopeBack
        Call un.yabCheckScope
        StrCpy $yabScopeActive ""
      FunctionEnd

      Function un.yabScopeLeave
        Call un.yabCheckScope
        ${if} $yabScopeRetry == 1
          Abort
        ${endif}
      FunctionEnd

      Function un.yabScopeApplied
        ; The builder rereads the registration when setting shell context.
        ${if} $INSTDIR S!= $yabScopeDirectory
        ${orIf} $installMode S!= $yabScopeMode
          Call un.yabRejectScope
          Abort
        ${endif}
        StrCpy $yabScopeActive ""
      FunctionEnd
    !endif

    Function un.yabDataPageCreate
      Call un.yabPrepareDataChoice
      ${if} ${isUpdated}
        Abort
      ${endif}
      !insertmacro MUI_HEADER_TEXT "$(yabDataTitle)" "$(yabDataSubtitle)"
      nsDialogs::Create 1018
      Pop $yabDataDialog
      ${if} $yabDataDialog == error
        Abort
      ${endif}
      ${NSD_CreateLabel} 0 0 100% 11u "$(yabUninstallLocationLabel)"
      Pop $0
      ${NSD_CreateText} 0 13u 100% 14u "$INSTDIR"
      Pop $yabUninstallLocation
      SendMessage $yabUninstallLocation ${EM_SETREADONLY} 1 0
      ${NSD_CreateCheckbox} 0 36u 100% 16u "$(yabKeepData)"
      Pop $yabKeepAppDataCheckbox
      ${if} $yabKeepAppDataCheckbox == error
        StrCpy $yabKeepAppData ${BST_CHECKED}
        Abort
      ${endif}
      ${NSD_CreateLabel} 0 56u 100% 76u "$(yabKeepDataText)"
      Pop $0
      ${NSD_SetState} $yabKeepAppDataCheckbox $yabKeepAppData
      GetFunctionAddress $0 un.yabDataChoiceChanged
      YabInstallUI::BindChoices /NOUNLOAD $yabDataDialog $yabKeepAppDataCheckbox 0 $0
      Pop $0
      ${if} $0 == 0
        StrCpy $yabKeepAppData ${BST_CHECKED}
        ${NSD_SetState} $yabKeepAppDataCheckbox ${BST_CHECKED}
        EnableWindow $yabKeepAppDataCheckbox 0
      ${endif}
      GetFunctionAddress $0 un.yabDataBack
      nsDialogs::OnBack $0
      Call un.yabApplyTheme
      !insertmacro yabStyleCheckbox $yabKeepAppDataCheckbox "un."
      nsDialogs::Show
    FunctionEnd

    Function un.yabDataChoiceChanged
      Pop $0
      Call un.yabResetDataChoice
      ${if} $0 P<> 0
      ${andIf} $0 P= $yabKeepAppDataCheckbox
        !insertmacro yabClaimKeepCheckbox
        ${if} $1 == 0
          Return
        ${endif}
        Call un.yabReadDataChoice
        StrCpy $yabKeepAppData $yabDataReading
        ${if} $yabKeepAppData == ${BST_UNCHECKED}
          StrCpy $yabDeleteDir $INSTDIR
          StrCpy $yabDeleteScope $installMode
        ${endif}
      ${endif}
    FunctionEnd

    Function un.yabReadDataChoice
      StrCpy $yabDataReading ${BST_CHECKED}
      !insertmacro yabReadKeepCheckbox
      ${if} $yabDataReading != ${BST_UNCHECKED}
        StrCpy $yabDataReading ${BST_CHECKED}
      ${endif}
    FunctionEnd

    Function un.yabDataBack
      ; Back bypasses Leave. A disagreement always restores the safe choice.
      Call un.yabPrepareDataChoice
      Call un.yabReadDataChoice
      ${if} $yabDataReading != $yabKeepAppData
        Call un.yabResetDataChoice
      ${endif}
    FunctionEnd

    Function un.yabDataLeave
      Call un.yabDataBack
      ; The page is destroyed before the section runs. Only carry a verified
      ; unchecked choice forward, bound to this installation and scope.
      ${if} $yabKeepAppData == ${BST_UNCHECKED}
        StrCpy $yabDeleteConfirmed "page"
      ${endif}
    FunctionEnd

    Function un.yabRemoveAppData
      ; Upgrades must preserve data even if a previous page changed the choice.
      ${if} ${isUpdated}
        Return
      ${endif}
      ${if} $yabKeepAppData != ${BST_UNCHECKED}
        Return
      ${endif}
      ${if} $yabDeleteDir S!= $INSTDIR
      ${orIf} $yabDeleteScope S!= $installMode
        Call un.yabResetDataChoice
        Return
      ${endif}
      ${if} $yabDeleteConfirmed == "page"
        ${if} $yabDataReading != ${BST_UNCHECKED}
          Return
        ${endif}
      ${elseIf} $yabDeleteConfirmed != "silent"
        Return
      ${elseIfNot} ${Silent}
        Return
      ${endif}
      StrCpy $yabDeleteConfirmed ""
      StrCpy $0 $INSTDIR
      StrCpy $1 $installMode
      !ifmacrodef UAC_AsUser_Call
        ${if} ${UAC_IsInnerInstance}
          ; Send the selected installation to the unelevated process. Only
          ; that process walks directories writable by the initiating user.
          !insertmacro UAC_AsUser_Call Function un.yabRemoveAccountData ${UAC_SYNCREGISTERS}
        ${else}
          Call un.yabRemoveAccountData
        ${endif}
      !else
        Call un.yabRemoveAccountData
      !endif
      !insertmacro yabRemoveDataMarkers
      ClearErrors
    FunctionEnd

    ; GetOptions accepts prefixes and values. Parse complete Windows arguments
    ; without treating the trailing uninstaller directory as more switches.
    Function un.yabSilentDataChoice
      System::Store S
      StrCpy $yabRequestedScope ""
      StrCpy $6 0 ; cleanup flags
      StrCpy $7 0 ; silent flags
      StrCpy $8 0 ; only accept an elevation prefix at the start
      StrCpy $9 0 ; unknown or conflicting arguments
      System::Call 'kernel32::GetCommandLineW() p.r0'
      ; NSIS consumes the last raw " _?=directory", including spaces. A
      ; token that merely looks like it after quote removal is not a boundary.
      System::Call 'kernel32::lstrlenW(p r0) i.r3'
      System::Call 'kernel32::GetCommandLineW() w.r0'
      StrLen $4 $0
      StrCpy $5 " _?=$yabEntryDir"
      StrLen $2 $5
      IntOp $2 0 - $2
      StrCpy $1 $0 "" $2
      ${if} $3 != $4
      ${orIf} $1 S!= $5
      ${orIf} $yabEntryDir == ""
        StrCpy $9 1
      ${else}
        StrCpy $0 $0 $2
        ; Never interpret an unmatched quote as a valid final switch.
        StrCpy $3 0
        StrCpy $4 0
        ${do}
          StrCpy $5 $0 1 $3
          ${if} $5 == ""
            ${exitDo}
          ${endif}
          ${if} $5 == '"'
            IntOp $4 $4 ^ 1
          ${endif}
          IntOp $3 $3 + 1
        ${loop}
        StrCpy $9 $4
      ${endif}
      System::Call 'shell32::CommandLineToArgvW(w r0, *i .r1) p.r2'
      ${if} $2 P<> 0
        StrCpy $3 $2
        ${doWhile} $1 > 1
          IntOp $1 $1 - 1
          IntPtrOp $3 $3 + ${NSIS_PTR_SIZE}
          System::Call '*$3(w.r5)'
          IntOp $8 $8 + 1
          ${if} $5 S== "--delete-app-data"
            IntOp $6 $6 + 1
          ${elseIf} $5 S== "/S"
            IntOp $7 $7 + 1
          ${elseIf} $5 == "/currentuser"
          ${orIf} $5 == "/allusers"
            ${if} $yabRequestedScope != ""
              StrCpy $9 1
            ${endif}
            ${if} $5 == "/allusers"
              StrCpy $yabRequestedScope "all"
            ${else}
              StrCpy $yabRequestedScope "CurrentUser"
            ${endif}
          ${elseIf} $5 S!= "--keep-shortcuts"
            ; The elevation plugin prefixes the original command with
            ; /UAC:%X /NCRC. Only the actual inner machine process may use it.
            !ifdef UAC_IsInnerInstance
            StrCpy $0 $5 5
            ${if} $8 == 1
            ${andIf} $0 S== "/UAC:"
            ${andIf} $1 > 1
            ${andIf} $installMode == "all"
            ${andIf} ${UAC_IsInnerInstance}
              StrCpy $0 $5 "" 5
              IntFmt $4 "%X" "0x$0"
              IntOp $1 $1 - 1
              IntPtrOp $3 $3 + ${NSIS_PTR_SIZE}
              System::Call '*$3(w.r5)'
              ${if} $0 S!= $4
              ${orIf} $0 == "0"
              ${orIf} $5 S!= "/NCRC"
                StrCpy $9 1
              ${endif}
            ${else}
              StrCpy $9 1
            ${endif}
            !else
              StrCpy $9 1
            !endif
          ${endif}
        ${loop}
        System::Call 'kernel32::LocalFree(p r2)'
      ${endif}
      !insertmacro yabPolicyTrace parsed
      ${if} $6 > 0
        ${if} ${isUpdated}
          !insertmacro yabPolicyTrace reject-update
          System::Store L
          Abort "$(yabCannotDeleteOnUpdate)"
        ${endif}
        ; The builder parses raw options, then reads the registration again.
        ; Neither a fallback folder nor a different scope grants permission.
        ${if} $installMode == "all"
          StrCpy $yabDeleteDir $yabRegisteredMachine
        ${elseIf} $installMode == "CurrentUser"
          StrCpy $yabDeleteDir $yabRegisteredUser
        ${else}
          StrCpy $9 1
        ${endif}
        ${if} $yabRequestedScope != ""
        ${andIf} $yabRequestedScope S!= $installMode
          StrCpy $9 1
        ${endif}
        ${ifNot} ${Silent}
        ${orIf} $7 != 1
        ${orIf} $6 != 1
        ${orIf} $yabDeleteDir == ""
        ${orIf} $yabRegisteredMachine == $yabRegisteredUser
        ${orIf} $yabDeleteDir S!= $INSTDIR
        ${orIf} $yabEntryDir S!= $INSTDIR
        ${orIf} $9 != 0
          !insertmacro yabPolicyTrace reject-invalid
          System::Store L
          Abort "$(yabDeleteRequiresSilent)"
        ${endif}
        StrCpy $yabKeepAppData ${BST_UNCHECKED}
        StrCpy $yabDeleteScope $installMode
        StrCpy $yabDeleteConfirmed "silent"
      ${endif}
      System::Store L
    FunctionEnd

    Function un.yabRemoveAccountData
      Push $R0
      Push $R1
      Push $R2
      Push $R3
      StrCpy $R0 $0
      StrCpy $R1 "current-user"
      ${if} $1 == "all"
        StrCpy $R1 "all-users"
      ${endif}
      !insertmacro yabReadDataOwner $R0 $R2 $R3
      !insertmacro yabReadProcessSid
      ${if} $R2 == ""
      ${orIf} $R2 == $0
        !insertmacro yabRemoveDataDirectory "$R0\config"
        !insertmacro yabRemoveDataDirectory "$R0\data"
      ${endif}
      SetShellVarContext current
      !insertmacro yabRemoveDataDirectory "$LOCALAPPDATA\YAB\$R1"
      !insertmacro yabRemoveDataDirectory "$APPDATA\yab-desktop"
      ${if} $installMode == "all"
        SetShellVarContext all
      ${endif}
      Pop $R3
      Pop $R2
      Pop $R1
      Pop $R0
    FunctionEnd

    !ifdef YAB_SAFE_DATA_REMOVAL
      Function un.yabRemoveOwnedTree
        Exch $0
        Push $1
        Push $2
        Push $3
        System::Call 'kernel32::GetFileAttributesW(w r0) i.r1'
        ${if} $1 != -1
          IntOp $2 $1 & 16
          ${if} $2 == 0
            Delete "$0"
          ${else}
            IntOp $2 $1 & 0x400
            ${if} $2 == 0
              ClearErrors
              FindFirst $2 $3 "$0\*"
              ${ifNot} ${Errors}
                ${do}
                  ${if} $3 != "."
                  ${andIf} $3 != ".."
                    Push "$0\$3"
                    Call un.yabRemoveOwnedTree
                  ${endif}
                  ClearErrors
                  FindNext $2 $3
                ${loopUntil} ${Errors}
                FindClose $2
              ${endif}
            ${endif}
            ; Remove a junction itself and never enumerate its target.
            RMDir "$0"
          ${endif}
        ${endif}
        Pop $3
        Pop $2
        Pop $1
        Pop $0
      FunctionEnd
    !endif

    ; The builder removes shortcuts and registry entries after customRemoveFiles.
    ; Retry known program directories deepest first, then the installation root.
    ; A child left behind by the first recursive pass would otherwise prevent
    ; every root-only retry. RMDir without /r removes empty directories only.
    Function un.onUninstSuccess
      YabInstallUI::Complete /NOUNLOAD "$(yabRemoved)"
      ${if} ${isUpdated}
        Return
      ${endif}
      SetOutPath "$TEMP"
      Push $0
      StrCpy $0 0
      ${do}
        !ifmacrodef yabRemoveEmptyProgramDirectories
          !insertmacro yabRemoveEmptyProgramDirectories
        !endif
        ClearErrors
        !insertmacro yabRemoveEmptyInstallDirectory
        ${ifNot} ${Errors}
          ${break}
        ${endif}
        IntOp $0 $0 + 1
        ${if} $0 >= 3
          ${break}
        ${endif}
        Sleep 150
      ${loop}
      Pop $0
      ClearErrors
    FunctionEnd
  !endif
!macroend

!macro customUnWelcomePage
  !ifdef UAC_IsInnerInstance
    Var yabUnWelcomeSeen
    Var yabUnWelcomeResumed
    !define MUI_PAGE_CUSTOMFUNCTION_PRE un.yabWelcomePre
    !define MUI_PAGE_CUSTOMFUNCTION_LEAVE un.yabWelcomeLeave
  !endif
  !define MUI_WELCOMEPAGE_TITLE "$(yabUnWelcomeTitle)"
  !insertmacro MUI_UNPAGE_WELCOME
  !ifdef UAC_IsInnerInstance
    Function un.yabWelcomePre
      ${if} ${UAC_IsInnerInstance}
      ${andIf} $yabUnWelcomeResumed != "1"
        StrCpy $yabUnWelcomeResumed "1"
        !insertmacro UAC_AsUser_GetGlobalVar $yabUnWelcomeSeen
        ${if} $yabUnWelcomeSeen == "1"
          Abort
        ${endif}
      ${endif}
    FunctionEnd
    Function un.yabWelcomeLeave
      StrCpy $yabUnWelcomeSeen "1"
    FunctionEnd
  !endif
!macroend

!macro yabUninstallDataPage
  UninstPage custom un.yabDataPageCreate un.yabDataLeave
!macroend

!ifmacrondef yabUnregisteredUninstallNotice
  !macro yabUnregisteredUninstallNotice
    MessageBox MB_OK|MB_ICONEXCLAMATION "$(yabUnregisteredUninstall)"
  !macroend
!endif

; These are the two InstallLocation values read by the assisted installer.
; Its silent old-version removal also supports legacy registrations without them.
!macro yabRequireUninstallRegistration
  ; Take the snapshot before initMultiUser changes flags or overwrites INSTDIR.
  StrCpy $yabEntryDir $INSTDIR
  StrCpy $yabRegisteredUser $perUserInstallationFolder
  StrCpy $yabRegisteredMachine $perMachineInstallationFolder
  ${ifNot} ${Silent}
    StrCpy $R0 $perUserInstallationFolder
    ${if} ${isForAllUsers}
    ${orIf} ${UAC_IsInnerInstance}
      StrCpy $R0 $perMachineInstallationFolder
    ${elseIfNot} ${isForCurrentUser}
    ${andIf} $R0 == ""
      StrCpy $R0 $perMachineInstallationFolder
    ${endif}
    ${if} $R0 == ""
      !insertmacro yabUnregisteredUninstallNotice
      SetErrorLevel 2
      Quit
    ${endif}
  ${endif}
!macroend

!macro customUnInit
  !ifdef YAB_REQUIRE_EARLY_THEME
    !ifndef YAB_UNINSTALLER_EARLY_THEME
      !error "The generated uninstaller theme template was not loaded."
    !endif
  !endif
  !insertmacro yabPolicyTrace before-theme
  Call un.yabInitTheme
  !insertmacro yabPolicyTrace before-policy
  StrCpy $yabKeepAppData ${BST_CHECKED}
  StrCpy $yabDeleteConfirmed ""
  Call un.yabSilentDataChoice
  !insertmacro yabPolicyTrace after-policy
!macroend

!macro customUnInstall
  Call un.yabRemoveAppData
!macroend

; Tests replace this operation with a log writer and never remove files.
!ifmacrondef yabRemoveDataDirectory
  !define YAB_SAFE_DATA_REMOVAL
  !macro yabRemoveDataDirectory DIRECTORY
    Push "${DIRECTORY}"
    Call un.yabRemoveOwnedTree
  !macroend
!endif

!ifmacrondef yabRemoveEmptyInstallDirectory
  !macro yabRemoveEmptyInstallDirectory
    RMDir "$INSTDIR"
  !macroend
!endif
