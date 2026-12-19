'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');

function between(text, first, last) {
  const start = text.indexOf(first);
  const end = text.indexOf(last, start + first.length);
  assert.ok(start >= 0 && end > start, 'Unexpected template at ' + first);
  return text.slice(start, end);
}

// Compile the builder's actual selection and /D parser. Replace registry,
// elevation, HWND reads and deletion with inputs and a log in the fixture.
module.exports = function checkTargets(desktop, compiler, scratch) {
  const templates = require(path.join(desktop, 'installer-progress.cjs')).prepareInstallerProgress(scratch);
  const read = file => fs.readFileSync(file, 'utf8').replaceAll('\r', '');
  const product = read(path.join(desktop, 'installer.nsh'));
  const ui = read(path.join(desktop, 'installer-ui.nsh'));
  const template = name => read(path.join(templates, name + '.nsh'));
  const resources = path.join(desktop, 'build/cache/electron-builder/nsis-resources-3.4.1');
  const plugins = path.join(resources, fs.readdirSync(resources).find(d => d.startsWith('nsis-resources-3.4.1-')
    && fs.statSync(path.join(resources, d)).isDirectory()), 'plugins/x86-unicode');
  const registration = text => text.replace(/ReadRegStr (\$\w+) (HKLM|HKCU) "\S+" InstallLocation/g,
    (_, variable, hive) => 'ReadEnvStr ' + variable + ' "YAB_FIX_' + hive + '"');
  const routing = template('multiUser');
  // Skip the system known-folder lookup (it can create the folder), even
  // when deliberately exercising a missing registration.
  const multi = registration(routing.slice(routing.indexOf('Var installMode')))
    .replace('YAB_FIX_HKCU', 'YAB_FIX_SECOND_USER')
    .replace(/      StrCpy \$0 "\$LocalAppData\\Programs"[^]*?      Pop \$1/, '      StrCpy $0 "$EXEDIR\\no-user"')
    .replace('StrCpy $0 "$PROGRAMFILES"', 'StrCpy $0 "$EXEDIR\\no-machine"')
    .replace('ShowWindow $HWNDPARENT ${SW_HIDE}', '');
  assert.match(template('uninstaller'), /!insertmacro initMultiUser[^]*?!insertmacro customUnInit[^]*?!insertmacro customUnInstall/);
  const init = registration(template('assistedInstaller').split('!macro initMultiUser')[1].split('!macroend')[0]);
  assert.match(init, /yabRequireUninstallRegistration[^]*?GetOptions[^]*?\/allusers[^]*?\/currentuser/);
  const page = template('multiUserUi');
  assert.match(page, /AllUsers .*BM_CLICK[^]*?CurrentUser .*BM_CLICK[^]*?MUI_PAGE_FUNCTION_CUSTOM SHOW/);
  assert.match(ui, /Call un\.yabScopeShow/);
  assert.match(product, /GetFunctionAddress \$0 un\.yabScopeChanged\s+YabInstallUI::BindChoices .*\.AllUsers .*\.CurrentUser \$0/);
  // The template's default BM_CLICK precedes SHOW. Only subsequent
  // notifications enter our replacement callback. Leave reads the final radio.
  assert.match(page, /Call un\.yabScopeLeave[^]*?UAC_RunElevated[^]*?Call un\.yabScopeApplied/);
  const callback = between(product, 'Function un.yabRecordScope', 'FunctionEnd');
  const leave = between(page, 'SendMessage $MultiUser.InstallModePage.AllUsers ${BM_GETCHECK}', '!insertmacro MUI_PAGE_FUNCTION_CUSTOM LEAVE')
    .replace(/SendMessage .*\.ReturnValue\s+!endif/, 'StrCpy $radioState $radio')
    .replace('$MultiUser.InstallModePage.ReturnValue', '$radioState')
    .replace(/\$\{IfNot\} \$\{UAC_IsAdmin\}[^]*?\$\{else\}\s+(!insertmacro setInstallModePerAllUsers)\s+\$\{endif\}/, '$1')
    .replace(/!ifdef BUILD_UNINSTALLER\s+Call un\.yabScopeApplied\s+!endif/, '');
  const script = path.join(scratch, 'targets.nsi');
  const generator = path.join(scratch, 'make-fixture.exe');
  const fixture = path.join(scratch, 'targets.exe');
  const report = path.join(scratch, 'targets.txt');
  const macro = name => between(product, '!macro ' + name + '\n', '!macroend') + '!macroend';
  const header = between(product, '    Var yabKeepAppData\n', '    !ifdef YAB_UNINSTALL_SCOPE_PAGE')
    .replace('    Var yabUninstallLocation\n', '').replace('    Var yabDataDialog\n', '');
  const functions = between(product, '    Function un.yabDataChoiceChanged', '    !ifdef YAB_SAFE_DATA_REMOVAL')
    .replaceAll('$LOCALAPPDATA', '$EXEDIR\\local').replaceAll('$APPDATA', '$EXEDIR\\roaming');
  const source = String.raw`
Unicode true
SilentInstall silent
SilentUnInstall silent
RequestExecutionLevel user
Name "Offline target fixture"
OutFile "${generator}"
!addplugindir "${plugins}"
!include FileFunc.nsh
!include LogicLib.nsh
!include nsDialogs.nsh
!include "${templates}\include\StdUtils.nsh"
!define INSTALL_MODE_PER_ALL_USERS_REQUIRED
!define BUILD_UNINSTALLER
!define APP_FILENAME "YAB"
Var admin
Var inner
Var radio
Var radioState
Var trace
Var caseId
Var marker
Var reading
Var flow
!define UAC_IsAdmin '$admin == 1'
!define UAC_IsInnerInstance '$inner == 1'
!define UAC_SYNCREGISTERS 1
!define isForAllUsers '0 = 1'
!define isForCurrentUser '0 = 1'
!macro _isUpdated _a _b _t _f
  @{StdUtils.TestParameter} $R9 "updated"
  StrCmp "$R9" "true" "@{_t}" "@{_f}"
!macroend
!define isUpdated '"" isUpdated ""'
!macro yabPolicyTrace EVENT
  FileWriteUTF16LE $trace "stage=@{EVENT}$\r$\n"
  !if "@{EVENT}" == "parsed"
    FileWriteUTF16LE $trace "request=$yabRequestedScope|$installMode|$INSTDIR$\r$\n"
    FileWriteUTF16LE $trace "registered=$yabRegisteredUser|$yabRegisteredMachine$\r$\n"
  !endif
!macroend
!macro UAC_RunElevated
  FileWriteUTF16LE $trace "elevation$\r$\n"
  FileClose $trace
  SetErrorLevel 5
!macroend
!macro UAC_AsUser_Call TYPE NAME FLAGS
  FileWriteUTF16LE $trace "forward=$1|$0$\r$\n"
  Call @{NAME}
!macroend
!macro yabRemoveDataDirectory DIRECTORY
  FileWriteUTF16LE $trace "path=@{DIRECTORY}$\r$\n"
!macroend
!macro yabRemoveDataMarkers
  FileWriteUTF16LE $trace "cleanup=$installMode|$INSTDIR$\r$\n"
!macroend
!macro yabUnregisteredUninstallNotice
  SetErrorLevel 6
  Quit
!macroend
; The headless policy fixture has no page. Live delivery, lost
; notifications and ticket reuse are tested by the navigation preview.
!macro yabClaimKeepCheckbox
  StrCpy $1 0
  StrCmp $0 42 0 +2
    StrCpy $1 1
!macroend
!macro yabReadKeepCheckbox
  @{if} $reading != "failed"
    StrCpy $yabDataReading $reading
  @{endif}
!macroend
!macro yabReadDataOwner DIRECTORY OWNER HANDLE
  StrCpy @{OWNER} ""
!macroend
!macro yabReadProcessSid
  StrCpy $0 "fixture"
!macroend
LangString yabCannotDeleteOnUpdate 1033 "update"
LangString yabDeleteRequiresSilent 1033 "invalid"
${multi}
${header}
${functions}
${macro('yabRequireUninstallRegistration')}
${macro('customUnInit').replace('Call un.yabInitTheme', '')}
${macro('customUnInstall')}
!macro initMultiUser
${init}
!macroend
Var yabScopeMode
Var yabScopeRetry
Function un.yabScopeChanged
  Pop $1
  StrCpy $yabScopeMode CurrentUser
  @{if} $radio == 1
    StrCpy $yabScopeMode all
  @{endif}
  Call un.yabRecordScope
FunctionEnd
${callback}
FunctionEnd
Function un.onInit
  FileOpen $trace "$EXEDIR\targets.txt" w
  ReadEnvStr $caseId YAB_FIX_CASE
  FileWriteUTF16LE $trace "case=$caseId$\r$\n"
  ReadEnvStr $inner YAB_FIX_INNER
  ReadEnvStr $admin YAB_FIX_ADMIN
  ReadEnvStr $flow YAB_FIX_FLOW
  FileWriteUTF16LE $trace "entry=$INSTDIR$\r$\n"
  !insertmacro initMultiUser
  FileWriteUTF16LE $trace "selected=$installMode|$INSTDIR$\r$\n"
  !insertmacro customUnInit
  @{if} $flow == "late-dir"
    StrCpy $INSTDIR "$EXEDIR\changed"
  @{elseIf} $flow == "late-mode"
    StrCpy $installMode "all"
  @{elseIf} $flow != ""
    StrCpy $yabKeepAppDataCheckbox 42
    StrCpy $reading 0
    Push 42
    Call un.yabDataChoiceChanged
    @{if} $flow == "missed"
      StrCpy $reading 1
    @{elseIf} $flow == "invalid"
      StrCpy $reading "failed"
    @{endif}
    Call un.yabDataBack
    StrCpy $radio 0
    @{if} $installMode == "all"
      StrCpy $radio 1
    @{endif}
    @{if} $flow == "round"
    @{orIf} $flow == "again"
    @{orIf} $flow == "switch"
      IntOp $radio $radio ^ 1
      Push 7
      Call un.yabScopeChanged
      FileWriteUTF16LE $trace "changed=$installMode|$yabKeepAppData$\r$\n"
      @{if} $flow != "switch"
        IntOp $radio $radio ^ 1
      @{endif}
    @{endif}
    Push 8
    Call un.yabScopeChanged
    FileWriteUTF16LE $trace "final=$installMode|$yabKeepAppData$\r$\n"
    ${leave}
    @{if} $flow == "directory"
      StrCpy $INSTDIR "$EXEDIR\changed"
    @{endif}
    Call un.yabPrepareDataChoice
    FileWriteUTF16LE $trace "reopen=$installMode|$INSTDIR|$yabKeepAppData$\r$\n"
    StrCpy $reading $yabKeepAppData
    @{if} $flow == "again"
      StrCpy $reading 0
      Push 42
      Call un.yabDataChoiceChanged
    @{endif}
    Call un.yabDataLeave
  @{endif}
FunctionEnd
Section
  WriteUninstaller "${fixture}"
SectionEnd
Section Uninstall
  FileOpen $marker "$EXEDIR\$caseId.guard" w
  FileWrite $marker "section"
  FileClose $marker
  !insertmacro customUnInstall
  FileClose $trace
SectionEnd
`.replaceAll('@{', '${');
  assert.doesNotMatch(source, /^\s*(ReadRegStr|WriteReg\w+|Delete|DeleteReg\w*|RMDir|Exec\w*|CreateDirectory|MessageBox|ShowWindow|SHGetKnownFolderPath|SendMessage)\b/im);
  assert.doesNotMatch(source, /SHGetKnownFolderPath|UAC::|user32::/i);
  fs.writeFileSync(script, source);
  const opts = { windowsHide: true, timeout: 30000, encoding: 'utf8' };
  for (const [exe, args] of [[compiler, ['/WX', '/V2', '/INPUTCHARSET', 'UTF8', script]], [generator, ['/S']]]) {
    const r = spawnSync(exe, args, opts);
    assert.ifError(r.error);
    assert.equal(r.status, 0, r.stdout + r.stderr);
  }

  const current = path.join(scratch, 'personal app');
  const machine = path.join(scratch, 'machine app');
  const remove = '--delete-app-data';
  const rows = [];
  function scenario(name, args, mode, authorize, options = {}) {
    const directory = mode === 'all' ? machine : current;
    const entry = options.entry || directory;
    const id = randomUUID();
    const guard = path.join(scratch, id + '.guard');
    fs.writeFileSync(guard, id, { flag: 'wx' });
    fs.writeFileSync(report, '');
    const command = options.prefix ? [options.prefix, '/S', args] : ['/S', args];
    const result = spawnSync(fixture, [...command, '_?=' + entry], {
      ...opts, windowsVerbatimArguments: true, argv0: '"' + fixture + '"',
      env: { ...process.env, YAB_FIX_CASE: id, YAB_FIX_ADMIN: options.outer ? '0' : '1', YAB_FIX_INNER: options.inner ? '1' : '0',
        YAB_FIX_HKCU: options.user ?? current, YAB_FIX_SECOND_USER: options.second ?? options.user ?? current,
        YAB_FIX_HKLM: options.system ?? machine, YAB_FIX_FLOW: options.flow || '' },
    });
    assert.ifError(result.error);
    const lines = fs.readFileSync(report, 'utf16le').trim().split(/\r?\n/);
    const values = key => lines.filter(x => x.startsWith(key + '=')).map(x => x.slice(key.length + 1));
    const paths = authorize ? [path.join(directory, 'config'), path.join(directory, 'data'),
      path.join(scratch, 'local/YAB', mode === 'all' ? 'all-users' : 'current-user'),
      path.join(scratch, 'roaming/yab-desktop')] : [];
    const selected = mode + '|' + (options.selected || directory);
    const scope = args.replaceAll('"', '').split(/\s+/).filter(v => ['/allusers', '/currentuser'].includes(v)).at(-1);
    const requested = scope === '/allusers' ? 'all' : scope ? 'CurrentUser' : '';
    const stages = options.outer ? ['parsed'] : ['before-theme', 'before-policy', 'parsed'];
    if (options.reject) stages.push(args.includes('--updated') ? 'reject-update' : 'reject-invalid');
    else if (!options.outer) stages.push('after-policy');
    const expected = { selected: options.outer ? [] : [selected],
      request: [requested + '|' + selected], registered: [(options.user ?? current) + '|' + (options.system ?? machine)],
      stages, elevation: options.outer && !options.reject ? 1 : 0,
      paths, callbacks: authorize ? [mode + '|' + directory] : [], forward: authorize && options.inner ? [mode + '|' + directory] : [],
      status: options.reject ? 2 : options.outer ? 5 : 0 };
    const actual = { selected: values('selected'), request: values('request'), registered: values('registered'),
      stages: values('stage'), elevation: lines.filter(x => x === 'elevation').length,
      paths: values('path'), callbacks: values('cleanup'),
      forward: values('forward'), status: result.status };
    const sentinel = fs.readFileSync(guard, 'utf8');
    const ok = values('case')[0] === id && result.pid > 0 && !result.signal && !result.stderr
      && sentinel === (options.reject || options.outer ? id : 'section')
      && values('entry')[0] === entry && JSON.stringify(actual) === JSON.stringify(expected)
      && (!options.reopen || values('reopen')[0]?.endsWith('|' + options.reopen))
      && values('changed').every(value => value.endsWith('|1'));
    rows.push({ id, sentinel, name, args, command, entry, options, expected, actual, lines, ok,
      pid: result.pid, stderr: result.stderr, signal: result.signal });
  }
  const reject = { reject: true };
  for (const [mode, flag, other, opposite] of [
    ['CurrentUser', '/currentuser', { system: '' }, '/allusers'],
    ['all', '/allusers', { user: '' }, '/currentuser'],
  ]) {
    const args = flag + ' ' + remove;
    for (const [kind, marker] of [
      ['quoted', '"_?=fake"'], ['joined', '_"?"=fake'], ['split', '"_"?="fake target"'],
      ['duplicate', '_?=fake'], ['same directory', '"_?=' + (mode === 'all' ? machine : current) + '"'],
    ]) {
      for (const conflict of ['/KEEP_APP_DATA', '--keep-app-data', remove, '']) {
        scenario('fake marker ' + kind, [args, marker, conflict].join(' '), mode, false, reject);
        scenario('single fake ' + kind, [args, marker, conflict].join(' '), mode, false, { ...other, ...reject });
      }
    }
    scenario('marker before cleanup', flag + ' "_?=bad" ' + remove, mode, false, reject);
    scenario('unterminated quote', args + ' "', mode, false, reject);
    scenario('single automatic', remove, mode, true, other);
    scenario('single explicit', args, mode, true, other);
    scenario('dual explicit', args, mode, true);
    scenario('default retention', flag, mode, false);
    scenario('real update', '/KEEP_APP_DATA ' + flag + ' --keep-shortcuts --updated', mode, false);
    scenario('upgrade conflict', args + ' --updated', mode, false, reject);
    scenario('keep conflict', '/KEEP_APP_DATA ' + args, mode, false, reject);
    scenario('scope conflict', args + ' ' + opposite, 'CurrentUser', false, reject);
    scenario('wrong entry', args, mode, false, { ...reject, entry: mode === 'all' ? current : machine });
    scenario('late change', args, mode, false, { flow: 'late-dir' });
    for (const flow of ['same', 'round', 'switch', 'again', 'missed', 'invalid', 'directory']) {
      scenario('page ' + flow, flag, mode, ['same', 'again'].includes(flow), { flow, reopen: flow === 'same' ? '0' : '1' });
    }
    scenario('page update', flag + ' --updated', mode, false, { flow: 'again' });
  }
  scenario('automatic dual default', remove, 'CurrentUser', true);
  scenario('machine quoted ignored', '"/allusers" ' + remove, 'CurrentUser', false, reject);
  scenario('personal quoted ignored', '"/currentuser" ' + remove, 'all', false, { ...reject, user: '' });
  scenario('machine quoted single', '"/allusers" ' + remove, 'all', true, { user: '' });
  scenario('personal quoted default', '"/currentuser" ' + remove, 'CurrentUser', true);
  scenario('late mode', remove, 'CurrentUser', false, { flow: 'late-mode' });
  scenario('older boundary case', '/allusers "--delete-app-data" --keep-shortcuts', 'all', true);
  scenario('outer elevation', '/allusers ' + remove, 'all', false, { outer: true });
  const prefix = '/UAC:10AF /NCRC';
  scenario('outer fake', '/allusers ' + remove + ' "_?=fake" /KEEP_APP_DATA', 'all', false, { outer: true, reject: true });
  scenario('inner fake', '/allusers ' + remove + ' "_?=fake" /KEEP_APP_DATA', 'all', false, { inner: true, prefix, reject: true });
  scenario('elevated forward', '/allusers ' + remove, 'all', true, { inner: true, prefix });
  scenario('spoofed forward', '/allusers ' + remove, 'all', false, { ...reject, prefix });
  scenario('malformed prefix', '/allusers ' + remove, 'all', false, { ...reject, inner: true, prefix: '/UAC:10X /NCRC' });
  scenario('machine upgrade', '/KEEP_APP_DATA /allusers --updated', 'all', false, { inner: true, prefix });
  scenario('same folder twice', remove, 'CurrentUser', false, { ...reject, system: current });
  scenario('registration changed', remove, 'CurrentUser', false, {
    ...reject, entry: machine, second: machine, selected: machine, system: '' });
  scenario('dual default wrong directory', remove, 'CurrentUser', false, { ...reject, entry: machine });
  scenario('no registration', remove, 'CurrentUser', false, {
    ...reject, user: '', system: '', selected: path.join(scratch, 'no-user/YAB') });
  scenario('wrong forward scope', '/currentuser ' + remove, 'CurrentUser', false, { ...reject, inner: true, prefix });
  scenario('duplicate', '/currentuser /currentuser ' + remove, 'CurrentUser', false, reject);
  scenario('bad suffix', '/allusers=false ' + remove, 'all', false, reject);
  scenario('negative cleanup', '/allusers --delete-app-data=false', 'all', false);
  scenario('absent personal', '/currentuser ' + remove, 'CurrentUser', false, {
    ...reject, user: '', selected: path.join(scratch, 'no-user/YAB') });
  scenario('absent machine', '/allusers ' + remove, 'all', false, {
    ...reject, system: '', selected: path.join(scratch, 'no-machine/YAB') });
  scenario('legacy update', '/KEEP_APP_DATA /currentuser --updated', 'CurrentUser', false, {
    user: '', system: '', selected: path.join(scratch, 'no-user/YAB') });
  fs.writeFileSync(path.join(scratch, 'targets.json'), JSON.stringify(rows, null, 2));
  const failed = rows.filter(r => !r.ok).map(r => r.name + ' ' + r.args);
  assert.equal(failed.length, 0, JSON.stringify(failed));
};
