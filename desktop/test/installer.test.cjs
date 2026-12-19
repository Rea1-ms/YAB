'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs/promises');
const path = require('path');
const { execFile, spawn, spawnSync } = require('child_process');
const { extractionWithProgress, installerTemplateRoot, prepareInstallerProgress, uninstallerWithTheme } = require('../installer-progress.cjs');
const { desktopLocations } = require('../runtime.cjs');
const { runPolicy, verifyPolicy } = require('./uninstall-policy.cjs');
const { checkCancel, checkThreadSample, checkWarning, validFrame, runPreview } = require('./native-preview.cjs');
const newTestDirectory = require('./output.cjs').testDirectories([
  '*.bmp', '*-pixels.json', '*-pixels.json.attempts.json', 'displays.json', 'folder-*.json', 'metrics.txt', 'path-result.txt',
  'result.txt', 'result-*.txt', 'navigation.txt', 'navigation-*.txt', 'shield-*.raw', 'finish.txt', 'extraction.txt', 'palette-*.txt', 'targets.json', 'policy-*.jsonl',
]);

async function nsisCompiler() {
  const cache = path.resolve(__dirname, '../build/cache/electron-builder');
  for (const version of await fs.readdir(cache).catch(() => [])) {
    if (!version.startsWith('nsis-') || version.startsWith('nsis-resources-')) continue;
    for (const folder of await fs.readdir(path.join(cache, version))) {
      const executable = path.join(cache, version, folder, 'makensis.exe');
      if (await fs.stat(executable).then(info => info.isFile()).catch(() => false)) return executable;
    }
  }
  return null;
}

function execute(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: 'utf8', windowsHide: true, timeout: 30000, ...options });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  return result.stdout;
}

function currentAccountSid() {
  return execute('whoami.exe', ['/user', '/fo', 'csv', '/nh']).trim().split('"').at(-2);
}

function denyDirectoryWrites(directory, sid) {
  // Deny new files and folders on this directory only. Inherited data grants
  // and files in the rest of the workspace are unaffected.
  execute('icacls.exe', [directory, '/deny', `*${sid}:(WD,AD)`, '/Q']);
}

test('fresh installs check directory permissions and machine installs keep data writable for their owner', {
  skip: process.platform !== 'win32',
}, async t => {
  const compiler = await nsisCompiler();
  if (!compiler) return t.skip('Build the desktop installer once to populate the NSIS cache.');
  const scratch = await newTestDirectory('install-data-permissions-');
  const source = path.join(scratch, 'permissions.nsi');
  const installer = path.join(scratch, 'permissions.exe');
  const installRoot = path.join(scratch, 'installation');
  const sid = currentAccountSid();
  const env = { ...process.env, YAB_TEST_ORIGINAL_SID: sid, YAB_TEST_INNER_INSTALLER: '1' };
  await fs.writeFile(source, String.raw`
Unicode true
!include LogicLib.nsh
!define UAC_IsInnerInstance '$inner == "1"'
!define UAC_SYNCREGISTERS 1
!macro UAC_AsUser_Call TYPE NAME FLAGS
  ReadEnvStr $0 "YAB_TEST_ORIGINAL_SID"
!macroend
!include "${path.resolve(__dirname, '../installer-pages.nsh')}"
!include "${path.resolve(__dirname, '../installer-data.nsh')}"
Name "YAB isolated data permissions"
OutFile "${installer}"
InstallDir "${installRoot}"
RequestExecutionLevel user
Var inner
Var installMode
LangString yabDirectoryNotWritable 1033 "Cannot write to $INSTDIR"
Function yabInitTheme
FunctionEnd
Section
  ReadEnvStr $inner "YAB_TEST_INNER_INSTALLER"
  ReadEnvStr $installMode "YAB_TEST_MODE"
  ReadEnvStr $0 "YAB_TEST_INSTALL_DIR"
  StrCmp $0 "" +2
    StrCpy $INSTDIR $0
  !insertmacro yabRequireWritableInstallDirectory
  !insertmacro yabPrepareInstallData
SectionEnd
`);
  const owner = path.join(installRoot, '.yab-data-owner');
  execute(compiler, ['/WX', '/V2', '/INPUTCHARSET', 'UTF8', source]);
  const personal = path.join(scratch, '自定义目录', 'YAB');
  execute(installer, ['/S'], { env: { ...env, YAB_TEST_MODE: 'CurrentUser', YAB_TEST_INSTALL_DIR: personal } });
  assert.ok((await fs.stat(personal)).isDirectory());
  await assert.rejects(fs.access(path.join(personal, '.yab-data-owner')), { code: 'ENOENT' });
  const protectedParent = path.join(scratch, 'protected parent');
  await fs.mkdir(protectedParent);
  denyDirectoryWrites(protectedParent, sid);
  for (const destination of [protectedParent, path.join(protectedParent, 'YAB')]) {
    assert.throws(() => execute(installer, ['/S'], { env: { ...env, YAB_TEST_MODE: 'CurrentUser', YAB_TEST_INSTALL_DIR: destination } }),
      { actual: 2, expected: 0 }, destination);
  }
  assert.deepEqual(await fs.readdir(protectedParent), []);
  const machineEnv = { ...env, YAB_TEST_MODE: 'all' };
  execute(installer, ['/S'], { env: machineEnv });
  assert.equal(await fs.readFile(owner, 'utf16le'), sid);
  for (const name of ['config', 'data']) {
    const target = path.join(installRoot, name);
    const access = execute('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', [
      '$acl = [System.IO.Directory]::GetAccessControl($env:YAB_TEST_ACL_TARGET)',
      '$acl.AreAccessRulesProtected',
      '$acl.GetAccessRules($true, $false, [System.Security.Principal.SecurityIdentifier]) | ForEach-Object { "$($_.IdentityReference.Value) $($_.FileSystemRights)" }',
    ].join('\n')], { env: { ...env, YAB_TEST_ACL_TARGET: target } });
    assert.match(access, /^True\r?$/m);
    assert.ok(access.split(/\r?\n/).some(rule => rule.startsWith(sid + ' ') && rule.includes('Modify')), access);
    await fs.writeFile(path.join(target, 'retained.txt'), 'keep');
  }
  const otherSid = 'S-1-5-21-1-2-3-1234';
  execute(installer, ['/S'], { env: { ...machineEnv, YAB_TEST_ORIGINAL_SID: otherSid } });
  assert.equal(await fs.readFile(owner, 'utf16le'), sid);
  assert.equal(await fs.readFile(path.join(installRoot, 'data/retained.txt'), 'utf8'), 'keep');
  denyDirectoryWrites(installRoot, sid);
  await assert.rejects(fs.writeFile(path.join(installRoot, 'program.txt'), 'denied'),
    error => ['EACCES', 'EPERM'].includes(error.code));
  const local = path.join(scratch, 'Local');
  const locations = { installRoot, appData: path.join(scratch, 'Roaming'), localAppData: local,
    bundled: true, installed: true, env: {} };
  const ownerPaths = desktopLocations({ ...locations, readSid: () => sid });
  const otherPaths = desktopLocations({ ...locations, readSid: () => otherSid });
  assert.equal(ownerPaths.configRoot, path.join(installRoot, 'config'));
  assert.equal(ownerPaths.userData, path.join(installRoot, 'data'));
  assert.equal(otherPaths.configRoot, path.join(local, 'YAB/all-users/config'));
  assert.equal(otherPaths.userData, path.join(local, 'YAB/all-users/data'));
});

test('compiled multi-user initialization binds cleanup to the requested registration and directory', {
  skip: process.platform !== 'win32',
}, async t => {
  const compiler = await nsisCompiler();
  if (!compiler) return t.skip('Build the desktop installer once to populate the NSIS cache.');
  const scratch = await newTestDirectory('uninstall-targets-');
  require('./uninstall-targets.cjs')(path.resolve(__dirname, '..'), compiler, scratch);
  t.diagnostic(`Mock registrations and cleanup paths: ${scratch}`);
});

test('uninstall rejection requires this process to reach the expected policy branch', () => {
  const scenario = { reject: 'reject-update' };
  const stages = ['init', 'before-theme', 'before-policy', 'parsed', 'reject-update'].map(stage => 'case:' + stage);
  const row = { id: 'case', pid: 42, status: 2, stages, result: 'case', children: 'case', cleanup: 'case' };
  verifyPolicy(row, scenario);
  for (const bad of [
    { stages: [] }, { stages: stages.slice(0, -1) }, { stages: stages.map(s => s.replace('case:', 'old:')) },
    { stages: [...stages, 'case:cleanup'] }, { stages: [...stages, 'case:forward'] },
    { result: 'old' }, { children: '' }, { cleanup: '' }, { status: 1 }, { pid: 0 }, { error: 'timeout' },
    { stderr: 'unexpected failure' }, { signal: 'SIGTERM' },
  ]) assert.throws(() => verifyPolicy({ ...row, ...bad }, scenario));
  assert.throws(() => verifyPolicy(row, { reject: 'reject-invalid' }));
});

test('compiled uninstall policy preserves data by default and during upgrades', {
  skip: process.platform !== 'win32',
}, async t => {
  const compiler = await nsisCompiler();
  if (!compiler) return t.skip('Build the desktop installer once to populate the NSIS cache.');
  const scratch = await newTestDirectory('uninstall-policy-');
  const installDir = path.join(scratch, 'test-install');
  const machineDir = path.join(scratch, 'test-machine');
  const otherDir = path.join(scratch, 'test-other-account');
  const sid = currentAccountSid();
  for (const [folder, owner] of [[machineDir, sid], [otherDir, 'S-1-5-21-1-2-3-1234']]) {
    await fs.mkdir(path.join(folder, 'config'), { recursive: true });
    await fs.writeFile(path.join(folder, '.yab-data-owner'), owner, 'utf16le');
    await fs.writeFile(path.join(folder, 'config/retained.txt'), 'keep');
    denyDirectoryWrites(folder, sid);
  }
  for (const mode of [0, 1]) {
    const theme = mode === 0 ? 'dark' : 'light';
    const installer = path.join(scratch, `create-test-uninstaller-${theme}.exe`);
    const uninstaller = path.join(scratch, `test-uninstaller-${theme}.exe`);
    const source = path.join(scratch, `policy-${theme}.nsi`);
    // Compile and execute the real callbacks, replacing only filesystem removal
    // with a log writer. No installation, registry changes or deletion occurs.
    await fs.writeFile(source, String.raw`
Unicode true
!include MUI2.nsh
!include LogicLib.nsh
!include FileFunc.nsh
!define BUILD_UNINSTALLER
!define APP_FILENAME "YAB"
!define MUI_ICON "${path.resolve(__dirname, '../assets/installer.ico')}"
!define MUI_UNICON "${path.resolve(__dirname, '../assets/installer.ico')}"
!define MUI_UNWELCOMEFINISHPAGE_BITMAP "${path.resolve(__dirname, '../assets/installer-sidebar.bmp')}"
!macro yabReadThemePreference OUTPUT
  ClearErrors
  StrCpy @{OUTPUT} ${mode}
!macroend
Var installMode
Var testUpdated
Var testLog
Var testEmptyBusy
Var testEmptyAttempts
Var testInner
Var testReading
Var testCase
Var testTrace
!macro yabPolicyTrace EVENT
  FileOpen $testTrace "$EXEDIR\$testCase\trace.txt" a
  FileSeek $testTrace 0 END
  FileWrite $testTrace "$testCase:@{EVENT}$\r$\n"
  FileClose $testTrace
!macroend
; The headless policy fixture has no page. Live delivery, lost
; notifications and ticket reuse are tested by the navigation preview.
!macro yabClaimKeepCheckbox
  StrCpy $1 0
  StrCmp $0 42 0 +2
    StrCpy $1 1
!macroend
!macro yabReadKeepCheckbox
  @{if} $testReading != "failed"
    StrCpy $yabDataReading $testReading
  @{endif}
!macroend
!macro yabRemoveDataMarkers
  ; Never remove files in this preview.
  !insertmacro yabPolicyTrace cleanup
!macroend
!define UAC_IsInnerInstance '$testInner == 1'
!define UAC_SYNCREGISTERS 1
!macro UAC_AsUser_GetGlobalVar OUTPUT
  StrCpy @{OUTPUT} 0
!macroend
!macro UAC_AsUser_Call TYPE NAME FLAGS
  !insertmacro yabPolicyTrace forward
  FileWrite $testLog "as-launching-account$\r$\n"
  Call @{NAME}
!macroend
!macro _isUpdated _a _b _t _f
  StrCmp $testUpdated "1" "@{_t}" "@{_f}"
!macroend
!define isUpdated '"" isUpdated ""'
!macro yabRemoveDataDirectory DIRECTORY
  FileWrite $testLog "@{DIRECTORY}$\r$\n"
!macroend
!macro yabRemoveEmptyInstallDirectory
  FileOpen $R9 "$EXEDIR\$testCase\empty-cleanup.txt" a
  FileSeek $R9 0 END
  FileWrite $R9 "$INSTDIR|$OUTDIR$\r$\n"
  FileClose $R9
  IntOp $testEmptyAttempts $testEmptyAttempts + 1
  @{if} $testEmptyBusy == "1"
    SetErrors
  @{elseIf} $testEmptyBusy == "once"
  @{andIf} $testEmptyAttempts == 1
    SetErrors
  @{endif}
!macroend
!macro yabRemoveEmptyProgramDirectories
  FileOpen $R9 "$EXEDIR\$testCase\child-cleanup.txt" a
  FileSeek $R9 0 END
  FileWrite $R9 "$INSTDIR\resources\backend\app|$OUTDIR$\r$\n"
  FileClose $R9
!macroend
!include "${path.resolve(__dirname, '../installer.nsh')}"
Name "YAB uninstall policy test"
OutFile "${installer}"
RequestExecutionLevel user
InstallDir "${installDir}"
!insertmacro customUnWelcomePage
; The builder's multi-user page initializes MUI with an installer prefix even
; when defining an uninstall callback. Exercise that same mismatch here.
!insertmacro MUI_PAGE_INIT
Function un.testMultiUserTheme
  !insertmacro MUI_PAGE_FUNCTION_CUSTOM SHOW
FunctionEnd
UninstPage custom un.testMultiUserTheme
!insertmacro yabUninstallDataPage
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE English
!insertmacro MUI_LANGUAGE SimpChinese
!insertmacro MUI_LANGUAGE TradChinese
!insertmacro customHeader
Function un.onInit
  ReadEnvStr $testCase "YAB_PREVIEW_CASE"
  !insertmacro yabPolicyTrace init
  StrCpy $LANGUAGE @{LANG_SIMPCHINESE}
  ReadEnvStr $installMode "YAB_PREVIEW_MODE"
  ReadEnvStr $testInner "YAB_PREVIEW_INNER"
  StrCpy $yabEntryDir $INSTDIR
  @{if} $installMode == "all"
    StrCpy $yabRegisteredMachine $INSTDIR
  @{else}
    StrCpy $yabRegisteredUser $INSTDIR
  @{endif}
  StrCpy $testUpdated "0"
  StrCpy $testEmptyAttempts 0
  ReadEnvStr $testEmptyBusy "YAB_PREVIEW_EMPTY_BUSY"
  @{GetParameters} $R0
  @{GetOptions} $R0 "--updated" $R1
  @{ifNot} @{Errors}
    StrCpy $testUpdated "1"
  @{endif}
  !insertmacro customUnInit
  ReadEnvStr $LANGUAGE "YAB_PREVIEW_LANGUAGE"
  ReadEnvStr $testReading "YAB_PREVIEW_READING"
  @{GetParameters} $R0
  @{GetOptions} $R0 "--uncheck" $R1
  @{ifNot} @{Errors}
    StrCpy $yabKeepAppDataCheckbox 42
    StrCpy $testReading 0
    Push 42
    Call un.yabDataChoiceChanged
    ReadEnvStr $testReading "YAB_PREVIEW_READING"
    StrCpy $R4 $testReading 7
    @{if} $R4 == "target-"
      StrCpy $R5 $testReading
      StrCpy $testReading 0
      Call un.yabDataBack
      @{if} $R5 == "target-dir"
        StrCpy $INSTDIR "$INSTDIR-changed"
      @{elseIf} $R5 != "target-same"
        @{if} $installMode == "all"
          StrCpy $installMode "current"
        @{else}
          StrCpy $installMode "all"
        @{endif}
      @{endif}
      Call un.yabPrepareDataChoice
      StrCpy $testReading $yabKeepAppData
      @{if} $R5 == "target-round"
        Call un.yabDataBack
        ReadEnvStr $installMode "YAB_PREVIEW_MODE"
        Call un.yabPrepareDataChoice
        StrCpy $testReading $yabKeepAppData
      @{elseIf} $R5 == "target-again"
        StrCpy $testReading 0
        Push 42
        Call un.yabDataChoiceChanged
      @{endif}
      Call un.yabDataLeave
      ; Restore the fixture before the mock cleanup checks the bound target.
      ReadEnvStr $installMode "YAB_PREVIEW_MODE"
      @{if} $R5 == "target-dir"
        StrCpy $INSTDIR $INSTDIR -8
      @{endif}
    @{elseIf} $testReading == "back"
      StrCpy $testReading 0
      Call un.yabDataBack
    @{elseIf} $testReading == "stale"
      ; A prior unchecked notification without a successful Leave.
    @{elseIf} $testReading == "changed"
      StrCpy $testReading 0
      Call un.yabDataLeave
      StrCpy $yabDeleteScope "other"
    @{else}
      Call un.yabDataLeave
    @{endif}
  @{endif}
  !insertmacro yabPolicyTrace initialized
FunctionEnd
Section
  WriteUninstaller "${uninstaller}"
SectionEnd
Section Uninstall
  !insertmacro yabPolicyTrace section
  FileOpen $testLog "$EXEDIR\$testCase\child-cleanup.txt" w
  FileClose $testLog
  FileOpen $testLog "$EXEDIR\$testCase\empty-cleanup.txt" w
  FileClose $testLog
  FileOpen $testLog "$EXEDIR\$testCase\result.txt" w
  FileWrite $testLog "state=$yabKeepAppData$\r$\n"
  !insertmacro customUnInstall
  FileClose $testLog
  !insertmacro yabPolicyTrace done
SectionEnd
`.replaceAll('@{', '${'));
    execute(compiler, ['/WX', '/V2', '/INPUTCHARSET', 'UTF8', source]);
    execute(installer, ['/S']);
    const cases = [
      { name: 'default', args: [], state: 1, remove: false },
      { name: 'unchecked', args: ['--uncheck'], state: 0, remove: true },
      { name: 'explicit silent cleanup', args: ['--delete-app-data'], state: 0, remove: true },
      { name: 'upgrade', args: ['--updated'], state: 1, remove: false },
      { name: 'upgrade after uncheck', args: ['--updated', '--uncheck'], state: 0, remove: false },
      { name: 'nonempty or busy folder', args: [], state: 1, remove: false, busy: true },
      { name: 'child directory released on retry', args: [], state: 1, remove: false, transient: true },
      { name: 'machine keeps data by default', args: [], state: 1, folder: machineDir },
      { name: 'machine owner clears their data', args: ['--uncheck'], state: 0, remove: true, folder: machineDir },
      { name: 'other machine user clears only their own data', args: ['--uncheck'], state: 0, remove: true, folder: otherDir },
      { name: 'machine update keeps data', args: ['--updated', '--uncheck'], state: 0, folder: machineDir },
      ...['--delete-app-data=false', '--delete-app-data=0', '--delete-app-data-extra',
        '--delete-app-dat', '--delete-app-data false', '--note=--delete-app-data'].map(arg =>
        ({ name: arg, args: [arg], state: 1, remove: false })),
      ...[undefined, machineDir].flatMap(folder =>
        ['target-dir', 'target-switch', 'target-round', 'target-same', 'target-again'].map(reading => ({
          name: reading, args: ['--uncheck'], folder, reading,
          state: ['target-same', 'target-again'].includes(reading) ? 0 : 1, remove: reading === 'target-same',
        }))),
      ...['2052', '1028', '1033'].flatMap(language => [undefined, machineDir].flatMap(folder =>
        ['1', '2', 'failed', 'back', 'stale', 'changed', '0'].map(reading => ({
          name: [language, folder || 'personal', reading].join(' '), args: ['--uncheck'], reading,
          language, folder, state: ['1', '2', 'failed'].includes(reading) ? 1 : 0, remove: reading === '0',
        })))),
    ];
    for (const scenario of cases) {
      const directory = scenario.folder || installDir;
      const evidence = await runPolicy(uninstaller, ['/S', ...scenario.args], directory, scenario);
      const lines = evidence.result.split(/\r?\n/);
      assert.equal(lines[0], `state=${scenario.state}`, scenario.name);
      assert.deepEqual(lines.slice(1), scenario.remove ? [
        ...(scenario.folder ? ['as-launching-account'] : []),
        ...(directory === otherDir ? [] : ['config', 'data'].map(name => path.join(directory, name))),
        path.join(process.env.LOCALAPPDATA, 'YAB', scenario.folder ? 'all-users' : 'current-user'),
        path.join(process.env.APPDATA, 'yab-desktop'),
      ] : [], scenario.name);
      const { cleanup, children } = evidence;
      if (scenario.args.includes('--updated')) {
        assert.equal(cleanup, '', 'Updates must leave the installation directory available.');
        assert.equal(children, '', 'Updates must also skip the final child-directory cleanup.');
      } else {
        const attempts = cleanup.split(/\r?\n/);
        assert.equal(attempts.length, scenario.busy ? 3 : scenario.transient ? 2 : 1, 'Empty-directory cleanup has bounded retries.');
        assert.ok(attempts.every(line => line.toLowerCase() === `${directory}|${process.env.TEMP}`.toLowerCase()),
          'Final cleanup runs outside the installation directory.');
        assert.deepEqual(children.split(/\r?\n/).map(line => line.toLowerCase()),
          attempts.map(() => `${path.join(directory, 'resources/backend/app')}|${process.env.TEMP}`.toLowerCase()),
          'Each final retry includes child directories, not just the installation root.');
      }
    }
    for (const args of [
      ['/S', '--delete-app-data', '--keep-app-data'], ['/S', '--delete-app-data', '--delete-app-data'],
      ['/S', '--delete-app-data', '/allusers', '/currentuser'], ['/S', '--delete-app-data', '--updated'],
      ['/S', '--updated', '--delete-app-data'], ['--delete-app-data'],
    ]) {
      await runPolicy(uninstaller, args, installDir, {
        reject: args.includes('--updated') ? 'reject-update' : 'reject-invalid',
      });
    }
  }
  for (const folder of [machineDir, otherDir]) {
    assert.equal(await fs.readFile(path.join(folder, 'config/retained.txt'), 'utf8'), 'keep');
  }
  t.diagnostic(`Uninstaller previews (no deletion): ${scratch}`);
});

test('generated uninstall cleanup includes the icon and retries only packaged empty directories deepest first', {
  skip: process.platform !== 'win32',
}, async t => {
  const compiler = await nsisCompiler();
  if (!compiler) return t.skip('Build the desktop installer once to populate the NSIS cache.');
  const scratch = await newTestDirectory('uninstall-files-');
  const backend = path.join(scratch, 'backend');
  const appOutDir = path.join(scratch, 'application');
  const release = path.join(scratch, 'release');
  const installDir = path.join(scratch, 'test-install');
  await fs.mkdir(path.join(backend, 'toolkit'), { recursive: true });
  await fs.mkdir(path.join(backend, 'app/server'), { recursive: true });
  await fs.mkdir(path.join(appOutDir, 'resources/backend/app/core'), { recursive: true });
  await fs.mkdir(path.join(appOutDir, 'resources/backend/app/$literal'), { recursive: true });
  await fs.mkdir(path.join(appOutDir, 'resources/backend/toolkit'), { recursive: true });
  const linkedContent = path.join(scratch, 'linked-content');
  await fs.mkdir(path.join(linkedContent, 'must-not-traverse'), { recursive: true });
  await fs.symlink(linkedContent, path.join(appOutDir, 'resources/backend/app/user-link'), 'junction');
  await fs.writeFile(path.join(backend, 'toolkit/uv.exe'), 'fixture, not an executable');
  await fs.writeFile(path.join(backend, 'bundle.json'), '{"format":2}');
  await fs.writeFile(path.join(backend, 'app/server/__main__.py'), '# fixture\n');
  await fs.writeFile(path.join(appOutDir, 'YAB.exe'), 'fixture, not an executable');
  execute(process.execPath, ['-e', `
    (async () => {
      const fs = require('node:fs/promises');
      const path = require('node:path');
      const { createRequire } = require('node:module');
      const fromBuilder = createRequire(createRequire(require.resolve('electron-builder')).resolve('app-builder-lib'));
      const asar = fromBuilder('@electron/asar');
      const config = require(process.argv[1]);
      const input = path.join(process.argv[2], '..', 'asar-input');
      await fs.mkdir(input, { recursive: true });
      for (const name of ['main.js', 'preload.js', 'updater.cjs', 'update-config.cjs']) {
        await fs.copyFile(path.join(path.dirname(process.argv[1]), name), path.join(input, name));
      }
      const dependency = path.join(input, 'node_modules/electron-updater/out');
      await fs.mkdir(dependency, { recursive: true });
      await fs.copyFile(require.resolve('electron-updater'), path.join(dependency, 'main.js'));
      await asar.createPackage(input, path.join(process.argv[2], 'resources/app.asar'));
      config.afterPack({ appOutDir: process.argv[2] });
    })().catch(error => { console.error(error); process.exitCode = 1; });`,
    path.resolve(__dirname, '../electron-builder.cjs'), appOutDir], {
    env: { ...process.env, BAAS_BACKEND_DIR: backend, BAAS_RELEASE_DIR: release },
  });
  const generated = await fs.readFile(path.join(release, 'installer-generated.nsh'), 'utf8');
  // Execute the actual generated cleanup macro with deletion replaced by logs.
  // The upgrade branch is inactive, so no file is moved or removed.
  const cleanup = generated.slice(generated.indexOf('!macro yabRestoreAndAbort'))
    .replace(/^(\s*)(Delete|RMDir(?: \/r)?) "([^"]+)"\r?$/gm,
      (_, indent, operation, target) => `${indent}FileWrite $testLog "${operation}|${target}$\\r$\\n"`);
  for (const withIcon of [true, false]) {
    const name = withIcon ? 'with-icon' : 'without-icon';
    const installer = path.join(scratch, `create-${name}.exe`);
    const uninstaller = path.join(scratch, `uninstall-${name}.exe`);
    const source = path.join(scratch, `${name}.nsi`);
    await fs.writeFile(source, String.raw`
Unicode true
!include LogicLib.nsh
!define isUpdated '0 = 1'
!define UNINSTALL_FILENAME "Uninstall YAB.exe"
${withIcon ? '!define UNINSTALLER_ICON "fixture.ico"' : ''}
Var testLog
${cleanup}
Name "YAB generated uninstall cleanup test"
OutFile "${installer}"
RequestExecutionLevel user
InstallDir "${installDir}"
Function un.atomicRMDir
  Pop $R0
  Push 0
FunctionEnd
Function un.restoreFiles
  Pop $R0
  Push 0
FunctionEnd
Section
  WriteUninstaller "${uninstaller}"
SectionEnd
Section Uninstall
  FileOpen $testLog "$EXEDIR\files-${name}.txt" w
  !insertmacro customRemoveFiles
  FileWrite $testLog "final-empty-directories$\r$\n"
  !insertmacro yabRemoveEmptyProgramDirectories
  FileClose $testLog
SectionEnd
`);
    execute(compiler, ['/WX', '/V2', '/INPUTCHARSET', 'UTF8', source]);
    execute(installer, ['/S']);
    execute(uninstaller, ['/S', `_?=${installDir}`]);
    const lines = (await fs.readFile(path.join(scratch, `files-${name}.txt`), 'utf8')).trim().split(/\r?\n/);
    const split = lines.indexOf('final-empty-directories');
    const initial = lines.slice(0, split);
    assert.equal(initial.at(-1), `RMDir|${installDir}`, 'Remove the root nonrecursively after its contents.');
    assert.deepEqual(initial.sort(), [
      `Delete|${path.join(installDir, 'YAB.exe')}`,
      `RMDir /r|${path.join(installDir, 'resources')}`,
      ...(withIcon ? [`Delete|${path.join(installDir, 'uninstallerIcon.ico')}`] : []),
      `Delete|${path.join(installDir, 'Uninstall YAB.exe')}`,
      `RMDir|${installDir}`,
    ].sort(), 'Only packaged files and installer-owned files are removed.');
    const final = lines.slice(split + 1);
    const relativeDirectories = ['resources/backend/app/$literal', 'resources/backend/app/core',
      'resources/backend/app', 'resources/backend/toolkit', 'resources/backend', 'resources'];
    assert.deepEqual(final.slice().sort(), relativeDirectories.map(directory => `RMDir|${path.join(installDir, directory)}`).sort());
    for (const directory of relativeDirectories) {
      const parent = path.dirname(directory);
      if (parent === '.') continue;
      assert.ok(final.indexOf(`RMDir|${path.join(installDir, directory)}`) < final.indexOf(`RMDir|${path.join(installDir, parent)}`),
        'Children are removed before parents.');
    }
    assert.ok(final.every(line => !line.includes('/r') && !line.includes('config') && !line.includes('user-link')),
      'Final retry is nonrecursive and never follows directory links or includes config.');
  }
  t.diagnostic(`Generated uninstall cleanup previews (no deletion): ${scratch}`);
});

test('compiled installer previews use an explicit final path without repeated application folders', {
  skip: process.platform !== 'win32',
}, async t => {
  const compiler = await nsisCompiler();
  if (!compiler) return t.skip('Build the desktop installer once to populate the NSIS cache.');
  const scratch = await newTestDirectory('installer-preview-');
  const existing = path.join(scratch, 'existing-custom-folder');
  await fs.mkdir(existing);
  await fs.writeFile(path.join(existing, 'YAB.exe'), 'fixture, not an executable');
  const manualPaths = [
    ['', null], ['folder', null], ['C:', null], ['C:folder', null],
    ['\\folder', null], ['C:\\', null], ['1:\\folder', null], ['C:/folder', null],
    ['C:\\foo*bar', null], ['\\\\server', null], ['\\\\server\\', null],
    ['\\\\\\share', null], ['\\\\server\\\\folder', null],
    ['C:\\测试 path', 'C:\\测试 path'], ['C:\\folder\\', 'C:\\folder'],
    ['\\\\server\\share', '\\\\server\\share'], ['\\\\server\\share\\', '\\\\server\\share'],
    ['\\\\server\\share\\folder', '\\\\server\\share\\folder'],
    ['\\\\?\\C:\\folder', '\\\\?\\C:\\folder'],
    ['\\\\?\\UNC\\server\\share\\folder', '\\\\?\\UNC\\server\\share\\folder'],
  ];
  for (const mode of [0, 1]) {
    const executable = path.join(scratch, mode === 0 ? 'preview-dark.exe' : 'preview-light.exe');
    const source = path.join(scratch, `preview-${mode}.nsi`);
    await fs.writeFile(source, String.raw`
Unicode true
!include MUI2.nsh
!include LogicLib.nsh
!include FileFunc.nsh
!define APP_FILENAME "YAB"
!define MUI_ICON "${path.resolve(__dirname, '../assets/installer.ico')}"
!define MUI_WELCOMEFINISHPAGE_BITMAP "${path.resolve(__dirname, '../assets/installer-sidebar.bmp')}"
!define isUpdated '0 = 1'
!macro skipPageIfUpdated
!macroend
!macro yabReadThemePreference OUTPUT
  ClearErrors
  StrCpy @{OUTPUT} ${mode}
!macroend
!include "${path.resolve(__dirname, '../installer.nsh')}"
Name "YAB 安装界面预览"
OutFile "${executable}"
RequestExecutionLevel user
InstallDir "${scratch}\preview-target"
!insertmacro customWelcomePage
!insertmacro MUI_PAGE_LICENSE "${path.resolve(__dirname, '../../LICENSE')}"
; Match electron-builder's multi-user page controls without elevation or
; registry writes, so visual checks cover selected and unselected radio text.
Page custom previewInstallMode
!insertmacro customPageAfterChangeDir
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_LANGUAGE SimpChinese
!insertmacro MUI_LANGUAGE TradChinese
!insertmacro MUI_LANGUAGE English
!insertmacro customHeader
Function previewInstallMode
  !insertmacro MUI_HEADER_TEXT "选择安装选项" "应该为谁安装此应用程序？"
  nsDialogs::Create 1018
  Pop $0
  @{NSD_CreateLabel} 0u 0u 300u 20u "选择安装范围："
  Pop $0
  @{NSD_CreateRadioButton} 10u 30u 280u 20u "为使用这台电脑的任何人安装（所有用户）"
  Pop $0
  @{NSD_CreateRadioButton} 10u 50u 280u 20u "仅为我安装（当前用户）"
  Pop $0
  @{NSD_Check} $0
  Call yabApplyTheme
  nsDialogs::Show
FunctionEnd
Function .onInit
  StrCpy $LANGUAGE @{LANG_SIMPCHINESE}
  !insertmacro customInit
  ReadEnvStr $R1 "YAB_PREVIEW_SELECTED"
  @{if} $R1 != ""
    StrCpy $INSTDIR $R1
  @{endif}
FunctionEnd
Section
  ; Preview only: no installation, registry changes or removal.
  ReadEnvStr $R1 "YAB_PREVIEW_CHECK_INPUT"
  @{if} $R1 == 1
    FileOpen $2 "$EXEDIR\input-results.txt" w
    ${manualPaths.map(([input]) => String.raw`
      StrCpy $INSTDIR "C:\original"
      StrCpy $0 "${input}"
      Call yabSetDirectoryFromInput
      FileWriteUTF16LE $2 "$1|$INSTDIR$\r$\n"`).join('\n')}
    FileClose $2
    Return
  @{endif}
  ; Silent runs exercise normalization; interactive runs preserve exactly the
  ; directory shown by the real page, including manually entered locations.
  @{if} @{Silent}
    Call yabFinalizeDirectory
    Call yabFinalizeDirectory
  @{endif}
  FileOpen $0 "$EXEDIR\path-result.txt" w
  FileWriteUTF16LE $0 "$INSTDIR"
  FileClose $0
SectionEnd
`.replaceAll('@{', '${'));
    execute(compiler, ['/WX', '/V2', '/INPUTCHARSET', 'UTF8', source]);
    execute(executable, ['/S'], { env: { ...process.env, YAB_PREVIEW_CHECK_INPUT: '1' } });
    const inputResults = await fs.readFile(path.join(scratch, 'input-results.txt'), 'utf16le');
    assert.deepEqual(inputResults.split('\r\n').slice(0, -1),
      manualPaths.map(([, target]) => target === null ? '0|C:\\original' : `1|${target}`));
    for (const [selected, expected] of [
      [path.join(scratch, 'parent'), path.join(scratch, 'parent/YAB')],
      [path.join(scratch, 'parent/YAB'), path.join(scratch, 'parent/YAB')],
      [path.join(scratch, 'parent/YAB') + '\\', path.join(scratch, 'parent/YAB')],
      [path.join(scratch, 'parent/yab'), path.join(scratch, 'parent/yab')],
      [path.join(scratch, 'parent/yab-desktop'), path.join(scratch, 'parent/yab-desktop')],
      [path.join(scratch, '测试 path'), path.join(scratch, '测试 path/YAB')],
      [existing, existing],
      [path.parse(scratch).root, path.join(path.parse(scratch).root, 'YAB')],
    ]) {
      execute(executable, ['/S'], { env: { ...process.env, YAB_PREVIEW_SELECTED: selected } });
      assert.equal(await fs.readFile(path.join(scratch, 'path-result.txt'), 'utf16le'), expected, selected);
    }
  }
  t.diagnostic(`Preview executables: ${scratch}`);
});

test('real MUI fonts and sidebar rendering work from 100% through 400%', {
  skip: process.platform !== 'win32',
}, async t => {
  const compiler = await nsisCompiler();
  if (!compiler) return t.skip('Build the desktop installer once to populate the NSIS cache.');
  const scratch = await newTestDirectory('installer-dpi-');
  const executable = path.join(scratch, 'render-check.exe');
  const source = path.join(scratch, 'render-check.nsi');
  const sizes = [[164, 314], [246, 471], [328, 628], [492, 942], [656, 1256]];
  await fs.writeFile(source, String.raw`
Unicode true
!include MUI2.nsh
!include LogicLib.nsh
!define APP_FILENAME "YAB"
!define isUpdated '0 = 1'
!macro skipPageIfUpdated
!macroend
!define MUI_WELCOMEFINISHPAGE_BITMAP "${path.resolve(__dirname, '../assets/installer-sidebar.bmp')}"
!include "${path.resolve(__dirname, '../installer.nsh')}"
Name "YAB render check"
OutFile "${executable}"
RequestExecutionLevel user
!define MUI_PAGE_CUSTOMFUNCTION_SHOW checkRendering
!insertmacro MUI_PAGE_FINISH
!insertmacro customPageAfterChangeDir
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_LANGUAGE SimpChinese
!insertmacro MUI_LANGUAGE TradChinese
!insertmacro MUI_LANGUAGE English
!insertmacro customHeader
Function .onInit
  ReadEnvStr $LANGUAGE "YAB_PREVIEW_LANGUAGE"
  !insertmacro customInit
FunctionEnd
Function checkRendering
  FileOpen $R5 "$EXEDIR\metrics.txt" w
  FileWriteUTF16LE $R5 "language-font=$(^Font)$\r$\n"
  System::Call 'user32::GetDpiForWindow(p $HWNDPARENT) i.r0'
  FileWriteUTF16LE $R5 "dpi=$0$\r$\n"
  SendMessage $mui.FinishPage.Title @{WM_GETFONT} 0 0 $0
  System::Call 'user32::GetDC(p $mui.FinishPage.Title) p.r1'
  System::Call 'gdi32::SelectObject(p r1, p r0) p.r3'
  System::Call 'gdi32::GetTextFaceW(p r1, i @{NSIS_MAX_STRLEN}, w.r2)'
  FileWriteUTF16LE $R5 "title-font=$2$\r$\n"
  System::Call 'gdi32::SelectObject(p r1, p r3)'
  System::Call 'user32::ReleaseDC(p $mui.FinishPage.Title, p r1)'
  System::Alloc 24
  Pop $R6
  ${sizes.map(([width, height]) => String.raw`
  @{NSD_CreateBitmap} 0 0 ${width} ${height} ""
  Pop $R7
  !insertmacro MUI_INTERNAL_FULLWINDOW_LOADWIZARDIMAGE "" $R7 "$PLUGINSDIR\modern-wizard.bmp" $R8
  System::Call 'gdi32::GetObjectW(p R8, i 24, p R6) i.r0'
  System::Call '*$R6(i, i.r1, i.r2)'
  FileWriteUTF16LE $R5 "bitmap=$0,$1,$2$\r$\n"
  ; Resize this same live control repeatedly. Its original image remains
  ; owned by MUI, while the plugin replaces and releases only its own images.
  System::Call 'kernel32::GetCurrentProcess() p.r0'
  System::Call 'user32::GetGuiResources(p r0, i 0) i.R9'
  IntCmp $R9 0 0 0 +3
    SetErrorLevel 19
    Quit
  ${[...sizes, ...sizes.slice().reverse()].map(([nextWidth, nextHeight]) => String.raw`
  System::Call 'user32::SetWindowPos(p R7, p 0, i 0, i 0, i ${nextWidth}, i ${nextHeight}, i 0x16)'
  SendMessage $R7 @{STM_GETIMAGE} @{IMAGE_BITMAP} 0 $0
  System::Call 'gdi32::GetObjectW(p r0, i 24, p R6) i.r0'
  System::Call '*$R6(i, i.r1, i.r2)'
  FileWriteUTF16LE $R5 "resize=$0,$1,$2$\r$\n"
`).join('')}
  System::Call 'kernel32::GetCurrentProcess() p.r0'
  System::Call 'user32::GetGuiResources(p r0, i 0) i.r0'
  IntCmp $0 0 0 0 +3
    SetErrorLevel 19
    Quit
  IntOp $0 $0 - $R9
  FileWriteUTF16LE $R5 "gdi-growth=$0$\r$\n"
  System::Call 'gdi32::GetObjectW(p R8, i 24, p R6) i.r0'
  FileWriteUTF16LE $R5 "original-valid=$0$\r$\n"
  SendMessage $R7 @{STM_SETIMAGE} @{IMAGE_BITMAP} 0
  @{NSD_FreeImage} $R8
  System::Call 'user32::DestroyWindow(p R7)'
`).join('')}
  System::Free $R6
  FileClose $R5
  Quit
FunctionEnd
Section
SectionEnd
`.replaceAll('@{', '${'));
  execute(compiler, ['/WX', '/V2', '/INPUTCHARSET', 'UTF8', source]);
  for (const language of [2052, 1028, 1033]) {
    const font = 'Microsoft YaHei UI';
    execute(executable, [], { env: { ...process.env, YAB_PREVIEW_LANGUAGE: String(language) } });
    const lines = (await fs.readFile(path.join(scratch, 'metrics.txt'), 'utf16le')).trim().split(/\r?\n/);
    assert.equal(lines[0], `language-font=${font}`);
    assert.match(lines[1], /^dpi=\d+$/);
    assert.equal(lines[2], `title-font=${font}`, 'MUI titles must use the configured outline font.');
    assert.deepEqual(lines.filter(line => line.startsWith('bitmap=')), sizes.map(([width, height]) => `bitmap=24,${width},${height}`),
      'Render an actual bitmap at each target size, rather than a scaled stock image.');
    assert.deepEqual(lines.filter(line => line.startsWith('resize=')), sizes.flatMap(() =>
      [...sizes, ...sizes.slice().reverse()].map(([width, height]) => `resize=24,${width},${height}`)),
    'Each resize must render from the original artwork, including when shrinking again.');
    assert.ok(lines.filter(line => line.startsWith('gdi-growth=')).every(line => Number(line.split('=')[1]) <= 1),
      'Repeated resizing owns at most one replacement bitmap.');
    assert.ok(lines.filter(line => line.startsWith('original-valid=')).every(line => line === 'original-valid=24'),
      'Leave MUI ownership of the initial image intact.');
    t.diagnostic(`${language}: ${lines.slice(0, 3).join(', ')}`);
  }
});

test('native checkbox notifications paint the new glyph and retain click and keyboard state', {
  skip: process.platform !== 'win32',
}, async t => {
  const compiler = await nsisCompiler();
  if (!compiler) return t.skip('Build the desktop installer once to populate the NSIS cache.');
  const scratch = await newTestDirectory('checkbox-render-');
  for (const mode of [0, 1]) {
    const executable = path.join(scratch, `checkbox-${mode}.exe`);
    const source = path.join(scratch, `checkbox-${mode}.nsi`);
    await fs.writeFile(source, String.raw`
Unicode true
!include MUI2.nsh
!include LogicLib.nsh
!define APP_FILENAME "YAB"
!define isUpdated '0 = 1'
!macro skipPageIfUpdated
!macroend
!macro yabReadThemePreference OUTPUT
  ClearErrors
  StrCpy @{OUTPUT} ${mode}
!macroend
!include "${path.resolve(__dirname, '../installer.nsh')}"
Name "YAB checkbox rendering test"
OutFile "${executable}"
RequestExecutionLevel user
XPStyle on
Var checkbox
Var tick
Var resultLog
!macro testCheckboxPixel NAME POINT
  System::Call 'user32::RedrawWindow(p $checkbox, p 0, p 0, i 0x185)'
  System::Call 'user32::GetDpiForWindow(p $checkbox) i.r0'
  System::Call 'kernel32::MulDiv(i @{POINT}, i r0, i 96) i.r1'
  System::Call 'kernel32::MulDiv(i 16, i r0, i 96) i.r2'
  System::Call 'user32::GetClientRect(p $checkbox, @r3)'
  System::Call '*$3(i, i, i.r5, i.r4)'
  System::Call 'user32::GetDC(p $checkbox) p.r0'
  System::Call 'gdi32::CreateCompatibleDC(p r0) p.R0'
  System::Call 'gdi32::CreateCompatibleBitmap(p r0, i r5, i r4) p.R1'
  System::Call 'gdi32::SelectObject(p R0, p R1) p.R2'
  SendMessage $checkbox 0x318 $R0 4 ; WM_PRINTCLIENT, PRF_CLIENT
  IntOp $4 $4 - $2
  IntOp $4 $4 / 2
  IntOp $4 $4 + $1
  System::Call 'gdi32::GetPixel(p R0, i r1, i r4) i.r2'
  FileWrite $resultLog "@{NAME}=$2$\r$\n"
  System::Call 'gdi32::SelectObject(p R0, p R2)'
  System::Call 'gdi32::DeleteObject(p R1)'
  System::Call 'gdi32::DeleteDC(p R0)'
  System::Call 'user32::ReleaseDC(p $checkbox, p r0)'
!macroend
Page custom testPage
!insertmacro customPageAfterChangeDir
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_LANGUAGE English
!insertmacro MUI_LANGUAGE SimpChinese
!insertmacro MUI_LANGUAGE TradChinese
!insertmacro customHeader
!insertmacro yabCheckboxFunctions ""
Function .onInit
  !insertmacro customInit
  StrCpy $yabSidebarBitmap 0
  StrCpy $tick 0
FunctionEnd
Function testPage
  nsDialogs::Create 1018
  Pop $0
  @{NSD_CreateCheckbox} 0 12u 100% 16u "Keep application data"
  Pop $checkbox
  Call yabApplyTheme
  !insertmacro yabStyleCheckbox $checkbox ""
  @{NSD_CreateTimer} testState 100
  nsDialogs::Show
FunctionEnd
Function testState
  IntOp $tick $tick + 1
  @{if} $tick = 1
    FileOpen $resultLog "$EXEDIR\checkbox-${mode}.txt" w
    @{NSD_Check} $checkbox
    System::Call 'user32::RedrawWindow(p $checkbox, p 0, p 0, i 0x185)'
    @{NSD_GetState} $checkbox $0
    FileWrite $resultLog "checked=$0$\r$\n"
    !insertmacro testCheckboxPixel pixel 4
    SendMessage $checkbox @{BM_SETSTATE} 1 0
    !insertmacro testCheckboxPixel pressed 4
    SendMessage $checkbox @{BM_SETSTATE} 0 0
    EnableWindow $checkbox 0
    !insertmacro testCheckboxPixel disabled 4
    EnableWindow $checkbox 1
    SendMessage $checkbox @{BM_CLICK} 0 0
    @{NSD_GetState} $checkbox $0
    FileWrite $resultLog "clicked=$0$\r$\n"
    !insertmacro testCheckboxPixel unchecked 4
    System::Call 'user32::GetSysColor(i 15) i.r0'
    FileWrite $resultLog "system-background=$0$\r$\n"
    System::Call 'user32::SetFocus(p $checkbox)'
    SendMessage $checkbox @{WM_KEYDOWN} 32 0
    SendMessage $checkbox @{WM_KEYUP} 32 0
    @{NSD_GetState} $checkbox $0
    FileWrite $resultLog "keyboard=$0$\r$\n"
    SendMessage $checkbox @{BM_SETSTYLE} 6 1 ; BS_AUTO3STATE
    SendMessage $checkbox @{BM_SETCHECK} 2 0
    @{NSD_GetState} $checkbox $0
    FileWrite $resultLog "indeterminate=$0$\r$\n"
    !insertmacro testCheckboxPixel indeterminate-pixel 8
  @{else}
    FileClose $resultLog
    System::Call 'kernel32::ExitProcess(i 0)'
  @{endif}
FunctionEnd
Section
SectionEnd
`.replaceAll('@{', '${'));
    execute(compiler, ['/WX', '/V2', '/INPUTCHARSET', 'UTF8', source]);
    execute(executable, []);
    const result = (await fs.readFile(path.join(scratch, `checkbox-${mode}.txt`), 'utf8')).trim().split(/\r?\n/);
    const readings = Object.fromEntries(result.map(line => line.split('=').map((value, i) => i ? Number(value) : value)));
    const accent = mode === 0 ? 0xFFCD60 : 0xD47800;
    assert.equal(readings.checked, 1);
    assert.equal(readings.pixel, accent, 'The real control must use the blue Microsoft glyph.');
    assert.equal(readings.pressed, mode === 0 ? 0xD7AA48 : 0x9E5600);
    assert.equal(readings.disabled, mode === 0 ? 0x646464 : 0xA0A0A0);
    assert.equal(readings.clicked, 0);
    assert.equal(readings.unchecked, mode === 0 ? 0x202020 : readings['system-background'],
      'The unchecked glyph must leave its interior transparent.');
    assert.equal(readings.keyboard, 1);
    assert.equal(readings.indeterminate, 2);
    assert.equal(readings['indeterminate-pixel'], accent, 'The half-selected state must use its own glyph.');
  }
});

test('license paragraphs, branding and elevated resume use the real page callbacks', {
  skip: process.platform !== 'win32',
}, async t => {
  const compiler = await nsisCompiler();
  if (!compiler) return t.skip('Build the desktop installer once to populate the NSIS cache.');
  const scratch = await newTestDirectory('license-layout-');
  const executable = path.join(scratch, 'license-check.exe');
  const source = path.join(scratch, 'license-check.nsi');
  await fs.writeFile(source, String.raw`
Unicode true
!include "${path.join(__dirname, 'preview-navigation.nsh')}"
!include MUI2.nsh
!include LogicLib.nsh
!define APP_FILENAME "YAB"
!define isUpdated '0 = 1'
Var testInner
Var testAccepted
Var report
!define UAC_IsInnerInstance '$testInner = 1'
!macro UAC_AsUser_GetGlobalVar OUTPUT
  StrCpy @{OUTPUT} $testAccepted
!macroend
!macro skipPageIfUpdated
!macroend
!macro yabReadThemePreference OUTPUT
  ClearErrors
  StrCpy @{OUTPUT} 0
!macroend
!include "${path.resolve(__dirname, '../installer.nsh')}"
Name "YAB license layout test"
BrandingText "YAB 1.4.3"
OutFile "${executable}"
RequestExecutionLevel user
!define MUI_PAGE_CUSTOMFUNCTION_SHOW inspectLicense
!insertmacro MUI_PAGE_LICENSE "${path.resolve(__dirname, '../../LICENSE')}"
Page custom afterLicense
!insertmacro customPageAfterChangeDir
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_LANGUAGE SimpChinese
!insertmacro MUI_LANGUAGE TradChinese
!insertmacro MUI_LANGUAGE English
!insertmacro customHeader
Function .onInit
  StrCpy $LANGUAGE @{LANG_SIMPCHINESE}
  ReadEnvStr $testInner "YAB_PREVIEW_INNER"
  ReadEnvStr $testAccepted "YAB_PREVIEW_ACCEPTED"
  FileOpen $report "$EXEDIR\layout.txt" w
  !insertmacro customInit
  StrCpy $yabSidebarBitmap 0
FunctionEnd
Function inspectLicense
  Call yabApplyTheme
  System::Alloc 156
  Pop $R0
  System::Call '*$R0(i 156)'
  SendMessage $mui.LicensePage.LicenseText @{EM_SETSEL} 0 0
  SendMessage $mui.LicensePage.LicenseText 0x43D 0 $R0 ; EM_GETPARAFORMAT
  System::Call '*$R0(i, i, i, i, i, i, &i2.r0)'
  FileWriteUTF16LE $report "title=$0$\r$\n"
  SendMessage $mui.LicensePage.LicenseText @{EM_LINEINDEX} 1 0 $0
  SendMessage $mui.LicensePage.LicenseText @{EM_SETSEL} $0 $0
  SendMessage $mui.LicensePage.LicenseText 0x43D 0 $R0
  System::Call '*$R0(i, i, i, i, i, i, &i2.r0)'
  FileWriteUTF16LE $report "version=$0$\r$\n"
  SendMessage $mui.LicensePage.LicenseText @{EM_LINEINDEX} 2 0 $0
  SendMessage $mui.LicensePage.LicenseText @{EM_SETSEL} $0 $0
  SendMessage $mui.LicensePage.LicenseText 0x43D 0 $R0
  System::Call '*$R0(i, i, i, i, i, i, &i2.r0)'
  FileWriteUTF16LE $report "body=$0$\r$\n"
  System::Free $R0
  GetDlgItem $0 $HWNDPARENT 1028
  System::Call 'user32::GetWindowLongW(p r0, i -16) i.r0'
  IntOp $0 $0 & @{WS_VISIBLE}
  FileWriteUTF16LE $report "branding-shadow=$0$\r$\n"
  GetDlgItem $0 $HWNDPARENT 1256
  SendMessage $0 @{WM_GETFONT} 0 0 $R0
  SendMessage $HWNDPARENT @{WM_GETFONT} 0 0 $R1
  IntCmp $R0 $R1 0 +3 +3
  FileWriteUTF16LE $report "branding-font=dialog$\r$\n"
  Goto +2
  FileWriteUTF16LE $report "branding-font=mismatch$\r$\n"
  System::Call 'user32::GetWindowTextW(p $mui.LicensePage.LicenseText, w.r1, i @{NSIS_MAX_STRLEN})'
  FileWriteUTF16LE $report "content=$1$\r$\n"
  SendMessage $mui.LicensePage.LicenseText @{EM_SETSEL} 0 0
  !insertmacro previewNavigate 1
FunctionEnd
Function afterLicense
  FileWriteUTF16LE $report "after-license$\r$\n"
  FileClose $report
  Quit
FunctionEnd
Section
SectionEnd
`.replaceAll('@{', '${'));
  execute(compiler, ['/WX', '/V2', '/INPUTCHARSET', 'UTF8', source]);
  execute(executable, [], { env: { ...process.env, YAB_PREVIEW_INNER: '0' } });
  const normal = await fs.readFile(path.join(scratch, 'layout.txt'), 'utf16le');
  assert.match(normal, /^title=3\r?\nversion=3\r?\nbody=1\r?\nbranding-shadow=0\r?\nbranding-font=dialog/);
  assert.match(normal, /content=GNU GENERAL PUBLIC LICENSE\r?\nVersion 3, 29 June 2007/);
  assert.match(normal, /Copyright \(C\) 2007 Free Software Foundation, Inc\./);
  assert.match(normal, /after-license/);
  execute(executable, [], { env: { ...process.env, YAB_PREVIEW_INNER: '1', YAB_PREVIEW_ACCEPTED: '1' } });
  assert.equal((await fs.readFile(path.join(scratch, 'layout.txt'), 'utf16le')).trim(), 'after-license',
    'A resumed UAC inner instance must proceed directly, without requesting license acceptance again.');
  execute(executable, [], { env: { ...process.env, YAB_PREVIEW_INNER: '1', YAB_PREVIEW_ACCEPTED: '0' } });
  assert.match(await fs.readFile(path.join(scratch, 'layout.txt'), 'utf16le'), /^title=3\r?\n/,
    'Elevation before acceptance must still display the license.');
});

test('welcome and license pages survive Back navigation after elevated resume', {
  skip: process.platform !== 'win32',
}, async t => {
  const compiler = await nsisCompiler();
  if (!compiler) return t.skip('Build the desktop installer once to populate the NSIS cache.');
  const scratch = await newTestDirectory('installer-navigation-');
  const executable = path.join(scratch, 'navigation-check.exe');
  const source = path.join(scratch, 'navigation-check.nsi');
  await fs.writeFile(source, String.raw`
Unicode true
!include "${path.join(__dirname, 'preview-navigation.nsh')}"
!include MUI2.nsh
!include LogicLib.nsh
!define APP_FILENAME "YAB"
!define isUpdated '0 = 1'
!define UAC_IsInnerInstance '$testInner = 1'
!define MUI_WELCOMEFINISHPAGE_BITMAP "${path.resolve(__dirname, '../assets/installer-sidebar.bmp')}"
Var testInner
Var testAccepted
Var testBack
Var testBackToWelcome
Var report
!macro UAC_AsUser_GetGlobalVar OUTPUT
  StrCpy @{OUTPUT} $testAccepted
!macroend
!macro skipPageIfUpdated
!macroend
!include "${path.resolve(__dirname, '../installer.nsh')}"
Name "YAB page navigation test"
OutFile "${executable}"
RequestExecutionLevel user
!define MUI_PAGE_CUSTOMFUNCTION_SHOW inspectWelcome
!insertmacro customWelcomePage
!define MUI_PAGE_CUSTOMFUNCTION_SHOW inspectLicense
!insertmacro MUI_PAGE_LICENSE "${path.resolve(__dirname, '../../LICENSE')}"
Page custom afterLicense
!insertmacro customPageAfterChangeDir
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_LANGUAGE SimpChinese
!insertmacro MUI_LANGUAGE TradChinese
!insertmacro MUI_LANGUAGE English
!insertmacro customHeader
Function .onInit
  StrCpy $LANGUAGE @{LANG_SIMPCHINESE}
  ReadEnvStr $testInner "YAB_PREVIEW_INNER"
  ReadEnvStr $testAccepted "YAB_PREVIEW_ACCEPTED"
  FileOpen $report "$EXEDIR\navigation.txt" w
  !insertmacro customInit
FunctionEnd
Function inspectWelcome
  FileWrite $report "welcome$\r$\n"
  !insertmacro previewNavigate 1
FunctionEnd
Function inspectLicense
  FileWrite $report "license$\r$\n"
  @{if} $testBack == "1"
  @{andIf} $testBackToWelcome != "1"
    StrCpy $testBackToWelcome "1"
    !insertmacro previewNavigate 3
  @{else}
    !insertmacro previewNavigate 1
  @{endif}
FunctionEnd
Function afterLicense
  FileWrite $report "after-license$\r$\n"
  @{if} $testBack == "1"
    FileClose $report
    SetErrorLevel 0
    Quit
  @{endif}
  StrCpy $testBack "1"
  nsDialogs::Create 1018
  Pop $0
  !insertmacro previewNavigate 3
  nsDialogs::Show
FunctionEnd
Section
SectionEnd
`.replaceAll('@{', '${'));
  execute(compiler, ['/WX', '/V2', '/INPUTCHARSET', 'UTF8', source]);
  for (const [inner, accepted, expected] of [
    ['0', '0', ['welcome', 'license', 'after-license', 'license', 'welcome', 'license', 'after-license']],
    ['1', '1', ['after-license', 'license', 'welcome', 'license', 'after-license']],
    ['1', '0', ['license', 'after-license', 'license', 'welcome', 'license', 'after-license']],
  ]) {
    execute(executable, [], { env: { ...process.env, YAB_PREVIEW_INNER: inner, YAB_PREVIEW_ACCEPTED: accepted } });
    const actual = (await fs.readFile(path.join(scratch, 'navigation.txt'), 'utf8')).trim().split(/\r?\n/);
    assert.deepEqual(actual, expected, `inner=${inner}, accepted=${accepted}`);
  }
});

test('installation status remains visible and updates when the builder suppresses details', {
  skip: process.platform !== 'win32',
}, async t => {
  const compiler = await nsisCompiler();
  if (!compiler) return t.skip('Build the desktop installer once to populate the NSIS cache.');
  const scratch = await newTestDirectory('installer-status-');
  const executable = path.join(scratch, 'status-check.exe');
  const source = path.join(scratch, 'status-check.nsi');
  await fs.writeFile(source, String.raw`
Unicode true
!include "${path.join(__dirname, 'preview-navigation.nsh')}"
!include MUI2.nsh
!include LogicLib.nsh
!define APP_FILENAME "YAB"
!define isUpdated '1 = 1'
!macro skipPageIfUpdated
!macroend
!include "${path.resolve(__dirname, '../installer.nsh')}"
Name "YAB live status test"
OutFile "${executable}"
RequestExecutionLevel user
Page custom testProgress
!insertmacro customPageAfterChangeDir
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_LANGUAGE SimpChinese
!insertmacro MUI_LANGUAGE TradChinese
!insertmacro MUI_LANGUAGE English
!insertmacro customHeader
Function .onInit
  StrCpy $LANGUAGE @{LANG_SIMPCHINESE}
  !insertmacro customInit
  StrCpy $yabSidebarBitmap 0
FunctionEnd
Function testProgress
  nsDialogs::Create 1018
  Pop $0
  @{NSD_CreateLabel} 0 0 100% 16u ""
  Pop $2
  System::Call 'user32::SetWindowLongW(p r2, i -12, i 1006)'
  @{NSD_CreateProgressBar} 0 20u 100% 16u ""
  Pop $1
  System::Call 'user32::SetWindowLongW(p r1, i -12, i 1004)'
  Call yabApplyTheme
  Call yabStartProgress
  SetDetailsPrint none
  FindWindow $0 "#32770" "" $HWNDPARENT
  GetDlgItem $3 $0 0x7F10
  GetDlgItem $6 $0 0x7F11
  FileOpen $4 "$EXEDIR\status.txt" w
  SendMessage $2 @{WM_SETTEXT} 0 "STR:"
  !macro recordProgress
    System::Call 'user32::GetWindowTextW(p r3, w.r5, i @{NSIS_MAX_STRLEN})'
    SendMessage $6 0x408 0 0 $7 ; PBM_GETPOS: visible total
    SendMessage $1 0x408 0 0 $8 ; raw control remains owned by NSIS/plugins
    FileWriteUTF16LE $4 "$5|$7|$8$\r$\n"
  !macroend
  YabInstallUI::Phase /NOUNLOAD "$(yabUnpacking)" 5 15
  SendMessage $1 0x406 0 1000 ; PBM_SETRANGE32
  SendMessage $1 0x402 500 0 ; PBM_SETPOS
  !insertmacro recordProgress
  SendMessage $1 0x402 1000 0
  !insertmacro recordProgress
  SendMessage $1 0x402 690 0 ; reported 100% -> 69% handoff
  !insertmacro recordProgress
  YabInstallUI::Phase /NOUNLOAD "$(yabExtracting)" 15 65
  SendMessage $1 0x406 0 100
  !insertmacro recordProgress ; changing ranges must not sample stale positions
  SendMessage $1 0x402 0 0
  !insertmacro recordProgress
  SendMessage $1 0x402 50 0 ; PBM_SETPOS
  !insertmacro recordProgress
  SendMessage $1 0x402 100 0
  !insertmacro recordProgress
  SendMessage $1 0x406 0 1000
  SendMessage $1 0x402 690 0 ; restore the installer instruction counter
  !insertmacro recordProgress
  YabInstallUI::Phase /NOUNLOAD "$(yabCopying)" 65 90
  SendMessage $1 0x402 500 0
  !insertmacro recordProgress
  SendMessage $1 0x402 1000 0
  !insertmacro recordProgress
  YabInstallUI::Phase /NOUNLOAD "$(yabCopying)" 65 90 ; copy retry
  SendMessage $1 0x402 10 0
  !insertmacro recordProgress
  YabInstallUI::Phase /NOUNLOAD "$(yabRegistering)" 90 98
  SendMessage $1 0x406 0 100
  SendMessage $1 0x402 50 0
  !insertmacro recordProgress
  SendMessage $1 0x403 25 0 ; PBM_DELTAPOS
  !insertmacro recordProgress
  SendMessage $1 0x404 25 0 ; PBM_SETSTEP
  SendMessage $1 0x405 0 0 ; PBM_STEPIT
  !insertmacro recordProgress
  StrCpy $INSTDIR "$EXEDIR\installation folder"
  CreateDirectory "$INSTDIR\resources"
  !insertmacro customInstall
  SendMessage $1 0x402 100 0
  !insertmacro recordProgress ; raw 100 must never imply successful completion
  Call .onInstSuccess
  !insertmacro recordProgress
  FileClose $4
  !insertmacro previewNavigate 1
  nsDialogs::Show
FunctionEnd
Section
  ; The actual MUI progress callback must also create its independent label.
  SetDetailsPrint none
  FindWindow $0 "#32770" "" $HWNDPARENT
  GetDlgItem $3 $0 0x7F10
  System::Call 'user32::GetWindowTextW(p r3, w.r5, i @{NSIS_MAX_STRLEN})'
  FileOpen $4 "$EXEDIR\status.txt" a
  FileSeek $4 0 END
  FileWriteUTF16LE $4 "actual-page=$5$\r$\n"
  FileClose $4
  SetErrorLevel 0
  Quit
SectionEnd
`.replaceAll('@{', '${'));
  execute(compiler, ['/WX', '/V2', '/INPUTCHARSET', 'UTF8', source]);
  execute(executable, []);
  const lines = (await fs.readFile(path.join(scratch, 'status.txt'), 'utf16le')).trim().split(/\r?\n/);
  const { installedAt } = require('../update-config.cjs');
  const installation = path.join(scratch, 'installation folder');
  assert.equal(installedAt(path.join(installation, 'YAB.exe'), path.join(installation, 'resources')), true);
  assert.equal(installedAt(path.join(scratch, 'copied/YAB.exe'), path.join(installation, 'resources')), false);
  const readings = lines.slice(0, -1).map(line => {
    const [text, visible, raw] = line.split('|');
    return { text, visible: Number(visible), raw: Number(raw) };
  });
  assert.deepEqual(readings.map(row => row.visible),
    [10, 15, 15, 15, 15, 40, 65, 65, 77, 90, 90, 94, 96, 98, 99, 100]);
  assert.deepEqual(readings.slice(0, 3).map(row => row.raw), [500, 1000, 690],
    'Do not rewrite the raw counter that NSIS and the extraction plugin still use.');
  for (const row of readings) assert.ok(row.text.endsWith(`  ${row.visible}%`), row.text);
  assert.ok(readings[5].text.startsWith('正在解压程序文件'));
  assert.ok(readings[8].text.startsWith('正在写入程序文件'));
  assert.equal(readings.at(-1).text, '安装完成  100%');
  assert.match(lines.at(-1), /^actual-page=正在准备安装…  [0-5]%$/,
    'A newly created real progress page must reset the total and retain its independent label.');
});

test('the expanded installation log uses the wizard palette', {
  skip: process.platform !== 'win32',
}, async t => {
  const compiler = await nsisCompiler();
  if (!compiler) return t.skip('Build the desktop installer once to populate the NSIS cache.');
  const scratch = await newTestDirectory('installer-log-theme-');
  const source = path.join(scratch, 'log-theme.nsi');
  const executable = path.join(scratch, 'log-theme.exe');
  for (const [theme, contrast] of [[0, 0], [1, 0], [0, 1]]) {
    await fs.writeFile(source, String.raw`
Unicode true
!include MUI2.nsh
!include LogicLib.nsh
!define APP_FILENAME "YAB"
!define isUpdated '1 = 1'
!macro skipPageIfUpdated
!macroend
!macro yabReadThemePreference OUTPUT
  ClearErrors
  StrCpy @{OUTPUT} ${theme}
!macroend
!macro yabReadHighContrast OUTPUT
  StrCpy @{OUTPUT} ${contrast}
!macroend
!include "${path.resolve(__dirname, '../installer.nsh')}"
Name "YAB log palette test"
OutFile "${executable}"
RequestExecutionLevel user
ShowInstDetails hide
!insertmacro customPageAfterChangeDir
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_LANGUAGE SimpChinese
!insertmacro customHeader
Function .onInit
  !insertmacro customInit
  StrCpy $yabSidebarBitmap 0
FunctionEnd
Section
  SetDetailsPrint listonly
  DetailPrint "YAB installation log preview"
  SetDetailsView show
  FindWindow $0 "#32770" "" $HWNDPARENT
  FindWindow $1 "SysListView32" "" $0
  System::Call 'user32::IsWindowVisible(p r1) i.r2'
  SendMessage $1 0x1000 0 0 $3 ; LVM_GETBKCOLOR
  SendMessage $1 0x1023 0 0 $4 ; LVM_GETTEXTCOLOR
  SendMessage $1 0x1025 0 0 $5 ; LVM_GETTEXTBKCOLOR
  System::Call 'user32::GetSysColor(i 5) i.r6' ; COLOR_WINDOW
  System::Call 'user32::GetSysColor(i 8) i.r7' ; COLOR_WINDOWTEXT

  ; Paint the visible list into a bitmap and sample below the first line.
  System::Call 'user32::GetClientRect(p r1, @r0)'
  System::Call '*$0(i, i, i.r8, i.r9)'
  System::Call 'user32::GetDC(p r1) p.r0'
  System::Call 'gdi32::CreateCompatibleDC(p r0) p.R0'
  System::Call 'gdi32::CreateCompatibleBitmap(p r0, i r8, i r9) p.R1'
  System::Call 'gdi32::SelectObject(p R0, p R1) p.R2'
  System::Call 'user32::PrintWindow(p r1, p R0, i 1)'
  IntOp $8 $8 - 4
  IntOp $9 $9 - 4
  System::Call 'gdi32::GetPixel(p R0, i r8, i r9) i.R3'
  System::Call 'gdi32::SelectObject(p R0, p R2)'
  System::Call 'gdi32::DeleteObject(p R1)'
  System::Call 'gdi32::DeleteDC(p R0)'
  System::Call 'user32::ReleaseDC(p r1, p r0)'
  FileOpen $0 "$EXEDIR\palette.txt" w
  FileWriteUTF16LE $0 "$2|$3|$4|$5|$6|$7|$R3"
  FileClose $0
  SetErrorLevel 0
  Quit
SectionEnd
`.replaceAll('@{', '${'));
    execute(compiler, ['/WX', '/V2', '/INPUTCHARSET', 'UTF8', source]);
    execute(executable, []);
    const [visible, background, text, textBackground, systemBackground, systemText, painted] =
      (await fs.readFile(path.join(scratch, 'palette.txt'), 'utf16le')).split('|').map(Number);
    const dark = theme === 0 && contrast === 0;
    assert.equal(visible, 1, 'The real log list must be expanded before sampling.');
    assert.equal(background, dark ? 0x202020 : systemBackground);
    assert.equal(text & 0xFFFFFF, dark ? 0xF0F0F0 : systemText);
    if (dark) assert.equal(textBackground, background);
    assert.equal(painted, background, 'The expanded log must paint its configured background.');
  }
});

// Both additions are confined to the uninstaller's LEAVE function. Restore
// only their exact bytes, including the original installer radio read.
function verifyScopeTemplate(upstream, generated) {
  const text = generated.toString('utf8');
  const radio = 'SendMessage $MultiUser.InstallModePage.AllUsers ${BM_GETCHECK} 0 0 $MultiUser.InstallModePage.ReturnValue';
  const first = '!ifdef BUILD_UNINSTALLER\n  Call un.yabScopeLeave\n!else\n  ' + radio + '\n!endif';
  const last = '!ifdef BUILD_UNINSTALLER\n  Call un.yabScopeApplied\n!endif\n';
  const start = 'Function "${UNINSTALLER_FUNCPREFIX}${LEAVE}"\n\t\t';
  const end = '!insertmacro MUI_PAGE_FUNCTION_CUSTOM LEAVE\n\tFunctionEnd';
  for (const marker of [first, last, 'Call un.yabScopeLeave', 'Call un.yabScopeApplied', radio]) {
    assert.equal(text.split(marker).length, 2, 'Missing or repeated scope instruction: ' + marker);
  }
  assert.ok(text.includes(start + first + '\n\n\t\t${if} $MultiUser.InstallModePage.ReturnValue = ${BST_CHECKED}'));
  assert.ok(text.includes('!insertmacro setInstallModePerUser\n\t\t${endif}\n\n\t\t' + last + end));
  const body = text.slice(text.indexOf(first), text.indexOf(last));
  const elevate = body.indexOf('!insertmacro UAC_RunElevated');
  assert.ok(elevate > 0 && body.indexOf('!insertmacro setInstallModePerAllUsers') > elevate);
  assert.deepEqual(Buffer.from(text.replace(first, radio).replace(last, '')), upstream);
}

test('only two uninstaller guards may change the upstream scope page', async () => {
  const scratch = await newTestDirectory('scope-template-');
  const name = 'multiUserUi.nsh';
  const upstream = await fs.readFile(path.join(installerTemplateRoot(), name));
  const generated = await fs.readFile(path.join(prepareInstallerProgress(scratch), name));
  verifyScopeTemplate(upstream, generated);
  const text = generated.toString('utf8');
  const before = 'Call un.yabScopeLeave';
  const after = 'Call un.yabScopeApplied';
  const mutations = [
    text.replace(before, ''), text.replace(after, ''),
    text.replace(before, before + '\n' + before), text.replace(after, after + '\n' + after),
    text.replace(before, 'TEMP').replace(after, before).replace('TEMP', after),
    text.replace('!ifdef BUILD_UNINSTALLER\n  ' + before, '!ifndef BUILD_UNINSTALLER\n  ' + before),
    text.replace('!ifdef BUILD_UNINSTALLER\n  ' + after, '!ifndef BUILD_UNINSTALLER\n  ' + after),
    text.replace(/(!ifdef BUILD_UNINSTALLER\n  Call un\.yabScopeApplied\n!endif\n)([^\n]+)/, '$2\n$1'),
    text.replace(/(!ifdef BUILD_UNINSTALLER\n  Call un\.yabScopeLeave[^]*?!endif)\n\n([^\n]+)/, '$2\n\n$1'),
    text.replace('nsDialogs::Show', 'nsDialogs::Show ; unrelated change'),
  ];
  for (const mutation of mutations) {
    assert.notEqual(mutation, text);
    assert.throws(() => verifyScopeTemplate(upstream, Buffer.from(mutation)), assert.AssertionError);
  }
});

test('the packaged extraction template keeps builder retries and drives the real staged progress', {
  skip: process.platform !== 'win32',
}, async t => {
  const compiler = await nsisCompiler();
  if (!compiler) return t.skip('Build the desktop installer once to populate the NSIS cache.');
  const cache = path.resolve(__dirname, '../build/cache/electron-builder');
  const sevenZipRoot = path.join(cache, '7zip@1.0.0');
  const sevenZipFolder = (await fs.readdir(sevenZipRoot)).find(name => /^7zip-win-x64-/.test(name) && !name.endsWith('.state'));
  const sevenZip = path.join(sevenZipRoot, sevenZipFolder, 'bin/7za.exe');
  const resourceRoot = path.join(cache, 'nsis-resources-3.4.1');
  const resourceFolder = (await fs.readdir(resourceRoot)).find(name => name.startsWith('nsis-resources-3.4.1-') && !name.endsWith('.state'));
  const plugins = path.join(resourceRoot, resourceFolder, 'plugins/x86-unicode');
  const builderRoot = path.dirname(require.resolve('app-builder-lib/package.json', {
    paths: [path.dirname(require.resolve('electron-builder'))],
  }));
  const templateDir = path.join(builderRoot, 'templates/nsis/include');
  const original = (await fs.readFile(path.join(templateDir, 'extractAppPackage.nsh'), 'utf8')).replaceAll('\r\n', '\n');
  const patched = extractionWithProgress(original);
  assert.equal(patched.replace(/^ +(YabInstallUI::Phase|!insertmacro yab\w+)[^\n]*\n/gm, ''),
    original.replace('$(appCannotBeClosed)', '$(yabCopyFailed)$yabCopyDebugHint'),
    'Keep the original copy, retry, and cancel instructions around the diagnostics.');
  assert.throws(() => extractionWithProgress(original.replace('!insertmacro decompress', '!insertmacro new_decompress')),
    /安装器模板已变化/, 'A builder upgrade must not silently omit progress stages.');

  const scratch = await newTestDirectory('installer-extraction-');
  const includeDir = prepareInstallerProgress(scratch);
  const uninstallerSource = (await fs.readFile(path.join(builderRoot, 'templates/nsis/uninstaller.nsh'), 'utf8'))
    .replaceAll('\r\n', '\n');
  const themedUninstaller = await fs.readFile(path.join(includeDir, 'uninstaller.nsh'), 'utf8');
  for (const entry of await fs.readdir(path.dirname(templateDir), { withFileTypes: true })) {
    if (entry.name === 'assistedInstaller.nsh') {
      const patched = await fs.readFile(path.join(includeDir, entry.name), 'utf8');
      const original = await fs.readFile(path.join(path.dirname(templateDir), entry.name), 'utf8');
      assert.equal(patched.replace('  !insertmacro yabUninstallDataPage\n', '')
        .replace('    !insertmacro yabBindUpdateFinish\n', '')
        .replace('    !ifdef BUILD_UNINSTALLER\n      !insertmacro yabRequireUninstallRegistration\n    !endif\n', ''), original);
      assert.match(patched, /!insertmacro yabUninstallDataPage\n  !insertmacro MUI_UNPAGE_INSTFILES/);
    } else if (entry.name === 'multiUser.nsh') {
      const patched = await fs.readFile(path.join(includeDir, entry.name), 'utf8');
      const original = await fs.readFile(path.join(path.dirname(templateDir), entry.name), 'utf8');
      assert.match(patched, /Call un\.yabSilentDataChoice\n +!insertmacro UAC_RunElevated/);
      assert.equal(patched.replace('        Call un.yabSilentDataChoice\n', '')
        .replace(/\n {6}StrCpy \$R5 \$R9 1 -1\n[^]*?StrCpy \$R9 \$R9 "" 1\n {6}\$\{EndIf\}/, ''), original);
    } else if (entry.name === 'multiUserUi.nsh') {
      verifyScopeTemplate(await fs.readFile(path.join(path.dirname(templateDir), entry.name)),
        await fs.readFile(path.join(includeDir, entry.name)));
    } else if (entry.name === 'installSection.nsh') {
      const patched = await fs.readFile(path.join(includeDir, entry.name), 'utf8');
      const original = await fs.readFile(path.join(path.dirname(templateDir), entry.name), 'utf8');
      const originalCalls = /^(  !insertmacro uninstallOldVersion HKEY_CURRENT_USER\r?\n  !insertmacro handleUninstallResult HKEY_CURRENT_USER)$/m;
      const protectedCalls = /^\$\{andIfNot\} \$\{isUpdated\}\r?\n  !insertmacro yabCheckPersonalMigration\r?\n  \$\{if\} \$yabMigratePersonal == 1\r?\n    !insertmacro uninstallOldVersion HKEY_CURRENT_USER\r?\n    !insertmacro handleUninstallResult HKEY_CURRENT_USER\r?\n  \$\{endIf\}$/m;
      assert.match(patched, protectedCalls);
      assert.match(patched, /!insertmacro yabRequireWritableInstallDirectory\r?\n!insertmacro uninstallOldVersion SHELL_CONTEXT/);
      assert.equal(patched.replace(protectedCalls, original.match(originalCalls)[0])
        .replace(/!insertmacro yabRequireWritableInstallDirectory\r?\n/, ''), original);
    } else if (entry.isFile() && entry.name !== 'uninstaller.nsh') {
      assert.deepEqual(await fs.readFile(path.join(includeDir, entry.name)),
        await fs.readFile(path.join(path.dirname(templateDir), entry.name)),
        'Retain upstream root templates so their names take precedence over NSIS built-ins.');
    }
  }
  const sourceWithProjectDataPolicy = uninstallerSource.replace(/  Var \/GLOBAL isDeleteAppData[^]*?(?=  DeleteRegKey SHELL_CONTEXT)/, '');
  assert.equal(themedUninstaller, uninstallerWithTheme(sourceWithProjectDataPolicy));
  assert.equal(themedUninstaller.replace('!define YAB_UNINSTALLER_EARLY_THEME\n  Call un.yabInitTheme\n', ''), sourceWithProjectDataPolicy,
    'Keep process checks, shortcut cleanup and uninstall registration around the project data policy.');
  assert.match(themedUninstaller, /!insertmacro customUnInstall\s/);
  assert.doesNotMatch(themedUninstaller, /RMDir \/r "\$APPDATA|--delete-app-data/,
    'Only the project hook may remove data in the account that initiated the uninstall.');
  assert.throws(() => uninstallerWithTheme(uninstallerSource.replace('Function un.onInit', 'Function un.changed')),
    /卸载器模板已变化/);
  assert.throws(() => uninstallerWithTheme(uninstallerSource + '\nFunction un.onInit\n'), /卸载器模板已变化/);
  const payload = path.join(scratch, 'payload.txt');
  const archive = path.join(scratch, 'payload.7z');
  await fs.writeFile(payload, 'YAB isolated extraction check\n');
  execute(sevenZip, ['a', '-t7z', archive, payload]);
  const source = path.join(scratch, 'extraction.nsi');
  const executable = path.join(scratch, 'extraction.exe');
  await fs.writeFile(source, String.raw`
Unicode true
!include MUI2.nsh
!include LogicLib.nsh
!define APP_FILENAME "YAB"
!define APP_64 "${archive}"
!define COMPRESSION_METHOD "7z"
!define YAB_INSTALL_COPY_DEBUG
!define RunningX64 '1 = 1'
!define IsNativeARM64 '0 = 1'
!define isUpdated '1 = 1'
!macro skipPageIfUpdated
!macroend
!include "${path.resolve(__dirname, '../installer.nsh')}"
!addincludedir "${templateDir}"
!addplugindir /x86-unicode "${plugins}"
; The same command-line include precedence is used by the official build.
!include extractAppPackage.nsh
Name "YAB extraction test"
OutFile "${executable}"
RequestExecutionLevel user
!insertmacro customPageAfterChangeDir
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_LANGUAGE SimpChinese
!insertmacro customHeader
Function .onInit
  StrCpy $LANGUAGE @{LANG_SIMPCHINESE}
  StrCpy $yabSidebarBitmap 0
  !insertmacro customInit
FunctionEnd
Section
  InitPluginsDir
  SetOutPath "$EXEDIR\target"
  SetDetailsPrint none
  @{if} @{Silent}
    ; Hold the fixture's destination open without sharing to make CopyFiles fail.
    System::Call 'kernel32::CreateFileW(w "$OUTDIR\payload.txt", i 0xC0000000, i 0, p 0, i 3, i 0, p 0) p.r0'
    @{if} $0 P= -1
      SetErrorLevel 1
      Quit
    @{endif}
  @{endif}
  !insertmacro extractEmbeddedAppPackage
  @{if} @{Silent}
    SetErrorLevel 0
    Quit
  @{endif}
  FindWindow $0 "#32770" "" $HWNDPARENT
  GetDlgItem $1 $0 0x7F10
  GetDlgItem $2 $0 0x7F11
  System::Call 'user32::GetWindowTextW(p r1, w.r3, i @{NSIS_MAX_STRLEN})'
  SendMessage $2 0x408 0 0 $5
  FileOpen $4 "$EXEDIR\extraction.txt" w
  FileWriteUTF16LE $4 "$3|$5"
  FileClose $4
  SetErrorLevel 0
  Quit
SectionEnd
`.replaceAll('@{', '${'));
  execute(compiler, ['/WX', '/V2', '/INPUTCHARSET', 'UTF8', `/X!addincludedir "${includeDir}"`, source]);
  execute(executable, []);
  assert.equal(await fs.readFile(path.join(scratch, 'target/payload.txt'), 'utf8'), await fs.readFile(payload, 'utf8'));
  const [label, total] = (await fs.readFile(path.join(scratch, 'extraction.txt'), 'utf16le')).split('|');
  assert.ok(Number(total) >= 90 && Number(total) <= 98, label);
  assert.equal(label, `正在保存安装信息…  ${total}%`);

  const debugTemp = path.join(scratch, 'debug-temp');
  await fs.mkdir(debugTemp);
  const env = { ...process.env, TEMP: debugTemp, TMP: debugTemp };
  execute(executable, ['/S', '--debug-install'], { env });
  const reports = (await fs.readdir(debugTemp)).filter(name => /^YAB.*\.tmp$/i.test(name));
  assert.equal(reports.length, 1);
  const report = await fs.readFile(path.join(debugTemp, reports[0]), 'utf16le');
  assert.equal((report.match(/CopyFiles failed \(attempt \d\)/g) || []).length, 5);
  assert.ok(report.includes(`Win32 32 | open for replacement | ${path.join(scratch, 'target/payload.txt')}`), report);
  assert.match(report, /Retry selected\. Attempting direct extraction\./);
});

test('desktop updates keep the originating installation and show progress before relaunching', {
  skip: process.platform !== 'win32',
}, async t => {
  const compiler = await nsisCompiler();
  if (!compiler) return t.skip('Build the desktop installer once to populate the NSIS cache.');
  const scratch = await newTestDirectory('installer-update-scope-');
  const template = prepareInstallerProgress(scratch);
  const resourceRoot = path.resolve(__dirname, '../build/cache/electron-builder/nsis-resources-3.4.1');
  const resourceFolder = (await fs.readdir(resourceRoot, { withFileTypes: true }))
    .find(entry => entry.isDirectory() && entry.name.startsWith('nsis-resources-3.4.1-')).name;
  const plugins = path.join(resourceRoot, resourceFolder, 'plugins/x86-unicode');
  const section = await fs.readFile(path.join(template, 'installSection.nsh'), 'utf8');
  const migration = section.match(/^\$\{if\} \$installMode == "all"\r?\n[^]*?uninstallOldVersion HKEY_CURRENT_USER[^]*?^\$\{endIf\}/m);
  assert.ok(migration, 'Exercise the generated cross-scope migration condition.');
  const upstream = await fs.readFile(path.join(installerTemplateRoot(), 'installer.nsi'), 'utf8');
  const elevate = upstream.match(/^\s*\$\{if\} \$hasPerMachineInstallation ==[^]*?(?=\s*!endif\s*!endif\s*!include "installSection.nsh")/m);
  assert.ok(elevate, 'Exercise the real silent elevation branch.');
  const source = path.join(scratch, 'scope.nsi');
  const executable = path.join(scratch, 'scope.exe');
  await fs.writeFile(source, String.raw`
Unicode true
!include LogicLib.nsh
!addincludedir "${path.join(template, 'include')}"
!addplugindir "${plugins}"
!include StdUtils.nsh
!define INSTALL_MODE_PER_ALL_USERS_REQUIRED
!define UAC_HDR__INC
!include "${path.join(template, 'multiUser.nsh')}"
Var updated
Var inner
Var admin
Var differentAccount
Var report
!define isUpdated '$updated == 1'
!macro _isForceRun _a _b _t _f
  @{StdUtils.TestParameter} $R9 "force-run"
  StrCmp $R9 "true" '@{_t}' '@{_f}'
!macroend
!define isForceRun '"" isForceRun ""'
!define UAC_IsInnerInstance '$inner == 1'
!define UAC_IsAdmin '$admin == 1'
!define UAC_SYNCREGISTERS 1
!macro UAC_AsUser_Call type name flags
  @{if} $differentAccount == 1
    StrCpy $0 "S-1-0-0"
  @{else}
    Call :@{name}
  @{endif}
!macroend
!include "${path.resolve(__dirname, '../installer.nsh')}"
!macro UAC_RunElevated
  SetErrorLevel 5
  Quit
!macroend
!macroundef setInstallModePerAllUsers
!macro setInstallModePerAllUsers
  StrCpy $INSTDIR $perMachineInstallationFolder
!macroend
!macro uninstallOldVersion ROOT
  FileWriteUTF16LE $report "|@{ROOT}"
!macroend
!macro handleUninstallResult ROOT
!macroend
Function StartApp
  ReadEnvStr $0 YAB_TEST_SCOPE_REPORT
  FileOpen $report $0 a
  FileSeek $report 0 END
  FileWriteUTF16LE $report "|relaunch"
  FileClose $report
FunctionEnd
Name "YAB update scope test"
OutFile "${executable}"
RequestExecutionLevel user
!insertmacro MUI_PAGE_INSTFILES
!insertmacro yabBindUpdateFinish
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_LANGUAGE SimpChinese
!insertmacro customHeader
Function .onInit
  StrCpy $LANGUAGE @{LANG_SIMPCHINESE}
  Call yabInitTheme
  ReadEnvStr $perUserInstallationFolder YAB_TEST_USER_DIR
  ReadEnvStr $perMachineInstallationFolder YAB_TEST_MACHINE_DIR
  ReadEnvStr $inner YAB_TEST_INNER
  ReadEnvStr $admin YAB_TEST_ADMIN
  ReadEnvStr $updated YAB_TEST_UPDATED
  ReadEnvStr $differentAccount YAB_TEST_DIFFERENT_ACCOUNT
  ; Two registrations normally leave the machine flag enabled.
  StrCpy $hasPerMachineInstallation 1
  StrCpy $installMode all
  StrCpy $INSTDIR $perMachineInstallationFolder
  !insertmacro yabSelectUpdateScope
FunctionEnd
Section
  @{if} $updated == 1
    ${elevate[0]}
    !insertmacro yabRequireWritableInstallDirectory
  @{endif}
  ReadEnvStr $0 YAB_TEST_SCOPE_REPORT
  FileOpen $report $0 w
  FileWriteUTF16LE $report "$installMode|$hasPerMachineInstallation|$INSTDIR"
  ${migration[0]}
  @{ifNot} @{Silent}
    FindWindow $0 "#32770" "" $HWNDPARENT
    GetDlgItem $1 $0 0x7F11
    System::Call 'user32::IsWindowVisible(p r1)i.r2'
    FileWriteUTF16LE $report "|progress=$2"
  @{endif}
  FileClose $report
SectionEnd
`.replaceAll('@{', '${'));
  execute(compiler, ['/V2', source]);

  const personal = path.join(scratch, 'Personal Copy');
  const machine = path.join(scratch, 'Machine Copy');
  const protectedDir = path.join(scratch, 'Protected Copy');
  await Promise.all([personal, machine, protectedDir].map(folder => fs.mkdir(folder)));
  await fs.writeFile(path.join(protectedDir, 'YAB.exe'), 'previous version');
  denyDirectoryWrites(protectedDir, currentAccountSid());
  for (const [name, userDir, machineDir, target, inner, updated, expected, differentAccount = 0, admin = 0, progress = ''] of [
    ['personal', personal, machine, personal, 0, 1, `CurrentUser|0|${personal}`],
    ['personal-protected', protectedDir, machine, protectedDir, 0, 1, 2],
    ['machine', personal, machine, machine, 0, 1, 5],
    ['machine-protected', personal, protectedDir, protectedDir, 0, 1, 5],
    ['machine-inner', personal, machine, machine, 1, 1, `all|1|${machine}`, 0, 1],
    ['machine-inner-denied', personal, protectedDir, protectedDir, 1, 1, 2, 0, 1],
    ['personal-inner', personal, machine, personal, 1, 1, null],
    ['old-personal', personal, '', '', 0, 1, `CurrentUser|0|${personal}`],
    ['old-machine', '', machine, '', 0, 1, `all|1|${machine}`, 0, 1],
    ['app-personal', personal, machine, personal, 0, 1, `CurrentUser|0|${personal}|progress=1|relaunch`, 0, 0, 'visible'],
    ['app-machine-inner', personal, machine, machine, 1, 1, `all|1|${machine}|progress=1|relaunch`, 1, 1, 'visible'],
    ['app-legacy', personal, machine, personal, 0, 1, `CurrentUser|0|${personal}|progress=1|relaunch`, 0, 0, 'legacy'],
    ['missing-target', personal, machine, '', 0, 1, null],
    ['unknown-target', personal, machine, scratch, 0, 1, null],
    ['same-target', personal, personal, personal, 0, 1, null],
    ['manual-machine-reinstall', personal, machine, '', 0, 0, `all|1|${machine}`],
    ['manual-migrate', personal, '', '', 0, 0, 'all|1||HKEY_CURRENT_USER'],
    ['manual-migrate-elevated', personal, '', '', 1, 0, 'all|1||HKEY_CURRENT_USER'],
    ['manual-other-account', personal, '', '', 1, 0, 'all|1|', 1],
  ]) {
    const report = path.join(scratch, `result-${name}.txt`);
    const args = updated ? ['--updated'] : [];
    if (progress !== 'visible') args.push('/S');
    if (progress) args.push('--force-run');
    if (target) args.push(`/D=${target}`);
    const result = spawnSync(executable, args, {
      windowsHide: true, timeout: 10000, env: {
        ...process.env, YAB_TEST_USER_DIR: userDir, YAB_TEST_MACHINE_DIR: machineDir,
        YAB_TEST_INNER: String(inner), YAB_TEST_UPDATED: String(updated), YAB_TEST_SCOPE_REPORT: report,
        YAB_TEST_DIFFERENT_ACCOUNT: String(differentAccount), YAB_TEST_ADMIN: String(admin),
      },
    });
    assert.ifError(result.error);
    assert.equal(result.status, typeof expected === 'string' ? 0 : expected ?? 2, name);
    if (typeof expected !== 'string') await assert.rejects(fs.access(report), { code: 'ENOENT' });
    else assert.equal(await fs.readFile(report, 'utf16le'), expected, name);
  }
  assert.equal(await fs.readFile(path.join(protectedDir, 'YAB.exe'), 'utf8'), 'previous version');
});

test('uninstall pages keep localized version text and removal status after the shared running check', {
  skip: process.platform !== 'win32',
}, async t => {
  const compiler = await nsisCompiler();
  if (!compiler) return t.skip('Build the desktop installer once to populate the NSIS cache.');
  const scratch = await newTestDirectory('uninstall-status-');
  const installer = path.join(scratch, 'create-uninstaller.exe');
  const uninstaller = path.join(scratch, 'status-uninstaller.exe');
  const source = path.join(scratch, 'status.nsi');
  await fs.writeFile(source, String.raw`
Unicode true
!include "${path.join(__dirname, 'preview-navigation.nsh')}"
!include MUI2.nsh
!include LogicLib.nsh
!define BUILD_UNINSTALLER
!define APP_FILENAME "YAB"
!define VERSION "9.8.7"
!define isUpdated '0 = 1'
!define MUI_UNWELCOMEFINISHPAGE_BITMAP "${path.resolve(__dirname, '../assets/installer-sidebar.bmp')}"
; No file removal occurs in this preview, including the success callback.
!macro yabRemoveDataDirectory DIRECTORY
  ClearErrors
!macroend
!macro yabRemoveEmptyInstallDirectory
  ClearErrors
!macroend
Var installMode
!include "${path.resolve(__dirname, '../installer.nsh')}"
Name "YAB"
OutFile "${installer}"
RequestExecutionLevel user
!define MUI_PAGE_CUSTOMFUNCTION_SHOW un.inspectWelcome
!insertmacro customUnWelcomePage
!insertmacro yabUninstallDataPage
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE English
!insertmacro MUI_LANGUAGE SimpChinese
!insertmacro MUI_LANGUAGE TradChinese
!insertmacro MUI_LANGUAGE Japanese
!insertmacro customHeader
; Run the actual shared UI hook without querying or stopping any real process.
!macro IS_POWERSHELL_AVAILABLE
!macroend
!macro _CHECK_APP_RUNNING
!macroend
Function un.onInit
  ReadEnvStr $LANGUAGE "YAB_PREVIEW_LANGUAGE"
  StrCpy $installMode "CurrentUser"
  StrCpy $yabEntryDir $INSTDIR
  StrCpy $yabRegisteredUser $INSTDIR
  StrCpy $yabRegisteredMachine ""
  !insertmacro customUnInit
FunctionEnd
Function un.inspectWelcome
  FileOpen $R8 "$EXEDIR\welcome.txt" w
  System::Call 'user32::GetWindowTextW(p $mui.WelcomePage.Title, w.r1, i @{NSIS_MAX_STRLEN})'
  FileWriteUTF16LE $R8 "$1$\r$\n"
  System::Call 'user32::GetWindowTextW(p $mui.WelcomePage.Text, w.r1, i @{NSIS_MAX_STRLEN})'
  FileWriteUTF16LE $R8 "$1$\r$\n"
  FileClose $R8
  ; Continue through the welcome and data pages to the real uninstall section.
  !insertmacro previewNavigate 1
  !insertmacro previewNavigate 1
FunctionEnd
Section
  WriteUninstaller "${uninstaller}"
SectionEnd
Section Uninstall
  SetDetailsPrint none
  FindWindow $0 "#32770" "" $HWNDPARENT
  GetDlgItem $3 $0 0x7F10
  System::Call 'user32::GetWindowTextW(p r3, w.r5, i @{NSIS_MAX_STRLEN})'
  FileOpen $4 "$EXEDIR\status.txt" w
  FileWriteUTF16LE $4 "$5$\r$\n"
  !insertmacro customCheckAppRunning
  FindWindow $0 "#32770" "" $HWNDPARENT
  GetDlgItem $1 $0 1004
  GetDlgItem $3 $0 0x7F10
  SendMessage $1 0x406 0 100
  SendMessage $1 0x402 75 0
  System::Call 'user32::GetWindowTextW(p r3, w.r5, i @{NSIS_MAX_STRLEN})'
  FileWriteUTF16LE $4 "$5$\r$\n"
  FileClose $4
  !insertmacro customUnInstall
  SetErrorLevel 0
  Quit
SectionEnd
`.replaceAll('@{', '${'));
  execute(compiler, ['/WX', '/V2', '/INPUTCHARSET', 'UTF8', source]);
  execute(installer, ['/S']);
  for (const [language, title, status] of [
    [2052, '欢迎使用 YAB v9.8.7 解除安装向导', '删除文件'],
    [1028, '歡迎使用 YAB v9.8.7 解除安裝程式', '移除檔案'],
    [1033, 'Welcome to YAB v9.8.7 Uninstall', 'Remove files'],
    [1041, 'Welcome to YAB v9.8.7 Uninstall', 'Remove files'],
  ]) {
    execute(uninstaller, [`_?=${scratch}`], {
      env: { ...process.env, YAB_PREVIEW_LANGUAGE: String(language) },
    });
    const welcome = await fs.readFile(path.join(scratch, 'welcome.txt'), 'utf16le');
    assert.equal(welcome.split(/\r?\n/)[0], title);
    if (language === 2052) {
      assert.match(welcome, /这个向导将全程指引你 YAB 的解除安装进程。/,
        'Keep the standard MUI wording instead of adding our own welcome copy.');
    }
    const lines = (await fs.readFile(path.join(scratch, 'status.txt'), 'utf16le')).trim().split(/\r?\n/);
    assert.ok(lines[0].startsWith(`${status}  `), 'The real uninstall page must start in the removal stage.');
    assert.ok(lines[1].startsWith(`${status}  `) && /\d+%$/.test(lines[1]),
      'The shared process check must not switch back to installation.');
  }
});

test('native cancel confirmation keeps its result and follows the wizard theme', {
  skip: process.platform !== 'win32',
}, async t => {
  const compiler = await nsisCompiler();
  if (!compiler) return t.skip('Build the desktop installer once to populate the NSIS cache.');
  const scratch = await newTestDirectory('cancel-dialog-');
  for (const theme of [0, 1]) {
    const source = path.join(scratch, `cancel-${theme}.nsi`);
    const executable = path.join(scratch, `cancel-${theme}.exe`);
    await fs.writeFile(source, String.raw`
Unicode true
!include MUI2.nsh
!include LogicLib.nsh
!define APP_FILENAME "YAB"
!define isUpdated '0 = 1'
!define MUI_CUSTOMFUNCTION_ABORT recordExit
!macro yabReadThemePreference OUTPUT
  ClearErrors
  StrCpy @{OUTPUT} ${theme}
!macroend
!include "${path.resolve(__dirname, '../installer.nsh')}"
Name "YAB cancel test"
OutFile "${executable}"
RequestExecutionLevel user
XPStyle on
Var phase
Var report
Var description
!include "${path.join(__dirname, 'modal-sample.nsh')}"
Page custom testPage
!insertmacro customPageAfterChangeDir
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_LANGUAGE SimpChinese
!insertmacro customHeader
Function .onInit
  StrCpy $LANGUAGE @{LANG_SIMPCHINESE}
  StrCpy $phase 0
  !insertmacro customInit
  StrCpy $yabSidebarBitmap 0
  FileOpen $report "$EXEDIR\result-${theme}.txt" w
FunctionEnd
Function testPage
  nsDialogs::Create 1018
  Pop $0
  @{NSD_CreateLabel} 0 0 100% 20u "Keep this page"
  Pop $description
  Call yabApplyTheme
  @{NSD_CreateTimer} inspectModal 100
  nsDialogs::Show
FunctionEnd
Function inspectModal
  System::Call 'user32::GetLastActivePopup(p $HWNDPARENT) p.r0'
  @{if} $0 == $HWNDPARENT
    @{if} $phase == 0
      StrCpy $phase 1
      ; Exercise the real Cancel callback and the real native MessageBox.
      StrCpy $sampleAttempts 0
      StrCpy $samplePosted 0
      !insertmacro postPreview $HWNDPARENT @{WM_COMMAND} 2 0
    @{elseIf} $phase == 2
      System::Call 'user32::IsWindowEnabled(p $HWNDPARENT) i.r1'
      FileWriteUTF16LE $report "resumed=$1$\r$\n"
      System::Call 'user32::GetWindowTextW(p $description, w.r1, i @{NSIS_MAX_STRLEN})'
      FileWriteUTF16LE $report "page=$1$\r$\n"
      StrCpy $phase 3
      ; The title-bar close button must use the same confirmation.
      !insertmacro postPreview $HWNDPARENT @{WM_CLOSE} 0 0
    @{endif}
    Return
  @{endif}
  GetDlgItem $1 $0 6
  GetDlgItem $2 $0 7
  @{if} $1 P= 0
  @{orIf} $2 P= 0
    Return
  @{endif}
  @{if} $phase == 1
    !insertmacro sampleModal "" ${Number(theme === 0)}
    GetDlgItem $3 $0 65535
    System::Call 'user32::GetWindowTextW(p r3, w.r4, i @{NSIS_MAX_STRLEN})'
    FileWriteUTF16LE $report "prompt=$4$\r$\n"
    !insertmacro postPreview r0 @{WM_COMMAND} 7 r2
    StrCpy $samplePosted 1
    StrCpy $phase 2
  @{elseIf} $phase == 3
    FileWriteUTF16LE $report "close-prompt=1$\r$\n"
    @{NSD_KillTimer} inspectModal
    !insertmacro postPreview r0 @{WM_COMMAND} 6 r1
  @{endif}
FunctionEnd
Function recordExit
  FileWriteUTF16LE $report "exit=1$\r$\n"
  FileClose $report
FunctionEnd
Section
  ; Reaching installation would be a test failure; no files are installed.
  SetErrorLevel 17
SectionEnd
`.replaceAll('@{', '${'));
    execute(compiler, ['/WX', '/V2', '/INPUTCHARSET', 'UTF8', source]);
    const run = spawnSync(executable, [], { encoding: 'utf8', windowsHide: true, timeout: 30000 });
    assert.ifError(run.error);
    const report = await fs.readFile(path.join(scratch, `result-${theme}.txt`), 'utf16le');
    const { body, footer } = checkCancel(report, theme, run.status);
    t.diagnostic(`theme=${theme}: body=${body}, footer=${footer}`);
  }
});

test('native installer warnings follow dark, light and high-contrast palettes without changing results', {
  skip: process.platform !== 'win32',
}, async t => {
  const compiler = await nsisCompiler();
  if (!compiler) return t.skip('Build the desktop installer once to populate the NSIS cache.');
  const scratch = await newTestDirectory('warning-dialog-');
  for (const palette of [{ name: 'dark', theme: 0, contrast: 0 }, { name: 'light', theme: 1, contrast: 0 },
    { name: 'high-contrast', theme: 0, contrast: 1 }]) {
    const source = path.join(scratch, `${palette.name}.nsi`);
    const executable = path.join(scratch, `${palette.name}.exe`);
    await fs.writeFile(source, String.raw`
Unicode true
!include MUI2.nsh
!include LogicLib.nsh
!define APP_FILENAME "YAB"
!define isUpdated '0 = 1'
!macro yabReadThemePreference OUTPUT
  ClearErrors
  StrCpy @{OUTPUT} ${palette.theme}
!macroend
!macro yabReadHighContrast OUTPUT
  StrCpy @{OUTPUT} ${palette.contrast}
!macroend
!include "${path.resolve(__dirname, '../installer.nsh')}"
Name "YAB warning test"
; This preview exits after exercising its warnings; exit confirmation has a
; separate regression and must not leave an unhandled extra modal dialog.
!undef MUI_ABORTWARNING
!undef MUI_UNABORTWARNING
OutFile "${executable}"
RequestExecutionLevel user
XPStyle on
Var report
Var step
Var sampleFailure
!define YAB_WARNING_PREVIEW
!include "${path.join(__dirname, 'modal-sample.nsh')}"
Var expectedButton
Page custom testPage
!insertmacro customPageAfterChangeDir
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_LANGUAGE SimpChinese
!insertmacro customHeader
Function .onInit
  StrCpy $LANGUAGE @{LANG_SIMPCHINESE}
  !insertmacro customInit
  StrCpy $yabSidebarBitmap 0
  FileOpen $report "$EXEDIR\result-${palette.name}.txt" w
FunctionEnd
Function testPage
  nsDialogs::Create 1018
  Pop $0
  @{NSD_CreateLabel} 0 0 100% 30u "Warning-dialog preview; no installation or process termination."
  Pop $0
  Call yabApplyTheme
  ; The wizard and plugin share the same simulated accessibility policy.
  @{NSD_CreateTimer} showWarnings 50
  @{NSD_CreateTimer} inspectWarning 75
  nsDialogs::Show
FunctionEnd
Function showWarnings
  @{NSD_KillTimer} showWarnings
  StrCpy $step 1
  StrCpy $sampleAttempts 0
  StrCpy $samplePosted 0
  StrCpy $expectedButton 4
  ; Same flags and prompt as the builder's process/file-in-use warning.
  MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "YAB 无法关闭。$\n请手动关闭它，然后单击重试以继续。" /SD IDCANCEL IDRETRY retried
  Abort "Retry was not preserved"
  retried:
  StrCmp $sampleFailure "" +2
    Goto warning_done
  FileWriteUTF16LE $report "result-1=4$\r$\n"
  StrCpy $step 2
  StrCpy $sampleAttempts 0
  StrCpy $samplePosted 0
  StrCpy $expectedButton 2
  MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "YAB 无法关闭。$\n请手动关闭它，然后单击重试以继续。" /SD IDCANCEL IDCANCEL cancelled
  Abort "Cancel was not preserved"
  cancelled:
  StrCmp $sampleFailure "" +2
    Goto warning_done
  FileWriteUTF16LE $report "result-2=2$\r$\n"
  StrCpy $step 3
  StrCpy $sampleAttempts 0
  StrCpy $samplePosted 0
  StrCpy $expectedButton 1
  MessageBox MB_OKCANCEL|MB_ICONEXCLAMATION "YAB 正在运行。是否继续？" /SD IDOK IDOK confirmed
  Abort "OK was not preserved"
  confirmed:
  StrCmp $sampleFailure "" +2
    Goto warning_done
  FileWriteUTF16LE $report "result-3=1$\r$\n"
  StrCpy $step 4
  StrCpy $sampleAttempts 0
  StrCpy $samplePosted 0
  StrCpy $expectedButton 2
  MessageBox MB_OKCANCEL|MB_ICONEXCLAMATION "YAB 正在运行。是否继续？" /SD IDOK IDCANCEL declined
  Abort "Cancel was not preserved"
  declined:
  StrCmp $sampleFailure "" +2
    Goto warning_done
  FileWriteUTF16LE $report "result-4=2$\r$\n"
  StrCpy $step 5
  StrCpy $sampleAttempts 0
  StrCpy $samplePosted 0
  ; Windows uses IDCANCEL for the lone OK control but returns IDOK.
  StrCpy $expectedButton 2
  MessageBox MB_OK|MB_ICONSTOP "YAB 测试错误提示。" /SD IDOK
  StrCmp $sampleFailure "" +2
    Goto warning_done
  FileWriteUTF16LE $report "result-5=1$\r$\n"
  warning_done:
  @{NSD_KillTimer} inspectWarning
  ; Leave the timer callback before closing the wizard's main message loop.
  !insertmacro postPreview $HWNDPARENT @{WM_CLOSE} 0 0
  FileClose $report
FunctionEnd
Function inspectWarning
  System::Call 'user32::GetLastActivePopup(p $HWNDPARENT) p.r0'
  @{if} $0 == $HWNDPARENT
    Return
  @{endif}
  GetDlgItem $1 $0 $expectedButton
  @{if} $1 P= 0
    Return
  @{endif}
  !insertmacro sampleModal "-$step" ${Number(palette.theme === 0 && !palette.contrast)}
  ; One real click per prompt, recorded only after a successful post.
  !insertmacro postPreview r1 @{BM_CLICK} 0 0
  StrCpy $samplePosted 1
FunctionEnd
Section
  SetErrorLevel 17
SectionEnd
`.replaceAll('@{', '${'));
    execute(compiler, ['/WX', '/V2', '/INPUTCHARSET', 'UTF8', source]);
    const run = spawnSync(executable, [], { encoding: 'utf8', windowsHide: true, timeout: 30000 });
    assert.ifError(run.error);
    const report = await fs.readFile(path.join(scratch, `result-${palette.name}.txt`), 'utf16le');
    assert.doesNotMatch(report, /^sample-failure=/m, report);
    assert.equal(run.status, 1, 'Close the preview with the native user-cancel result.\n' + report);
    const themed = palette.theme === 0 && !palette.contrast;
    for (let step = 1; step <= 5; step++) {
      checkWarning(report, step, themed);
    }
    for (const [index, expected] of [4, 2, 1, 2, 1].entries()) {
      assert.match(report, new RegExp(`result-${index + 1}=${expected}\\r?\\n`));
    }
  }
  t.diagnostic(`Native warning previews (no installation): ${scratch}`);
});

test('initialization and real install/uninstall worker threads theme their native warnings', {
  skip: process.platform !== 'win32',
}, async t => {
  const compiler = await nsisCompiler();
  if (!compiler) return t.skip('Build the desktop installer once to populate the NSIS cache.');
  const scratch = await newTestDirectory('worker-dialog-');
  for (const uninstall of [false, true]) for (const palette of [
    { name: 'dark', theme: 0, contrast: 0 }, { name: 'light', theme: 1, contrast: 0 },
    { name: 'high-contrast', theme: 0, contrast: 1 },
  ]) {
    const prefix = uninstall ? 'un.' : '.';
    const name = `${uninstall ? 'uninstall' : 'install'}-${palette.name}`;
    const source = path.join(scratch, `${name}.nsi`);
    const generator = path.join(scratch, `${name}-generator.exe`);
    const executable = path.join(scratch, `${name}.exe`);
    let init = String.raw`
Function ${prefix}onInit
  StrCpy $LANGUAGE @{LANG_SIMPCHINESE}
  StrCpy $yabSidebarBitmap 0
  ${uninstall ? '' : '!insertmacro preInit'}
  FileOpen $report "$EXEDIR\\${name}.txt" w
  System::Call 'kernel32::GetCurrentThreadId() i.r0'
  FileWrite $report "ui-thread=$0$\r$\n"
  MessageBox MB_OK|MB_ICONEXCLAMATION "YAB-PREVIEW:init:1" /SD IDOK
  FileWrite $report "init-result=1$\r$\n"
  ${uninstall ? '' : 'GetFunctionAddress $0 yabDirectoryPage\n  GetFunctionAddress $0 yabDirectoryPageLeave'}
FunctionEnd
`.replaceAll('@{', '${');
    if (uninstall) init = uninstallerWithTheme(init);
    await fs.writeFile(source, String.raw`
Unicode true
!include MUI2.nsh
!include LogicLib.nsh
${uninstall ? '!define BUILD_UNINSTALLER' : ''}
!define APP_FILENAME "YAB"
!define isUpdated '0 = 1'
!macro yabReadThemePreference OUTPUT
  ClearErrors
  StrCpy @{OUTPUT} ${palette.theme}
!macroend
!macro yabReadHighContrast OUTPUT
  StrCpy @{OUTPUT} ${palette.contrast}
!macroend
; Every palette uses the actual shared running-check hook to attach the worker.
!macro IS_POWERSHELL_AVAILABLE
!macroend
!macro _CHECK_APP_RUNNING
  System::Call 'kernel32::GetCurrentThreadId() i.r0'
  FileWrite $report "worker-thread=$0$\r$\n"
  MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "YAB-PREVIEW:worker:1" /SD IDCANCEL IDRETRY retried
  SetErrorLevel 21
  Quit
  retried:
  FileWrite $report "worker-result-1=4$\r$\n"
  MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "YAB-PREVIEW:worker:2" /SD IDCANCEL IDCANCEL cancelled
  SetErrorLevel 22
  Quit
  cancelled:
  FileWrite $report "worker-result-2=2$\r$\n"
  MessageBox MB_OKCANCEL|MB_ICONEXCLAMATION "YAB-PREVIEW:worker:3" /SD IDOK IDOK confirmed
  SetErrorLevel 23
  Quit
  confirmed:
  FileWrite $report "worker-result-3=1$\r$\n"
  MessageBox MB_OKCANCEL|MB_ICONEXCLAMATION "YAB-PREVIEW:worker:4" /SD IDOK IDCANCEL declined
  SetErrorLevel 24
  Quit
  declined:
  FileWrite $report "worker-result-4=2$\r$\n"
  MessageBox MB_OK|MB_ICONSTOP "YAB-PREVIEW:worker:5" /SD IDOK
  FileWrite $report "worker-result-5=1$\r$\n"
!macroend
!include "${path.resolve(__dirname, '../installer.nsh')}"
!undef MUI_ABORTWARNING
!undef MUI_UNABORTWARNING
Name "YAB isolated worker preview"
OutFile "${uninstall ? generator : executable}"
RequestExecutionLevel user
AutoCloseWindow true
Var report
${uninstall ? '!insertmacro MUI_UNPAGE_INSTFILES' : '!insertmacro MUI_PAGE_INSTFILES'}
!insertmacro MUI_LANGUAGE SimpChinese
; Avoid all uninstall success/cleanup callbacks. These are message-box previews.
!insertmacro yabUIHeader
${init}
${uninstall ? `Section\n  WriteUninstaller "${executable}"\nSectionEnd\nSection Uninstall` : 'Section'}
  SetDetailsPrint none
  !insertmacro customCheckAppRunning
  FileClose $report
  SetErrorLevel 0
  Quit
SectionEnd
`.replaceAll('@{', '${'));
    execute(compiler, ['/WX', '/V2', '/INPUTCHARSET', 'UTF8', source]);
    if (uninstall) execute(generator, ['/S']);
    const pixels = path.join(scratch, `${name}-pixels.json`);
    await runPreview(executable, uninstall ? [`_?=${scratch}`] : [], pid =>
      execute('pwsh.exe', ['-NoProfile', '-File', path.join(__dirname, 'native-dialog-probe.ps1'),
        '-PreviewProcessId', String(pid), '-Executable', executable, '-ReportPath', pixels,
        '-ExpectedTheme', String(Number(palette.theme === 0 && !palette.contrast))]));
    const report = await fs.readFile(path.join(scratch, `${name}.txt`), 'utf8');
    const uiThread = Number(report.match(/ui-thread=(\d+)/)?.[1]);
    const workerThread = Number(report.match(/worker-thread=(\d+)/)?.[1]);
    assert.ok(uiThread > 0 && workerThread > 0);
    assert.notEqual(workerThread, uiThread, 'Exercise the real section worker, not a GUI timer.');
    assert.match(report, /init-result=1/);
    for (const [index, value] of [4, 2, 1, 2, 1].entries()) {
      assert.match(report, new RegExp(`worker-result-${index + 1}=${value}`));
    }
    const samples = JSON.parse((await fs.readFile(pixels, 'utf8')).replace(/^\uFEFF/, ''));
    const attempts = JSON.parse((await fs.readFile(pixels + '.attempts.json', 'utf8')).replace(/^\uFEFF/, ''));
    assert.equal(samples.length, 6, name);
    for (const [index, sample] of samples.entries()) {
      assert.equal(sample.Thread, index === 0 ? uiThread : workerThread, `${name}: ${sample.Prompt}`);
      assert.equal(sample.Themed, palette.theme === 0 && !palette.contrast, `${name}: ${sample.Prompt} ${JSON.stringify(sample)}`);
      checkThreadSample(sample, attempts, palette.theme === 0 && !palette.contrast);
      assert.equal(sample.ButtonId, [2, 4, 2, 1, 2, 2][index], sample.Prompt);
      assert.ok([0, 1].includes(sample.ButtonStyle), sample.Prompt);
      if (index > 0) {
        validFrame([...sample.HeaderBackgrounds, sample.StatusCanvas, sample.StatusBackground]);
        assert.notEqual(sample.StatusBackground, -1, `${name}: progress label exists`);
        assert.equal(sample.StatusBackground, sample.StatusCanvas, `${name}: progress label matches its page`);
        assert.deepEqual(sample.HeaderBackgrounds, Array(3).fill(sample.StatusCanvas),
          `${name}: header title, description and icon match their page`);
      }
      if (sample.Themed) {
        assert.equal(sample.Body, 0x202020, name);
        assert.equal(sample.Footer, 0x202020, name);
        // Windows can move the default-button style when a preview loses
        // activation. Check its actual native state rather than its step.
        const primary = sample.ButtonId === 1 || sample.ButtonStyle === 1;
        assert.equal(sample.Button, primary ? 0xFFCD60 : 0x333333, `${name}: ${sample.Prompt}`);
      }
    }
  }
  t.diagnostic(`Real initialization and section-thread previews: ${scratch}`);
});

test('modern folder browsing follows the system palette and preserves selection and cancellation', {
  skip: process.platform !== 'win32',
}, async t => {
  const compiler = await nsisCompiler();
  if (!compiler) return t.skip('Build the desktop installer once to populate the NSIS cache.');
  const scratch = await newTestDirectory('folder-dialog-');
  for (const theme of ['system']) {
    const executable = path.join(scratch, `folder-${theme}.exe`);
    const source = path.join(scratch, `folder-${theme}.nsi`);
    await fs.writeFile(source, String.raw`
Unicode true
!include MUI2.nsh
!include LogicLib.nsh
!define APP_FILENAME "YAB"
!define isUpdated '0 = 1'
!include "${path.resolve(__dirname, '../installer.nsh')}"
Name "YAB folder preview"
OutFile "${executable}"
RequestExecutionLevel user
!insertmacro customPageAfterChangeDir
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_LANGUAGE SimpChinese
!insertmacro yabUIHeader
Function .onInit
  StrCpy $LANGUAGE @{LANG_SIMPCHINESE}
  StrCpy $yabSidebarBitmap 0
  !insertmacro preInit
  ; Keep the real modern picker; no files or folders are created or removed.
  YabInstallUI::BrowseFolder /NOUNLOAD "YAB-PREVIEW:folder:1" "$EXEDIR"
  Pop $0
  FileOpen $1 "$EXEDIR\\folder-${theme}.txt" w
  FileWriteUTF16LE $1 "dark=$yabDarkMode$\r$\ncontrast=$yabHighContrast$\r$\n"
  FileWriteUTF16LE $1 "selected=$0$\r$\n"
  YabInstallUI::BrowseFolder /NOUNLOAD "YAB-PREVIEW:folder:2" "$EXEDIR"
  Pop $0
  FileWriteUTF16LE $1 "cancelled=$0$\r$\n"
  FileClose $1
  SetErrorLevel 0
  Quit
FunctionEnd
Section
  SetErrorLevel 17
SectionEnd
`.replaceAll('@{', '${'));
    execute(compiler, ['/WX', '/V2', '/INPUTCHARSET', 'UTF8', source]);
    const pixels = path.join(scratch, `folder-${theme}.json`);
    await runPreview(executable, [], pid =>
      execute('pwsh.exe', ['-NoProfile', '-File', path.join(__dirname, 'native-dialog-probe.ps1'),
        '-PreviewProcessId', String(pid), '-Executable', executable, '-ReportPath', pixels, '-Kind', 'folder']));
    const report = await fs.readFile(path.join(scratch, `folder-${theme}.txt`), 'utf16le');
    assert.ok(report.endsWith(`selected=${scratch}\r\ncancelled=\r\n`), report);
    const dark = report.startsWith('dark=1');
    const contrast = report.includes('contrast=1');
    const samples = JSON.parse((await fs.readFile(pixels, 'utf8')).replace(/^\uFEFF/, ''));
    assert.equal(samples.length, 2);
    for (const sample of samples) {
      assert.equal(sample.Themed, false, 'Common dialogs must not be subclassed as message boxes.');
      validFrame([sample.Body, sample.Footer]);
      for (const color of [sample.Body, sample.Footer]) {
        assert.notEqual(color, -1);
        const channels = [color & 255, (color >> 8) & 255, (color >> 16) & 255];
        if (!contrast) assert.ok(channels.every(value => dark ? value < 100 : value > 150), JSON.stringify(sample));
      }
    }
  }
  t.diagnostic(`Modern folder previews: ${scratch}`);
});

test('choice notifications stay single when the old control callback is absent or inactive', {
  skip: process.platform !== 'win32',
}, async t => {
  const compiler = await nsisCompiler();
  if (!compiler) return t.skip('Build the desktop installer once to populate the NSIS cache.');
  const scratch = await newTestDirectory('choice-delivery-');
  const source = path.join(scratch, 'choice.nsi');
  const executable = path.join(scratch, 'choice.exe');
  // Exercise the same BindChoices entry point with a plain Win32 checkbox
  // and with nsDialogs controls. Never remove or edit private control data.
  await fs.writeFile(source, String.raw`
Unicode true
!include MUI2.nsh
!include nsDialogs.nsh
!include "${path.join(__dirname, 'preview-navigation.nsh')}"
!addplugindir /x86-unicode "${path.resolve(__dirname, '../assets')}"
Name "Isolated choice preview"
OutFile "${executable}"
RequestExecutionLevel user
AutoCloseWindow true
Var page
Var box
Var mode
Var report
Var calls
Page custom create
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_LANGUAGE English
Function create
  ShowWindow $HWNDPARENT 0
  ReadEnvStr $mode "YAB_PREVIEW_DELIVERY"
  FileOpen $report "$EXEDIR\result-$mode.txt" w
  nsDialogs::Create 1018
  Pop $page
  @{if} $mode == "plain"
    ; No nsDialogs registration or association at any point.
    System::Call 'kernel32::GetModuleHandleW(p 0) p.r0'
    System::Call 'user32::CreateWindowExW(i 0,w "Button",w "Keep",i 0x50010003,i 0,i 0,i 120,i 24,p $page,p 404,p r0,p 0) p.r0'
    StrCpy $box $0
  @{else}
    @{NSD_CreateCheckbox} 0 0 100% 18u "Keep"
    Pop $box
    @{if} $mode != "unregistered"
      @{NSD_OnClick} $box legacy
    @{endif}
  @{endif}
  @{NSD_CreateTimer} drive 50
  nsDialogs::Show
FunctionEnd
Function legacy
  Pop $0
  FileWrite $report "legacy=$mode$\r$\n"
  @{if} $mode == "dropped"
    Return
  @{endif}
  FileWrite $report "legacy-delivered$\r$\n"
FunctionEnd
Function chosen
  Pop $0
  SendMessage $page 0x8545 $0 0 $1
  SendMessage $page 0x8544 $0 $1 $2
  SendMessage $page 0x8549 $0 0 $3
  @{if} $0 P= $box
  @{andIf} $1 != 0
  @{andIf} $3 P= $page
    IntOp $calls $calls + 1
    @{NSD_GetState} $box $4
    FileWrite $report "click=$calls,$2,$4$\r$\n"
  @{endif}
FunctionEnd
Function drive
  @{NSD_KillTimer} drive
  ; A before-sample records whether the library actually delivered this
  ; notification. A live handle alone cannot establish registration.
  StrCpy $calls 0
  SendMessage $box @{BM_CLICK} 0 0
  @{NSD_GetState} $box $0
  FileWrite $report "before=$mode,$0$\r$\n"
  GetFunctionAddress $0 chosen
  YabInstallUI::BindChoices /NOUNLOAD $page $box 0 $0
  Pop $0
  FileWrite $report "bind=$0$\r$\n"
  SendMessage $box @{BM_CLICK} 0 0
  SendMessage $box @{BM_CLICK} 0 0
  FileClose $report
  !insertmacro previewNavigate 1
FunctionEnd
Section
SectionEnd
`.replaceAll('@{', '${'));
  execute(compiler, ['/WX', '/V2', '/INPUTCHARSET', 'UTF8', source]);
  for (const mode of ['unregistered', 'dropped', 'registered', 'plain']) {
    execute(executable, [], { env: { ...process.env, YAB_PREVIEW_DELIVERY: mode } });
    const lines = (await fs.readFile(path.join(scratch, `result-${mode}.txt`), 'ascii')).trim().split(/\r?\n/);
    const before = lines.indexOf(`before=${mode},1`);
    assert.ok(before >= 0, lines.join('\n'));
    const prior = lines.slice(0, before);
    if (prior.length) {
      assert.ok(['dropped', 'registered'].includes(mode));
      assert.deepEqual(prior, mode === 'registered' ? ['legacy=registered', 'legacy-delivered'] : ['legacy=dropped']);
    }
    t.diagnostic(`${mode} before binding: ${prior.join(',') || 'no legacy delivery'}`);
    assert.deepEqual(lines.slice(before + 1), ['bind=1', 'click=1,1,0', 'click=2,1,1']);
  }
});

test('real install-mode navigation clears elevation shields and paints the icon with its caption', {
  skip: process.platform !== 'win32',
}, async t => {
  const compiler = await nsisCompiler();
  if (!compiler) return t.skip('Build the desktop installer once to populate the NSIS cache.');
  const builder = path.dirname(require.resolve('app-builder-lib/package.json', {
    paths: [path.dirname(require.resolve('electron-builder/package.json'))],
  }));
  const modePage = path.join(builder, 'templates/nsis/multiUserUi.nsh');
  const messages = [...new Set([...((await fs.readFile(modePage, 'utf8')).matchAll(/\$\((\w+)\)/g))]
    .map(match => match[1]))];
  const scratch = await newTestDirectory('shield-navigation-');
  const executable = path.join(scratch, 'shield-check.exe');
  const source = path.join(scratch, 'shield-check.nsi');
  await fs.writeFile(source, String.raw`
Unicode true
!include "${path.join(__dirname, 'preview-navigation.nsh')}"
!include MUI2.nsh
!include LogicLib.nsh
!define APP_FILENAME "YAB"
!define isUpdated '0 = 1'
!define UAC_IsInnerInstance '0 = 1'
!define UAC_IsAdmin '0 = 1'
!define isForAllUsers '0 = 1'
!define isForCurrentUser '0 = 1'
!define MULTIUSER_INSTALLMODE_ALLOW_ELEVATION
!define MUI_WELCOMEFINISHPAGE_BITMAP "${path.resolve(__dirname, '../assets/installer-sidebar.bmp')}"
Var installMode
Var hasPerMachineInstallation
Var hasPerUserInstallation
Var perMachineInstallationFolder
Var perUserInstallationFolder
Var report
Var testStep
Var testTheme
!macro UAC_AsUser_GetGlobalVar OUTPUT
  StrCpy @{OUTPUT} 0
!macroend
!macro UAC_RunElevated
  ; No test path may perform real elevation.
  SetErrorLevel 1
  Quit
!macroend
!macro setInstallModePerAllUsers
  StrCpy $installMode "all"
!macroend
!macro setInstallModePerUser
  StrCpy $installMode "current"
!macroend
!macro skipPageIfUpdated
!macroend
!macro yabReadThemePreference OUTPUT
  ClearErrors
  StrCpy @{OUTPUT} $testTheme
!macroend
!include "${path.resolve(__dirname, '../installer.nsh')}"
!include "${modePage}"
Name "YAB shield navigation check"
OutFile "${executable}"
RequestExecutionLevel user
!define MUI_PAGE_CUSTOMFUNCTION_SHOW inspectWelcomeShield
!insertmacro customWelcomePage
!define MUI_PAGE_CUSTOMFUNCTION_SHOW inspectLicenseShield
!insertmacro MUI_PAGE_LICENSE "${path.resolve(__dirname, '../../LICENSE')}"
!define MUI_PAGE_CUSTOMFUNCTION_SHOW inspectModeShield
!insertmacro PAGE_INSTALL_MODE
!insertmacro customPageAfterChangeDir
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_LANGUAGE SimpChinese
${messages.map(name => `LangString ${name} @{LANG_SIMPCHINESE} "${name}"`).join('\n')}
!insertmacro customHeader
Function .onInit
  ReadEnvStr $testTheme "YAB_PREVIEW_THEME"
  StrCpy $LANGUAGE @{LANG_SIMPCHINESE}
  StrCpy $installMode "current"
  StrCpy $hasPerMachineInstallation "0"
  StrCpy $hasPerUserInstallation "0"
  StrCpy $perMachineInstallationFolder ""
  StrCpy $perUserInstallationFolder ""
  StrCpy $testStep 0
  FileOpen $report "$EXEDIR\navigation-$testTheme.txt" w
  System::Call 'kernel32::GetCurrentProcessId() i.r0'
  FileWrite $report "pid=$0 theme=$testTheme$\r$\n"
  !insertmacro customInit
FunctionEnd
Function readShield
  GetDlgItem $0 $HWNDPARENT 1
  SendMessage $0 0x8547 0 0 $1
  System::Call 'user32::GetWindowRect(p r0, @r2)'
  System::Call '*$2(i.r3, i, i.r4, i)'
  IntOp $4 $4 - $3
  GetDlgItem $0 $HWNDPARENT 3
  System::Call 'user32::GetWindowRect(p r0, @r2)'
  System::Call '*$2(i.r5, i, i, i)'
  FileWrite $report "layout=$1,$3,$4,$5$\r$\n"
FunctionEnd
Function inspectWelcomeShield
  Call readShield
  FileWrite $report "welcome=$1$\r$\n"
  @{if} $testStep == 1
    StrCpy $testStep 2
  @{endif}
  !insertmacro previewNavigate 1
FunctionEnd
Function inspectLicenseShield
  Call readShield
  FileWrite $report "license=$1$\r$\n"
  @{if} $testStep == 3
    SetErrorLevel 0
    Quit
  @{endif}
  @{if} $testStep == 1
    !insertmacro previewNavigate 3
  @{else}
    !insertmacro previewNavigate 1
  @{endif}
FunctionEnd
Function inspectModeShield
  ; Let the real page enter its message loop before sending button clicks.
  @{NSD_CreateTimer} driveModeShield 50
FunctionEnd
Function driveModeShield
  @{NSD_KillTimer} driveModeShield
  Call readShield
  FileWrite $report "mode=$1$\r$\n"
  @{if} $testStep == 2
    ; The last selection must survive Back to the license page and welcome.
    @{NSD_GetState} $MultiUser.InstallModePage.AllUsers $0
    FileWrite $report "returned-all=$0$\r$\n"
    GetDlgItem $0 $HWNDPARENT 1
    @{NSD_GetText} $0 $1
    @{if} $1 == "$(^NextBtn)"
      FileWrite $report "returned-next$\r$\n"
    @{endif}
    ; Return through the real Back handler so nsDialogs::Show can unwind.
    ; Quit inside a timer callback can leave its nested loop running.
    StrCpy $testStep 3
    !insertmacro previewNavigate 3
    Return
  @{endif}
  SendMessage $MultiUser.InstallModePage.CurrentUser @{BM_CLICK} 0 0
  @{NSD_GetState} $MultiUser.InstallModePage.CurrentUser $0
  FileWrite $report "click=current,$0,$installMode$\r$\n"
  Call readShield
  FileWrite $report "current=$1$\r$\n"
  SendMessage $MultiUser.InstallModePage.AllUsers @{BM_CLICK} 0 0
  @{NSD_GetState} $MultiUser.InstallModePage.AllUsers $0
  FileWrite $report "click=all,$0,$installMode$\r$\n"
  Call readShield
  FileWrite $report "all=$1$\r$\n"
  ; Simulate only the child notification order here. Real per-monitor moves
  ; are covered separately and must not be inferred from these messages.
  GetDlgItem $0 $HWNDPARENT 1
  ${Array.from({ length: 3 }, () => String.raw`
  SendMessage $0 0x2E2 0 0
  SendMessage $0 0x8548 0 0 $1
  FileWrite $report "dpi-reset=$1$\r$\n"
  SendMessage $0 0x2E3 0 0
  Call readShield
  GetDlgItem $0 $HWNDPARENT 1
`).join('')}
  Call captureNextButton
  StrCpy $testStep 1
  !insertmacro previewNavigate 3
FunctionEnd
Function .onGUIEnd
  FileWrite $report "gui-end$\r$\n"
  FileClose $report
FunctionEnd
Function captureNextButton
  GetDlgItem $0 $HWNDPARENT 1
  ; Hide the focus rectangle so pixel checks measure the icon and caption.
  SendMessage $0 0x128 0x10001 0
  System::Call 'user32::GetDpiForWindow(p r0) i.r2'
  FileWrite $report "dpi=$2$\r$\n"
  System::Call 'user32::GetClientRect(p r0, @r3)'
  System::Call '*$3(i, i, i.R6, i.R7)'
  FileWrite $report "bitmap=$R6,$R7$\r$\n"
  System::Call 'user32::GetDC(p r0) p.r1'
  System::Call 'gdi32::CreateCompatibleDC(p r1) p.R0'
  System::Call '*(i 40, i R6, i R7, &i2 1, &i2 32, i 0, i 0, i 0, i 0, i 0, i 0) p.R8'
  System::Call 'gdi32::CreateDIBSection(p r1, p R8, i 0, *p.R9, p 0, i 0) p.R1'
  System::Free $R8
  System::Call 'gdi32::SelectObject(p R0, p R1) p.R2'
  SendMessage $0 0x318 $R0 4
  System::Call 'kernel32::CreateFileW(w "$EXEDIR\shield-$testTheme.raw", i 0x40000000, i 0, p 0, i 2, i 0x80, p 0) p.r2'
  IntOp $R8 $R6 * $R7
  IntOp $R8 $R8 * 4
  System::Call 'kernel32::WriteFile(p r2, p R9, i R8, *i.r3, p 0)'
  System::Call 'kernel32::CloseHandle(p r2)'
  System::Call 'gdi32::SelectObject(p R0, p R2)'
  System::Call 'gdi32::DeleteObject(p R1)'
  System::Call 'gdi32::DeleteDC(p R0)'
  System::Call 'user32::ReleaseDC(p r0, p r1)'
FunctionEnd
Section
SectionEnd
`.replaceAll('@{', '${'));
  execute(compiler, ['/WX', '/V2', '/INPUTCHARSET', 'UTF8', source]);
  const failures = [];
  for (const theme of [0, 1]) {
    execute(executable, [], { env: { ...process.env, YAB_PREVIEW_THEME: String(theme) } });
    try {
      await verifyShield(theme);
    } catch (error) {
      if (!(error instanceof assert.AssertionError)) throw error;
      failures.push('theme=' + theme + '\n' + error.message);
    }
  }
  assert.equal(failures.length, 0, failures.join('\n'));

  async function verifyShield(theme) {
    const lines = (await fs.readFile(path.join(scratch, 'navigation-' + theme + '.txt'), 'utf8')).trim().split(/\r?\n/);
    assert.match(lines.shift(), new RegExp('^pid=[1-9][0-9]* theme=' + theme + '$'));
    assert.deepEqual(lines.filter(line => !/^(bitmap|dpi|layout|dpi-reset)=/.test(line)), [
      'welcome=0', 'license=0', 'mode=0', 'click=current,1,CurrentUser', 'current=0', 'click=all,1,all', 'all=1',
      'license=0', 'welcome=0', 'license=0', 'mode=1', 'returned-all=1', 'returned-next',
      'license=0', 'gui-end',
    ], 'The real install-mode callback owns the shield only while its page is visible.');
    const layouts = lines.filter(line => line.startsWith('layout=')).map(line => line.slice(7).split(',').map(Number));
    assert.deepEqual(lines.filter(line => line.startsWith('dpi-reset=')), Array(3).fill('dpi-reset=0'),
      'Restore the unexpanded baseline before native scaling.');
    assert.deepEqual(layouts.slice(5, 8), Array(3).fill(layouts[4]),
      'Repeated DPI notifications must not accumulate shield expansion.');
    const baseline = layouts[0].slice(1);
    for (const [shield, left, width, back] of layouts) {
      if (!shield) {
        assert.deepEqual([left, width, back], baseline, 'Clearing the shield restores the original button row.');
      } else {
        const extra = width - baseline[1];
        assert.ok(extra > 0);
        assert.equal(left, baseline[0] - extra);
        assert.equal(back, baseline[2] - extra, 'The wider Next button must not overlap Back.');
      }
    }
    const dpi = Number(lines.find(line => line.startsWith('dpi=')).slice(4));
    const [width, height] = lines.find(line => line.startsWith('bitmap=')).slice(7).split(',').map(Number);
    const pixels = await fs.readFile(path.join(scratch, 'shield-' + theme + '.raw'));
    assert.equal(pixels.length, width * height * 4);
    const yellow = [], ink = [];
    for (let y = 2; y < height - 2; y++) {
      for (let x = 2; x < width - 2; x++) {
        const offset = ((height - 1 - y) * width + x) * 4;
        const [blue, green, red] = pixels.subarray(offset, offset + 3);
        if (red > 160 && green > 140 && blue < 130) yellow.push(x);
        if (theme === 0 ? red < 60 && green < 70 && blue < 80 : red > 230 && green > 230 && blue > 230) ink.push(x);
      }
    }
    assert.ok(yellow.length > 0 && ink.length > 0, 'Render both the stock shield and caption.');
    const iconLeft = Math.min(...yellow), iconRight = Math.max(...yellow);
    const text = ink.filter(x => x > iconRight + Math.round(3 * dpi / 96));
    assert.ok(text.length > 0);
    const textLeft = Math.min(...text), textRight = Math.max(...text);
    assert.ok(iconLeft >= Math.round(4 * dpi / 96), 'The shield must have an inset from the button edge.');
    assert.ok(textLeft - iconRight >= Math.round(4 * dpi / 96), 'Leave a visible icon/caption gap.');
    assert.ok(Math.abs(iconLeft - (width - 1 - textRight)) <= Math.round(4 * dpi / 96),
      `Center the rendered group: icon=${iconLeft}..${iconRight}, caption=${textLeft}..${textRight}, width=${width}.`);
    t.diagnostic(`theme=${theme}, dpi=${dpi}: shield=${iconLeft}..${iconRight}, caption=${textLeft}..${textRight}, width=${width}`);
  }
});


test('manual reinstall follows the selected scope and fresh directories survive Back', {
  skip: process.platform !== 'win32',
}, async t => {
  const compiler = await nsisCompiler();
  if (!compiler) return t.skip('Build the desktop installer once to populate the NSIS cache.');
  const scratch = await newTestDirectory('reinstall-routing-');
  const modePage = path.join(prepareInstallerProgress(scratch), 'multiUserUi.nsh');
  const messages = new Set(Array.from((await fs.readFile(modePage, 'utf8')).matchAll(/\$\((\w+)\)/g), match => match[1]));
  await fs.writeFile(path.join(scratch, 'messages.nsh'), [...messages].filter(name => !name.startsWith('yab'))
    .map(name => 'LangString ' + name + ' ${LANG_ENGLISH} "' + name + '"').join('\n'));
  execute(compiler, ['/WX', '/V2', '/INPUTCHARSET', 'UTF8', '/DPREVIEW_DIR=' + scratch, '/DMODE_PAGE=' + modePage,
    path.join(__dirname, 'install-mode-routing.nsi')]);

  const machine = path.join(scratch, 'registered machine');
  const personal = path.join(scratch, 'registered personal');
  const freshMachine = path.join(scratch, 'new-machine/YAB');
  const freshPersonal = path.join(scratch, 'new-personal/YAB');
  const chosen = path.join(scratch, 'chosen');
  const stale = path.join(scratch, 'missing-installation');
  for (const directory of [machine, personal]) {
    await fs.mkdir(directory);
    await fs.writeFile(path.join(directory, 'YAB.exe'), 'installation record fixture');
  }
  const scope = (name, action, shield = 0) => `scope|${action}|${shield}|${name}`;
  const directory = folder => `directory|Install|0|${folder}`;
  const installed = (name, folder) => `install|${name}|${folder}`;
  async function preview(name, state, actions, expected) {
    const settings = { scenario: name, admin: 0, inner: 0, ...state };
    const config = ['[state]', ...Object.entries(settings).map(([key, value]) => key + '=' + value),
      '[actions]', ...actions.map((action, index) => (index + 1) + '=' + action)];
    // GetPrivateProfileStringW requires a BOM to read non-ASCII workspace paths.
    await fs.writeFile(path.join(scratch, 'routing.ini'), '\uFEFF' + config.join('\r\n'), 'utf16le');
    execute(path.join(scratch, 'routing.exe'), []);
    const lines = (await fs.readFile(path.join(scratch, 'result-' + name + '.txt'), 'utf16le')).trim().split(/\r?\n/);
    // Compare the button text the user sees, without accelerator markers or the stock Next arrow.
    const visible = lines.filter(line => !line.startsWith('trace|')).map(line => line.replace(/^((?:scope|directory)\|)([^|]+)/, (_, prefix, caption) =>
      prefix + caption.replaceAll('&', '').replace(/\s*>$/, '')));
    assert.deepEqual(visible, expected, name + '\n' + lines.join('\n'));
  }

  await preview('current', { personal }, ['all', 'current', 'next'], [
    scope('current', 'Reinstall'), scope('all', 'Next', 1), 'personal-migration-notice',
    scope('current', 'Reinstall'), installed('CurrentUser', personal),
  ]);
  await preview('fresh', { admin: 1 }, [
    'next', 'clear', 'back', 'next', 'edit-relative', 'back', 'next', 'edit', 'back',
    'all', 'next', 'back', 'current', 'next', 'next',
  ], [
    scope('current', 'Next'), directory(freshPersonal), directory(''), scope('current', 'Next'),
    directory(''), directory('C:unfinished/'), scope('current', 'Next'), directory('C:unfinished/'),
    directory(chosen), scope('current', 'Next'), scope('all', 'Next'), directory(freshMachine),
    scope('all', 'Next'), scope('current', 'Next'), directory(chosen), installed('CurrentUser', chosen),
  ]);
  await preview('cancel-elevation', { machine }, ['next', 'current', 'next', 'next'], [
    scope('all', 'Reinstall', 1), 'elevation-requested', scope('all', 'Reinstall', 1),
    scope('current', 'Next'), directory(freshPersonal), installed('CurrentUser', freshPersonal),
  ]);
  await preview('both', { machine, personal, admin: 1 }, ['all', 'next'], [
    scope('current', 'Reinstall'), scope('all', 'Reinstall'), installed('all', machine),
  ]);
  await preview('elevated', { machine, admin: 1, inner: 1, confirmedFolder: machine }, [], [
    installed('all', machine),
  ]);
  await preview('elevated-record-changed', { machine, admin: 1, inner: 1, confirmedFolder: personal }, ['next'], [
    directory(machine), installed('all', machine),
  ]);
  await preview('override', { machine, admin: 1, directoryOverride: freshMachine }, ['next', 'next'], [
    scope('all', 'Next'), directory(freshMachine), installed('all', freshMachine),
  ]);
  await preview('stale', { machine: stale, admin: 1 }, ['next', 'next'], [
    scope('all', 'Next'), directory(path.join(stale, 'YAB')), installed('all', path.join(stale, 'YAB')),
  ]);
});

test('wizard captions use the packaged icon instead of a system error fallback', {
  skip: process.platform !== 'win32',
}, async t => {
  const compiler = await nsisCompiler();
  if (!compiler) return t.skip('Build the desktop installer once to populate the NSIS cache.');
  const scratch = await newTestDirectory('installer-icons-');
  for (const mode of [0, 1]) {
    const source = path.join(scratch, `icons-${mode}.nsi`);
    const executable = path.join(scratch, `icons-${mode}.exe`);
    await fs.writeFile(source, String.raw`
Unicode true
!include MUI2.nsh
!addplugindir /x86-unicode "${path.resolve(__dirname, '../assets')}"
!define MUI_ICON "${path.resolve(__dirname, '../assets/installer.ico')}"
Name "YAB caption icon check"
OutFile "${executable}"
RequestExecutionLevel user
ManifestDPIAware true
ManifestDPIAwareness "PerMonitorV2,System"
!define MUI_PAGE_CUSTOMFUNCTION_SHOW inspectIcons
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_LANGUAGE English
Function inspectIcons
  ShowWindow $HWNDPARENT 0
  System::Call 'kernel32::GetModuleHandleW(p 0) p.R0'
  System::Call 'user32::GetDpiForWindow(p $HWNDPARENT) i.R3'
  System::Call 'user32::GetSystemMetricsForDpi(i 49, i R3) i.R1'
  System::Call 'user32::GetSystemMetricsForDpi(i 50, i R3) i.R2'
  System::Call 'user32::LoadImageW(p R0, p 103, i 1, i R1, i R2, i 0x8000) p.r1'
  System::Call 'user32::GetSystemMetricsForDpi(i 11, i R3) i.R1'
  System::Call 'user32::GetSystemMetricsForDpi(i 12, i R3) i.R2'
  System::Call 'user32::LoadImageW(p R0, p 103, i 1, i R1, i R2, i 0x8000) p.r2'
  System::Call 'user32::LoadIconW(p 0, p 32513) p.r3'
  SendMessage $HWNDPARENT 0x80 0 $3
  SendMessage $HWNDPARENT 0x80 1 $3
  YabInstallUI::Apply /NOUNLOAD "${mode}" "0"
  SendMessage $HWNDPARENT 0x7F 0 0 $4
  SendMessage $HWNDPARENT 0x7F 1 0 $5
  FileOpen $R8 "$EXEDIR\icons-${mode}.txt" w
  FileWrite $R8 "$1|$4|$2|$5$\r$\n"
  FileClose $R8
  SetErrorLevel 0
  Quit
FunctionEnd
Section
SectionEnd
`);
    execute(compiler, ['/WX', '/V2', '/INPUTCHARSET', 'UTF8', source]);
    execute(executable, []);
    const [small, actualSmall, large, actualLarge] = (await fs.readFile(path.join(scratch, `icons-${mode}.txt`), 'utf8')).trim().split('|');
    assert.notEqual(small, '0');
    assert.notEqual(large, '0');
    assert.equal(actualSmall, small);
    assert.equal(actualLarge, large);
  }
});

test('per-monitor wizard previews and installer manifests', {
  skip: process.platform !== 'win32',
}, async t => {
  const compiler = await nsisCompiler();
  if (!compiler) return t.skip('Build the desktop installer once to populate the NSIS cache.');
  const scratch = await newTestDirectory('per-monitor-');
  const source = path.join(scratch, 'dpi-preview.nsi');
  const executable = path.join(scratch, 'dpi-preview.exe');
  await fs.writeFile(source, String.raw`
Unicode true
!include MUI2.nsh
!include LogicLib.nsh
!define APP_FILENAME "YAB"
Var testUpdated
!define isUpdated '$testUpdated == 1'
!macro skipPageIfUpdated
!macroend
!define MUI_ICON "${path.resolve(__dirname, '../assets/installer.ico')}"
!define MUI_WELCOMEFINISHPAGE_BITMAP "${path.resolve(__dirname, '../assets/installer-sidebar.bmp')}"
!include "${path.resolve(__dirname, '../installer.nsh')}"
Name "YAB DPI preview"
OutFile "${executable}"
RequestExecutionLevel user
!define MUI_PAGE_CUSTOMFUNCTION_SHOW sidebarReady
!insertmacro customWelcomePage
!insertmacro customPageAfterChangeDir
!define MUI_PAGE_CUSTOMFUNCTION_SHOW progressReady
!insertmacro MUI_PAGE_INSTFILES
!define MUI_PAGE_CUSTOMFUNCTION_SHOW finishReady
!define MUI_FINISHPAGE_RUN "unused-preview-target"
!define MUI_FINISHPAGE_RUN_FUNCTION noLaunch
!insertmacro MUI_PAGE_FINISH
UninstPage instfiles
!insertmacro MUI_LANGUAGE SimpChinese
!insertmacro customHeader
Function .onInit
  StrCpy $testUpdated 0
  !insertmacro customInit
FunctionEnd
Function sidebarReady
  StrCpy $testUpdated 1
  ShowWindow $HWNDPARENT 0
  GetDlgItem $0 $HWNDPARENT 1
  SendMessage $0 @{WM_SETTEXT} 0 "STR:为所有用户安装"
  SendMessage $0 0x160C 0 1
  SendMessage $HWNDPARENT @{WM_SETTEXT} 0 "STR:YAB-DPI-PREVIEW:sidebar"
FunctionEnd
Function progressReady
  ShowWindow $HWNDPARENT 0
  SendMessage $HWNDPARENT @{WM_SETTEXT} 0 "STR:YAB-DPI-PREVIEW:progress"
FunctionEnd
Function finishReady
  ShowWindow $HWNDPARENT 0
  SendMessage $HWNDPARENT @{WM_SETTEXT} 0 "STR:YAB-DPI-PREVIEW:finish"
FunctionEnd
Function noLaunch
  ; The finish checkbox never launches an application in this preview.
FunctionEnd
Section
  IfSilent generateUninstaller
  ; The probe advances this page after sampling all displays. Its parent
  ; terminates this isolated preview if sampling stalls.
  waitForProbe:
    IfFileExists "$EXEDIR\progress-complete.txt" finished
    IfFileExists "$EXEDIR\complete.txt" finished
    Sleep 50
    Goto waitForProbe
  finished:
    SetErrorLevel 0
    Goto done
  generateUninstaller:
    WriteUninstaller "$EXEDIR\uninstall-dpi.exe"
  done:
SectionEnd
Section Uninstall
  Quit
SectionEnd
`.replaceAll('@{', '${'));
  execute(compiler, ['/WX', '/V2', '/INPUTCHARSET', 'UTF8', source]);
  execute(executable, ['/S']);
  for (const filename of [executable, path.join(scratch, 'uninstall-dpi.exe')]) {
    assert.match((await fs.readFile(filename)).toString('utf8'), /<dpiAwareness[^>]*>PerMonitorV2,System<\/dpiAwareness>/i,
      'The generated installer and uninstaller must both carry the DPI manifest.');
  }
  await t.test('native wizard preserves Chinese fonts, artwork and progress', t => checkDpiPreview(t, executable));
});

function sampleDpiPreview(args) {
  return new Promise((resolve, reject) => {
    let stage = 'starting PowerShell';
    let stalled = false;
    const child = execFile('pwsh', args, { windowsHide: true }, error => {
      clearTimeout(idle);
      if (stalled) return reject(new Error('DPI preview stalled for 30 seconds while ' + stage));
      if (error) return reject(error);
      resolve();
    });
    const idle = setTimeout(() => {
      stalled = true;
      child.kill();
    }, 30000);
    child.stdout.setEncoding('utf8').on('data', chunk => {
      stage = chunk.trim().split(/\r?\n/).at(-1) || stage;
      idle.refresh();
    });
  });
}

async function checkDpiPreview(t, executable) {
  const probe = ['-NoProfile', '-NonInteractive', '-File', path.join(__dirname, 'native-dpi-probe.ps1')];
  const { SkipReason } = JSON.parse(execute('pwsh', [...probe, '-CheckDesktop']));
  if (SkipReason) return t.skip(SkipReason);

  const scratch = path.dirname(executable);
  t.diagnostic(`Isolated per-monitor preview: ${scratch}`);
  const preview = spawn(executable, [], { windowsHide: true, stdio: 'ignore' });
  const completed = new Promise((resolve, reject) => {
    preview.once('error', reject);
    preview.once('exit', code => resolve(code));
  });
  try {
    const report = path.join(scratch, 'displays.json');
    await sampleDpiPreview([...probe,
      '-PreviewProcessId', String(preview.pid), '-Executable', executable, '-ReportPath', report]);
    assert.equal(await completed, 0);
    const samples = JSON.parse((await fs.readFile(report, 'utf8')).replace(/^\uFEFF/, ''));
    assert.ok(samples.length >= 4);
    for (const row of samples) {
      assert.equal(row.PerMonitorV2, true);
      assert.ok(row.Dpi >= 96);
      assert.ok(row.Next[2] > 0 && row.Next[3] > 0);
      assert.ok(row.Fonts.length >= 4, 'Inspect actual dialog, label and button fonts.');
      assert.equal(row.Fonts.length, row.InitialFonts.length);
      for (const [index, font] of row.Fonts.entries()) {
        const original = row.InitialFonts[index];
        const label = `${row.Page}, DPI=${row.Dpi}, ${font.Class} ${font.Text}`;
        if (font.Class !== '#32770') assert.equal(original.LogicalFace, 'Microsoft YaHei UI', label);
        assert.equal(font.LogicalFace, original.LogicalFace, label);
        assert.equal(font.Weight, original.Weight, `Keep title weight: ${label}`);
        assert.ok(Math.abs(font.Height - Math.round(original.Height * row.Dpi / row.InitialDpi)) <= 1,
          `Scale the original font size: ${label}`);
        if (font.Class === 'Static' && font.Id === 1202) {
          assert.ok(font.Bounds[3] >= font.TextHeight, `Keep all body text visible: ${label}`);
        }
      }
      if (row.Page !== 'progress') {
        assert.ok(row.Sidebar && row.Sidebar[2] > 0 && row.Sidebar[3] > 0);
      } else {
        assert.deepEqual(row.Status, row.OriginalStatus, 'Keep the independent label aligned with the native label.');
        assert.deepEqual(row.Progress, row.OriginalProgress, 'Keep the total bar aligned without altering progress.');
        assert.ok(row.Percent >= 0 && row.Percent < 100);
      }
    }
    for (const page of ['sidebar', 'progress', 'finish']) {
      const rows = samples.filter(row => row.Page === page);
      const count = new Set(rows.map(row => row.Monitor)).size;
      for (let index = count; index < rows.length; ++index) {
        for (const key of ['Window', 'Next', 'Sidebar', 'Status', 'Progress', 'Percent', 'Fonts']) {
          const baseline = rows[count + index % count][key];
          assert.deepEqual(rows[index][key], baseline, `Repeated monitor visits retain ${page} ${key}.`);
        }
        assert.ok(rows[index].GdiObjects > 0 && rows[count + index % count].GdiObjects > 0);
        assert.ok(rows[index].GdiObjects <= rows[count + index % count].GdiObjects + 2,
          'Repeated monitor moves must release replaced font resources.');
      }
    }
    const displays = [...new Map(samples.filter(row => row.Page === 'sidebar').map(row => [row.Monitor, row])).values()];
    const dpis = [...new Set(displays.map(row => row.Dpi))];
    t.diagnostic(`${displays.length} active display(s), DPI=${dpis.join(',')}; `
      + (dpis.length > 1 ? 'mixed-DPI moves checked.' : 'native layout checked at a single scale; mixed-DPI moves require displays with different scales.'));
  } finally {
    if (preview.exitCode === null) preview.kill();
  }
}

test('the real builder finish page defaults to opening YAB and honors unchecking', {
  skip: process.platform !== 'win32',
}, async t => {
  const compiler = await nsisCompiler();
  if (!compiler) return t.skip('Build the desktop installer once to populate the NSIS cache.');
  const builder = path.dirname(require.resolve('app-builder-lib/package.json', {
    paths: [path.dirname(require.resolve('electron-builder/package.json'))],
  }));
  const template = await fs.readFile(path.join(builder, 'templates/nsis/assistedInstaller.nsh'), 'utf8');
  const start = template.indexOf('  !ifmacrodef customFinishPage');
  const end = template.indexOf('\n!else', start);
  assert.ok(start >= 0 && end > start, 'Keep the actual builder finish-page block in this preview.');
  const finishPage = template.slice(start, end);
  const scratch = await newTestDirectory('finish-launch-');
  const executable = path.join(scratch, 'finish-preview.exe');
  const source = path.join(scratch, 'finish-preview.nsi');
  await fs.writeFile(source, String.raw`
Unicode true
!include "${path.join(__dirname, 'preview-navigation.nsh')}"
!include MUI2.nsh
!include LogicLib.nsh
!define APP_FILENAME "YAB"
!define MUI_ICON "${path.resolve(__dirname, '../assets/installer.ico')}"
!define MUI_WELCOMEFINISHPAGE_BITMAP "${path.resolve(__dirname, '../assets/installer-sidebar.bmp')}"
Var testUpdated
Var launchLink
Var launchCount
!define isUpdated '$testUpdated == 1'
!macro skipPageIfUpdated
!macroend
!macro yabReadThemePreference OUTPUT
  ReadEnvStr @{OUTPUT} "YAB_PREVIEW_THEME"
!macroend
; Record dispatch from the builder's real StartApp without running an app.
!define StdUtils.ExecShellAsUser '!insertmacro recordLaunch'
!macro recordLaunch OUTPUT TARGET VERB ARGS
  IntOp $launchCount $launchCount + 1
  FileOpen $R8 "$EXEDIR\finish.txt" a
  FileSeek $R8 0 END
  FileWriteUTF16LE $R8 "launch=@{TARGET}|@{VERB}|@{ARGS}$\r$\n"
  FileClose $R8
  StrCpy @{OUTPUT} 0
!macroend
!include "${path.resolve(__dirname, '../installer.nsh')}"
Name "YAB finish preview"
OutFile "${executable}"
RequestExecutionLevel user
!insertmacro customPageAfterChangeDir
!insertmacro MUI_PAGE_INSTFILES
!define MUI_PAGE_CUSTOMFUNCTION_SHOW inspectFinish
${finishPage}
!insertmacro MUI_LANGUAGE SimpChinese
!insertmacro MUI_LANGUAGE TradChinese
!insertmacro MUI_LANGUAGE English
!insertmacro customHeader
Function .onInit
  StrCpy $testUpdated 1
  StrCpy $launchCount 0
  StrCpy $launchLink "$EXEDIR\installation folder\YAB.lnk"
  ReadEnvStr $LANGUAGE "YAB_PREVIEW_LANGUAGE"
  FileOpen $R8 "$EXEDIR\finish.txt" w
  FileClose $R8
  !insertmacro customInit
FunctionEnd
Function inspectFinish
  ShowWindow $HWNDPARENT 0
  ; SHOW runs before nsDialogs enters its message loop. Let the page finish
  ; initializing before exercising the native checkbox click.
  @{NSD_CreateTimer} clickFinish 50
FunctionEnd
Function clickFinish
  @{NSD_KillTimer} clickFinish
  ReadEnvStr $testUpdated "YAB_PREVIEW_UPDATED"
  SendMessage $mui.FinishPage.Run @{BM_GETCHECK} 0 0 $0
  System::Call 'user32::GetWindowTextW(p $mui.FinishPage.Run, w.r1, i @{NSIS_MAX_STRLEN})'
  ReadEnvStr $2 "YAB_PREVIEW_UNCHECK"
  @{if} $2 == 1
    ; BM_CLICK requires an active owning dialog. Activate this preview's own
    ; hidden wizard within its UI thread; never change the foreground window.
    System::Call 'user32::SetActiveWindow(p $HWNDPARENT)'
    SendMessage $mui.FinishPage.Run @{BM_CLICK} 0 0
  @{endif}
  SendMessage $mui.FinishPage.Run @{BM_GETCHECK} 0 0 $2
  FileOpen $R8 "$EXEDIR\finish.txt" a
  FileSeek $R8 0 END
  FileWriteUTF16LE $R8 "label=$1|default=$0|after=$2$\r$\n"
  FileClose $R8
  !insertmacro previewNavigate 1
FunctionEnd
Function .onGUIEnd
  FileOpen $R8 "$EXEDIR\finish.txt" a
  FileSeek $R8 0 END
  FileWriteUTF16LE $R8 "count=$launchCount$\r$\n"
  FileClose $R8
FunctionEnd
Section
  ; No files are installed and no registration or application launch occurs.
SectionEnd
`.replaceAll('@{', '${'));
  execute(compiler, ['/WX', '/V2', '/INPUTCHARSET', 'UTF8', source]);
  for (const [language, label] of [[2052, '打开 YAB'], [1028, '開啟 YAB'], [1033, 'Open YAB']]) {
    for (const theme of [0, 1]) {
      for (const updated of [0, 1]) {
        for (const unchecked of [0, 1]) {
          execute(executable, [], { env: { ...process.env, YAB_PREVIEW_LANGUAGE: String(language),
            YAB_PREVIEW_THEME: String(theme), YAB_PREVIEW_UPDATED: String(updated), YAB_PREVIEW_UNCHECK: String(unchecked) } });
          const lines = (await fs.readFile(path.join(scratch, 'finish.txt'), 'utf16le')).trim().split(/\r?\n/);
          const expected = [`label=${label}|default=1|after=${1 - unchecked}`];
          if (!unchecked) expected.push(`launch=${path.join(scratch, 'installation folder/YAB.lnk')}|open|${updated ? '--updated' : ''}`);
          expected.push(`count=${1 - unchecked}`);
          assert.deepEqual(lines, expected, `language=${language}, theme=${theme}, updated=${updated}, unchecked=${unchecked}`);
        }
      }
    }
  }
  t.diagnostic(`Finish page previews (dispatch recorded, no app launch): ${scratch}`);
});

async function checkLicensePage(t, navigate) {
  const compiler = await nsisCompiler();
  if (!compiler) return t.skip('Build the desktop installer once to populate the NSIS cache.');
  const scratch = await newTestDirectory('license-palette-');
  const executable = path.join(scratch, 'license-palette.exe');
  const source = path.join(scratch, 'license-palette.nsi');
  await fs.writeFile(source, String.raw`
Unicode true
!include MUI2.nsh
!include LogicLib.nsh
!define APP_FILENAME "YAB"
!define isUpdated '0 = 1'
!macro skipPageIfUpdated
!macroend
Var testTheme
Var visit
Var report
!macro yabReadThemePreference OUTPUT
  ClearErrors
  StrCpy @{OUTPUT} $testTheme
!macroend
!include "${path.resolve(__dirname, '../installer.nsh')}"
Name "YAB license palette regression"
!include "${path.join(__dirname, 'preview-navigation.nsh')}"
OutFile "${executable}"
RequestExecutionLevel user
!define MUI_PAGE_CUSTOMFUNCTION_SHOW inspectPalette
!insertmacro MUI_PAGE_LICENSE "${path.resolve(__dirname, '../../LICENSE')}"
Page custom backToLicense
!insertmacro customPageAfterChangeDir
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_LANGUAGE English
!insertmacro customHeader
Function .onInit
  ReadEnvStr $testTheme "YAB_PREVIEW_THEME"
  StrCpy $visit 0
  !insertmacro customInit
  StrCpy $yabSidebarBitmap 0
  @{if} $testTheme == 2
    StrCpy $yabDarkMode 0
    StrCpy $yabHighContrast 1
  @{endif}
FunctionEnd
!macro snapshot LABEL
  System::Alloc 92
  Pop $R0
  System::Call '*$R0(i 92)'
  SendMessage $mui.LicensePage.LicenseText 0x43A 1 $R0
  System::Call '*$R0(i, i, i.r2, i, i, i.r3)'
  FileWrite $report "@{LABEL}:color=$3,effects=$2"
  System::Call '*$R0(i 92)'
  SendMessage $mui.LicensePage.LicenseText 0x43A 0 $R0
  System::Call '*$R0(i, i, i.r2, i, i, i.r3)'
  FileWrite $report ",default=$3,default-effects=$2"
  SendMessage $mui.LicensePage.LicenseText 0x434 0 $R0 ; EM_EXGETSEL
  System::Call '*$R0(i.r2, i.r3)'
  FileWrite $report ",selection=$2/$3"
  SendMessage $mui.LicensePage.LicenseText 0x4DD 0 $R0 ; EM_GETSCROLLPOS
  System::Call '*$R0(i.r2, i.r3)'
  FileWrite $report ",scroll=$2/$3"
  SendMessage $mui.LicensePage.LicenseText @{WM_GETTEXTLENGTH} 0 0 $R2
  FileWrite $report ",length=$R2"
  SendMessage $mui.LicensePage.LicenseText 0xCE 0 0 $R2 ; EM_GETFIRSTVISIBLELINE
  FileWrite $report ",line=$R2$\r$\n"
  System::Free $R0
  ; Save the actual text, not just its character count.
  SendMessage $mui.LicensePage.LicenseText @{WM_GETTEXTLENGTH} 0 0 $1
  IntOp $1 $1 + 1
  IntOp $2 $1 * 2
  System::Alloc $2
  Pop $3
  SendMessage $mui.LicensePage.LicenseText @{WM_GETTEXT} $1 $3 $4
  IntOp $4 $4 * 2
  FileOpen $5 "$EXEDIR\palette-$testTheme-$visit-@{LABEL}.txt" w
  System::Call 'kernel32::WriteFile(p r5, p r3, i r4, *i .r6, p 0) i.r7'
  FileClose $5
  System::Free $3
  @{if} $7 == 0
  @{orIf} $6 != $4
    SetErrorLevel 19
    Quit
  @{endif}
!macroend
Function backToLicense
  nsDialogs::Create 1018
  Pop $0
  !insertmacro previewNavigate 3
  nsDialogs::Show
FunctionEnd
Function inspectPalette
  IntOp $visit $visit + 1
  FileOpen $report "$EXEDIR\palette-$testTheme-$visit.txt" w
  Call yabApplyTheme
  System::Call 'user32::GetSysColor(i 8) i.r0'
  FileWrite $report "system-color=$0$\r$\n"
  SendMessage $mui.LicensePage.LicenseText @{EM_SETSEL} 25 42
  SendMessage $mui.LicensePage.LicenseText 0xB6 0 8 ; EM_LINESCROLL
  !insertmacro snapshot before
  SendMessage $mui.LicensePage.LicenseText @{WM_GETFONT} 0 0 $R8
  SendMessage $mui.LicensePage.LicenseText @{WM_SETFONT} $R8 1
  !insertmacro snapshot font
  SendMessage $mui.LicensePage.LicenseText 0x31A 0 0 ; WM_THEMECHANGED
  !insertmacro snapshot theme
  SendMessage $mui.LicensePage.LicenseText 0x2E3 0 0 ; WM_DPICHANGED_AFTERPARENT
  !insertmacro snapshot dpi
  SendMessage $mui.LicensePage.LicenseText @{WM_SETFONT} $R8 1
  ; Remove only the old marker on this preview's own RichEdit.
  @{if} ${Number(navigate)} == 1
    System::Call 'user32::RemovePropW(p $mui.LicensePage.LicenseText, w "YAB.License") p.r0'
    FileWrite $report "legacy-marker=$0$\r$\n"
  @{endif}
  Call yabApplyTheme
  !insertmacro snapshot reapplied
  Call yabApplyTheme
  !insertmacro snapshot repeated
  FileClose $report
  @{if} ${Number(navigate)} == 1
  @{andIf} $visit == 1
    !insertmacro previewNavigate 1
    Return
  @{endif}
  SetErrorLevel 0
  Quit
FunctionEnd
Section
SectionEnd
`.replaceAll('@{', '${'));
  execute(compiler, ['/WX', '/V2', '/INPUTCHARSET', 'UTF8', source]);
  for (const theme of [0, 1, 2]) {
    execute(executable, [], { env: { ...process.env, YAB_PREVIEW_THEME: String(theme) } });
    let first;
    for (const visit of navigate ? [1, 2] : [1]) {
      const prefix = path.join(scratch, `palette-${theme}-${visit}`);
      const report = await fs.readFile(prefix + '.txt', 'utf8');
      const text = await fs.readFile(prefix + '-before.txt', 'utf16le');
      assert.ok(text.includes('GNU GENERAL PUBLIC LICENSE') && text.includes('END OF TERMS AND CONDITIONS'));
      assert.equal(text, first ?? text, 'Rebuild the page from the original license.');
      first = text;
      await checkReadings(theme, prefix, report, text);
    }
  }

  async function checkReadings(theme, prefix, report, text) {
    const systemColor = Number(report.match(/^system-color=(\d+)/)[1]);
    const expected = theme === 0 ? 0xF0F0F0 : theme === 1 ? 0x202020 : systemColor;
    const readings = [...report.matchAll(/^(before|font|theme|dpi|reapplied|repeated):color=(\d+),effects=(-?\d+),default=(\d+),default-effects=(-?\d+),selection=(\d+\/\d+),scroll=(-?\d+\/-?\d+),length=(\d+),line=(\d+)/gm)];
    assert.deepEqual(readings.map(row => row[1]), ['before', 'font', 'theme', 'dpi', 'reapplied', 'repeated'], report);
    const baseline = readings[0];
    assert.equal(baseline[6], '25/42');
    assert.ok(Number(baseline[7].split('/')[1]) > 0, 'Exercise a scrolled document.');
    for (const row of readings) {
      assert.equal(Number(row[2]), expected, `theme=${theme}, event=${row[1]}\n${report}`);
      assert.equal(Number(row[3]) & 0x40000000, 0, 'Use explicit foreground, not system automatic black.');
      assert.equal(Number(row[4]), expected, 'Restore the default style as well as existing text.');
      assert.equal(Number(row[5]) & 0x40000000, 0);
      assert.equal(row[6], baseline[6], 'Preserve the reading selection.');
      assert.equal(row[9], baseline[9], 'Keep the same first visible line after native font reflow.');
      assert.equal(row[8], baseline[8], 'Do not reload or change the license text.');
      assert.equal(await fs.readFile(prefix + '-' + row[1] + '.txt', 'utf16le'), text, 'Keep the full license text.');
    }
  }
}

test('license text keeps its palette and reading position after font and DPI refresh', {
  skip: process.platform !== 'win32',
}, t => checkLicensePage(t, false));

test('license text survives a missing legacy marker, repeated themes and Back', {
  skip: process.platform !== 'win32',
}, t => checkLicensePage(t, true));
