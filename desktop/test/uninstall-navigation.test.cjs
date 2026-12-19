'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { prepareInstallerProgress } = require('../installer-progress.cjs');
const newTestDirectory = require('./output.cjs').testDirectories(['navigation.txt', 'navigation-*.txt']);

test('uninstall confirms the data choice after scope selection and preserves it across Back', {
  skip: process.platform !== 'win32',
}, async t => {
  const cache = path.resolve(__dirname, '../build/cache/electron-builder');
  const [compiler] = await Array.fromAsync(fs.glob('nsis-*/*/makensis.exe', { cwd: cache }));
  if (!compiler) return t.skip('Build the desktop installer once to populate the NSIS cache.');
  const scratch = await newTestDirectory('uninstall-navigation-');
  const includes = prepareInstallerProgress(scratch);
  const assisted = await fs.readFile(path.join(includes, 'assistedInstaller.nsh'), 'utf8');
  assert.match(assisted, /ReadRegStr \$perUserInstallationFolder HKCU[^]*?!insertmacro yabRequireUninstallRegistration[^]*?\$\{GetOptions\} \$R0 "\/allusers"/);
  const mode = path.join(includes, 'multiUserUi.nsh');
  const messages = [...new Set([...(await fs.readFile(mode, 'utf8')).matchAll(/\$\((\w+)\)/g)].map(m => m[1]))];
  const generator = path.join(scratch, 'generate.exe');
  const uninstaller = path.join(scratch, 'uninstall-preview.exe');
  const source = path.join(scratch, 'navigation.nsi');
  const languages = ['English', 'SimpChinese', 'TradChinese'];
  await fs.writeFile(source, String.raw`
Unicode true
!include "${path.join(__dirname, 'preview-navigation.nsh')}"
!include MUI2.nsh
!include LogicLib.nsh
!define BUILD_UNINSTALLER
!define APP_FILENAME "YAB"
!define isUpdated '0 = 1'
!define UAC_IsInnerInstance '$inner = 1'
!define UAC_IsAdmin '$admin = 1'
!define UAC_SYNCREGISTERS 1
!define isForAllUsers '$forced == "machine"'
!define isForCurrentUser '$forced == "user"'
!define MULTIUSER_INSTALLMODE_ALLOW_ELEVATION
!define MUI_UNWELCOMEFINISHPAGE_BITMAP "${path.resolve(__dirname, '../assets/installer-sidebar.bmp')}"
Var inner
Var admin
Var seen
Var scenario
Var forced
Var dataVisits
Var scopeVisits
Var installMode
Var hasPerMachineInstallation
Var hasPerUserInstallation
Var perMachineInstallationFolder
Var perUserInstallationFolder
Var report
Var previewCase
!macro yabReadThemePreference OUTPUT
  StrCpy @{OUTPUT} 1
!macroend
!macro yabReadHighContrast OUTPUT
  StrCpy @{OUTPUT} 0
!macroend
!macro UAC_AsUser_GetGlobalVar OUTPUT
  StrCpy @{OUTPUT} $seen
!macroend
!macro UAC_AsUser_Call type name flags
  FileWriteUTF16LE $report "launching-user=@{name},sync=@{flags}$\r$\n"
  Call @{name}
!macroend
!macro UAC_RunElevated
  FileWriteUTF16LE $report "elevation-requested$\r$\n"
  FileClose $report
  SetErrorLevel 5
  Quit
!macroend
!macro setInstallModePerUser
  StrCpy $installMode "CurrentUser"
  StrCpy $INSTDIR $perUserInstallationFolder
!macroend
!macro setInstallModePerAllUsers
  StrCpy $installMode "all"
  StrCpy $INSTDIR $perMachineInstallationFolder
!macroend
!macro yabReadScopeTarget HIVE DISPLAYED
  StrCpy $0 @{DISPLAYED}
!macroend
!macro yabRemoveDataDirectory DIRECTORY
  FileWriteUTF16LE $report "remove=@{DIRECTORY}$\r$\n"
!macroend
!macro yabRemoveDataMarkers
!macroend
!macro yabRemoveEmptyInstallDirectory
  ClearErrors
!macroend
!macro yabUnregisteredUninstallNotice
  FileWriteUTF16LE $report "$(yabUnregisteredUninstall)$\r$\n"
  FileClose $report
!macroend
!include "${path.resolve(__dirname, '../installer.nsh')}"
!include "${mode}"
Name "YAB isolated uninstall navigation"
OutFile "${generator}"
RequestExecutionLevel user
!define MUI_PAGE_CUSTOMFUNCTION_SHOW un.inspectWelcome
!insertmacro customUnWelcomePage
!define MUI_PAGE_CUSTOMFUNCTION_SHOW un.inspectScope
!insertmacro PAGE_INSTALL_MODE
!insertmacro yabUninstallDataPage
!insertmacro MUI_UNPAGE_INSTFILES
!define MUI_PAGE_CUSTOMFUNCTION_SHOW un.inspectFinish
!insertmacro MUI_UNPAGE_FINISH
${languages.map(lang => '!insertmacro MUI_LANGUAGE ' + lang).join('\n')}
${languages.flatMap(lang => messages.map(name => `LangString ${name} @{LANG_${lang.toUpperCase()}} "${name}"`)).join('\n')}
; Drive the real checkbox after the page is ready. No file operations occur.
!macroundef yabStyleCheckbox
!macro yabStyleCheckbox CONTROL PREFIX
  YabInstallUI::Apply /NOUNLOAD $yabDarkMode $yabHighContrast
  Call un.inspectData
!macroend
!insertmacro customHeader
!include "${path.join(__dirname, 'uninstall-scope.nsh')}"
Function un.onInit
  ReadEnvStr $scenario "YAB_PREVIEW_SCOPE"
  ReadEnvStr $forced "YAB_PREVIEW_FORCED_SCOPE"
  ReadEnvStr $inner "YAB_PREVIEW_INNER"
  ReadEnvStr $admin "YAB_PREVIEW_ADMIN"
  ReadEnvStr $seen "YAB_PREVIEW_SEEN"
  ReadEnvStr $LANGUAGE "YAB_PREVIEW_LANGUAGE"
  StrCpy $dataVisits 0
  StrCpy $hasPerUserInstallation 1
  StrCpy $hasPerMachineInstallation 1
  StrCpy $installMode CurrentUser
  StrCpy $perUserInstallationFolder "$INSTDIR\personal"
  StrCpy $perMachineInstallationFolder "$INSTDIR\machine"
  @{if} $scenario == "machine"
    StrCpy $hasPerUserInstallation 0
    StrCpy $perUserInstallationFolder ""
    StrCpy $installMode all
  @{elseIf} $scenario == "user"
    StrCpy $hasPerMachineInstallation 0
    StrCpy $perMachineInstallationFolder ""
  @{elseIf} $scenario == "none"
    StrCpy $perUserInstallationFolder ""
    StrCpy $perMachineInstallationFolder ""
  @{endif}
  ReadEnvStr $previewCase "YAB_PREVIEW_CASE"
  ReadEnvStr $fault "YAB_PREVIEW_FAULT"
  ReadEnvStr $originalMode "YAB_PREVIEW_INITIAL"
  ReadEnvStr $oldChoice "YAB_PREVIEW_OLD"
  @{if} $fault != ""
    StrCpy $installMode $originalMode
  @{endif}
  FileOpen $report "$EXEDIR\navigation$previewCase.txt" w
  !insertmacro yabRequireUninstallRegistration
  !insertmacro customUnInit
FunctionEnd
Function un.inspectWelcome
  @{if} $phase == "stop"
    FileWriteUTF16LE $report "stopped$\r$\n"
    FileClose $report
    Quit
  @{endif}
  FileWriteUTF16LE $report "welcome$\r$\n"
  !insertmacro previewNavigate 1
FunctionEnd
Function un.inspectScope
  @{NSD_CreateTimer} un.driveScope 50
FunctionEnd
Function un.driveScope
  @{NSD_KillTimer} un.driveScope
  @{if} $fault != ""
    Call un.challengeScope
    Return
  @{endif}
  @{NSD_GetState} $MultiUser.InstallModePage.AllUsers $0
  FileWriteUTF16LE $report "scope-all=$0$\r$\n"
  IntOp $scopeVisits $scopeVisits + 1
  @{if} $scopeVisits = 1
    SendMessage $MultiUser.InstallModePage.AllUsers @{BM_CLICK} 0 0
    @{NSD_GetState} $MultiUser.InstallModePage.AllUsers $0
    FileWriteUTF16LE $report "click-all=$0,$installMode$\r$\n"
    !insertmacro previewNavigate 3
    Return
  @{endif}
  !insertmacro previewNavigate 1
FunctionEnd
Function un.inspectData
  @{NSD_CreateTimer} un.driveData 50
FunctionEnd
Function un.driveData
  @{NSD_KillTimer} un.driveData
  @{NSD_GetText} $yabUninstallLocation $0
  StrCmp $0 $INSTDIR +3
    SetErrorLevel 8
    Quit
  GetDlgItem $0 $HWNDPARENT 1
  System::Call 'user32::GetWindowTextW(p r0, w.r1, i @{NSIS_MAX_STRLEN})'
  StrCmp $1 "$(^UninstallBtn)" +3
    SetErrorLevel 7
    Quit
  @{NSD_GetState} $yabKeepAppDataCheckbox $0
  FileWriteUTF16LE $report "data=$installMode,$0,$1$\r$\n"
  System::Call 'user32::IsWindowEnabled(p $yabKeepAppDataCheckbox) i.r0'
  System::Call 'user32::GetPropW(p $yabKeepAppDataCheckbox, w "YAB.KeepData") p.r1'
  System::Call 'user32::GetParent(p $yabKeepAppDataCheckbox) p.r2'
  FileWriteUTF16LE $report "enabled=$0,keep=$yabKeepAppData$\r$\n"
  @{if} $0 == 0
  @{orIf} $1 P<> $yabDataDialog
  @{orIf} $2 P<> $yabDataDialog
    ; BM_CLICK can toggle even a disabled box. Do not model that as a user
    ; action. Let the real page finish and fail the case on the full trace.
    FileWriteUTF16LE $report "unavailable=$yabKeepAppDataCheckbox,$1,$2,$yabDataDialog$\r$\n"
    !insertmacro previewNavigate 1
    Return
  @{endif}
  IntOp $dataVisits $dataVisits + 1
  @{if} $fault != ""
    Call un.challengeData
    Return
  @{endif}
  @{if} $dataVisits = 1
    ; BM_CLICK delivers the real notification synchronously. Check the
    ; resulting binding as well as the visible state before Back.
    SendMessage $yabKeepAppDataCheckbox @{BM_CLICK} 0 0
    @{NSD_GetState} $yabKeepAppDataCheckbox $0
    FileWriteUTF16LE $report "click-keep=$0,$yabKeepAppData$\r$\n"
    FileWriteUTF16LE $report "bound=$yabDeleteScope,$yabDeleteDir$\r$\n"
    !insertmacro previewNavigate 3
  @{else}
    ReadEnvStr $0 "YAB_PREVIEW_RECHECK"
    @{if} $0 == "click"
      SendMessage $yabKeepAppDataCheckbox @{BM_CLICK} 0 0
    @{elseIf} $0 == "missed"
      ; Change the real control without a click notification.
      @{NSD_SetState} $yabKeepAppDataCheckbox @{BST_CHECKED}
    @{elseIf} $0 == "invalid"
      ; The notification was genuine, but this is no longer its control.
      System::Call 'user32::RemovePropW(p $yabKeepAppDataCheckbox, w "YAB.KeepData") p.r1'
      @{if} $1 P= $yabDataDialog
        FileWriteUTF16LE $report "ownership-lost$\r$\n"
      @{endif}
    @{endif}
    @{NSD_GetState} $yabKeepAppDataCheckbox $0
    FileWriteUTF16LE $report "final=$0,$yabKeepAppData$\r$\n"
    !insertmacro previewNavigate 1
  @{endif}
FunctionEnd
Function un.inspectFinish
  FileWriteUTF16LE $report "finish$\r$\n"
  FileClose $report
  !insertmacro previewNavigate 1
FunctionEnd
Section
  WriteUninstaller "${uninstaller}"
SectionEnd
Section Uninstall
  GetDlgItem $0 $HWNDPARENT 3
  System::Call 'user32::IsWindowEnabled(p r0)i.r1'
  FileWriteUTF16LE $report "progress-back=$1$\r$\n"
  FileWriteUTF16LE $report "confirmed=$yabDeleteConfirmed,keep=$yabKeepAppData$\r$\n"
  !insertmacro customUnInstall
SectionEnd
`.replaceAll('@{', '${'));
  const execute = (command, args, env = process.env) =>
    execFileSync(command, args, { encoding: 'utf8', windowsHide: true, timeout: 30000, env });
  execute(path.join(cache, compiler), ['/WX', '/V2', '/INPUTCHARSET', 'UTF8', source]);
  execute(generator, ['/S']);
  for (const [scope, forced] of [['none', ''], ['user', 'machine'], ['machine', 'user']]) {
    const env = { ...process.env, YAB_PREVIEW_CASE: '', YAB_PREVIEW_SCOPE: scope, YAB_PREVIEW_FORCED_SCOPE: forced, YAB_PREVIEW_LANGUAGE: '2052' };
    assert.throws(() => execute(uninstaller, [`_?=${scratch}`], env), error => error.status === 2);
    assert.equal((await fs.readFile(path.join(scratch, 'navigation.txt'), 'utf16le')).trim(),
      '在请求的范围内找不到 YAB 的安装记录，无法确定要卸载的目录。');
  }
  assert.throws(() => execute(uninstaller, [`_?=${scratch}`], {
    ...process.env, YAB_PREVIEW_CASE: '', YAB_PREVIEW_SCOPE: 'machine', YAB_PREVIEW_FORCED_SCOPE: '',
    YAB_PREVIEW_INNER: '0', YAB_PREVIEW_ADMIN: '0', YAB_PREVIEW_LANGUAGE: '2052',
  }), error => error.status === 5);
  assert.deepEqual((await fs.readFile(path.join(scratch, 'navigation.txt'), 'utf16le')).trim().split(/\r?\n/),
    ['welcome', 'elevation-requested']);
  const failures = [];
  for (const [scope, inner, seen, language, scopePage, welcome] of [
    ['user', '0', '0', '2052', false, true],
    ['user', '0', '0', '1033', false, true],
    ['machine', '1', '0', '1028', false, true],
    ['both', '0', '0', '1033', true, true],
    ['both', '1', '1', '2052', false, false],
  ]) for (const recheck of ['', 'click', 'missed', 'invalid']) {
    const id = '-' + [scope, language, recheck || 'remove'].join('-');
    execute(uninstaller, [`_?=${scratch}`], { ...process.env, YAB_PREVIEW_CASE: id, YAB_PREVIEW_RECHECK: recheck,
      YAB_PREVIEW_SCOPE: scope, YAB_PREVIEW_FORCED_SCOPE: '', YAB_PREVIEW_INNER: inner,
      YAB_PREVIEW_SEEN: seen, YAB_PREVIEW_LANGUAGE: language, YAB_PREVIEW_ADMIN: scope === 'user' ? '0' : '1' });
    const events = (await fs.readFile(path.join(scratch, 'navigation' + id + '.txt'), 'utf16le')).trim().split(/\r?\n/);
    try {
      verifyNavigation(events, scope, inner, language, scopePage, welcome, recheck);
    } catch (error) {
      if (!(error instanceof assert.AssertionError)) throw error;
      failures.push(id + '\n' + error.message);
    }
  }
  // A failed delivery must not carry an old choice across an elevation,
  // a direct Next, or Back followed by reconstruction of the controls.
  for (const initial of ['CurrentUser', 'all']) {
    for (const fault of ['next', 'back', 'return', 'recover', 'disabled', 'ambiguous', 'invalid', 'directory']) {
      for (const prior of ['0', '1']) {
        const id = '-' + [initial, fault, prior].join('-');
        try {
          execute(uninstaller, [`_?=${scratch}`], {
            ...process.env, YAB_PREVIEW_CASE: id, YAB_PREVIEW_SCOPE: 'both', YAB_PREVIEW_FORCED_SCOPE: '',
            YAB_PREVIEW_INNER: '0', YAB_PREVIEW_LANGUAGE: '1033', YAB_PREVIEW_ADMIN: '1',
            YAB_PREVIEW_FAULT: fault, YAB_PREVIEW_INITIAL: initial, YAB_PREVIEW_OLD: prior,
          });
          const events = (await fs.readFile(path.join(scratch, 'navigation' + id + '.txt'), 'utf16le')).trim().split(/\r?\n/);
          const lines = key => events.filter(line => line.startsWith(key + '=')).map(line => line.slice(key.length + 1));
          const folder = mode => path.join(scratch, mode === 'all' ? 'machine' : 'personal');
          const trace = [id, ...events].join('\n');
          assert.deepEqual(lines('observer'), ['1'], trace);
          assert.deepEqual(lines('start'), [initial + (prior === '1' ? ',0,' + folder(initial) : ',1,')], trace);
          assert.deepEqual(lines('launching-user'), []);
          assert.ok(!events.includes('elevation-requested'), trace);
          const recovery = fault === 'recover';
          const switchedBack = fault === 'return';
          const selected = recovery ? (initial === 'all' ? 'CurrentUser' : 'all') : initial;
          if (['next', 'back', 'return', 'recover'].includes(fault)) {
            assert.match(lines('request')[0], /^[1-9]\d*$/);
            assert.deepEqual(lines('suppressed'), lines('request'), trace);
            assert.equal(lines('notify')[0], lines('request')[0] + ',' + initial);
            assert.deepEqual(lines('pending'), ['0,' + initial], trace);
            assert.deepEqual(lines('radios'), ['1,0'], trace);
          }
          assert.deepEqual(lines('callback-return'), recovery || switchedBack ? [selected + ',1,'] : [], trace);
          assert.deepEqual(lines('reopened'), fault === 'back' ? ['1,1,'] : [], trace);
          assert.deepEqual(lines('blocked'), switchedBack ? [] :
            ['1,1,,,,Select the installation again. The scope could not be verified. Application data will be kept by default.'], trace);
          assert.deepEqual(lines('visit'), [
            ...(prior === '1' ? ['bind,' + initial + ',' + folder(initial) + ',1'] : []),
            ...(switchedBack || recovery ? ['final,' + selected + ',' + folder(selected) + ',1'] : []),
          ], trace);
          assert.deepEqual(lines('choice'), [
            ...(prior === '1' ? [initial + ',' + folder(initial) + ',0'] : []),
            ...(recovery ? [selected + ',' + folder(selected) + ',0'] : []),
          ], trace);
          assert.deepEqual(lines('confirmed'), recovery ? ['page,keep=0'] : switchedBack ? [',keep=1'] : [], trace);
          assert.deepEqual(lines('remove'), recovery ? [
            path.join(folder(selected), 'config'), path.join(folder(selected), 'data'),
            path.join(process.env.LOCALAPPDATA, 'YAB', selected === 'all' ? 'all-users' : 'current-user'),
            path.join(process.env.APPDATA, 'yab-desktop'),
          ] : [], trace);
          assert.equal(events.at(-1), recovery || switchedBack ? 'finish' : 'stopped', trace);
        } catch (error) {
          failures.push(id + '\n' + error.message);
        }
      }
    }
  }
  assert.equal(failures.length, 0, failures.join('\n'));

  function verifyNavigation(events, scope, inner, language, scopePage, welcome, recheck) {
    const contents = events.filter(line => line.startsWith('data='));
    assert.equal(contents.length, 2, events.join('\n'));
    const selected = scope === 'user' ? 'CurrentUser' : 'all';
    const trace = [scope, language, ...events].join('\n');
    if (scopePage) assert.ok(events.includes('click-all=1,all'), trace);
    assert.ok(events.includes('click-keep=0,0'), trace);
    assert.match(contents[0], new RegExp('^data=' + selected + ',1,.+'));
    assert.match(contents[1], new RegExp('^data=' + selected + ',0,.+'), trace);
    assert.deepEqual(events, [
      ...(welcome ? ['welcome'] : []), ...(scopePage ? ['scope-all=0', 'click-all=1,all', 'welcome', 'scope-all=1'] : []),
      contents[0], 'enabled=1,keep=1', 'click-keep=0,0',
      'bound=' + selected + ',' + path.join(scratch, scope === 'user' ? 'personal' : 'machine'),
      scopePage ? 'scope-all=1' : 'welcome', contents[1], 'enabled=1,keep=0',
      ...(recheck === 'invalid' ? ['ownership-lost'] : []),
      recheck === 'click' ? 'final=1,1' : recheck === 'missed' ? 'final=1,0' : 'final=0,0', 'progress-back=0',
      recheck ? 'confirmed=,keep=1' : 'confirmed=page,keep=0',
      ...(recheck ? [] : [
      ...(inner === '1' ? ['launching-user=un.yabRemoveAccountData,sync=1'] : []),
      ...['config', 'data'].map(name => 'remove=' + path.join(scratch, scope === 'user' ? 'personal' : 'machine', name)),
      'remove=' + path.join(process.env.LOCALAPPDATA, 'YAB', scope === 'user' ? 'current-user' : 'all-users'),
      'remove=' + path.join(process.env.APPDATA, 'yab-desktop'),
      ]), 'finish',
    ]);
  }
});
