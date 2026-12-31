'use strict';

const fs = require('fs');
const path = require('path');

// Instrument the installed builder's extraction macros rather than maintaining
// a fork. Keep the builder's copying and retry instructions intact.
function extractionWithProgress(source) {
  const hooks = [
    ['!macro extractEmbeddedAppPackage',
      '  YabInstallUI::Phase /NOUNLOAD "$(yabUnpacking)" 5 15', false],
    ['  !insertmacro compute_files_for_current_arch',
      '  YabInstallUI::Phase /NOUNLOAD "$(yabExtracting)" 15 65', false],
    ['  !insertmacro decompress',
      '  YabInstallUI::Phase /NOUNLOAD "$(yabRegistering)" 90 98', false],
    ['    CopyFiles /SILENT "$PLUGINSDIR\\7z-out\\*" $OUTDIR',
      '    YabInstallUI::Phase /NOUNLOAD "$(yabCopying)" 65 90', true],
    ['    Nsis7z::Extract "${FILE}"',
      '    YabInstallUI::Phase /NOUNLOAD "$(yabExtracting)" 65 90', true],
    ['  LoopExtract7za:', '  !insertmacro yabStartCopyDebug', true],
    ['    ${if} $R1 < 5', '    !insertmacro yabCopyDebugLine "CopyFiles failed (attempt $R1)."', true],
    ['      MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION', '      !insertmacro yabInspectCopyFailure', true],
    ['    RMDir /r "$PLUGINSDIR\\7z-out"',
      '    !insertmacro yabCopyDebugLine "Retry selected. Attempting direct extraction."', true],
    ['  AbortExtract7za:', '    !insertmacro yabCopyDebugLine "Cancel selected. Ending installation."', false],
    ['  DoneExtract7za:', '    !insertmacro yabCopyDebugLine "End of program file write stage."', false],
  ];
  let patched = source.replaceAll('\r\n', '\n');
  for (const [anchor, hook, before] of hooks) {
    if (patched.split(anchor).length !== 2) {
      throw new Error(`安装器模板已变化，需要检查扩展位置：${anchor}`);
    }
    patched = patched.replace(anchor, before ? `${hook}\n${anchor}` : `${anchor}\n${hook}`);
  }
  const copyWarning = '"$(appCannotBeClosed)" /SD IDRETRY IDCANCEL AbortExtract7za';
  if (patched.split(copyWarning).length !== 2) {
    throw new Error('安装器模板已变化，需要检查写入失败提示');
  }
  return patched.replace(copyWarning, copyWarning.replace('$(appCannotBeClosed)', '$(yabCopyFailed)$yabCopyDebugHint'));
}

function builderRoot() {
  return path.dirname(require.resolve('app-builder-lib/package.json', {
    paths: [path.dirname(require.resolve('electron-builder'))],
  }));
}

function installerTemplateRoot() {
  return path.join(builderRoot(), 'templates/nsis');
}

function installerCaches() {
  const { commonDir, toolCache } = require('./cache-root.cjs');
  const shared = path.join(toolCache, 'electron-builder');
  const configured = process.env.ELECTRON_BUILDER_CACHE?.trim();
  if (configured && path.resolve(configured) !== shared) return [path.resolve(configured)];
  const roots = [shared, path.join(__dirname, 'build/cache/electron-builder')];
  if (commonDir && path.basename(commonDir) === '.git') {
    roots.push(path.join(path.dirname(commonDir), 'desktop/build/cache/electron-builder'));
  }
  return [...new Set(roots)];
}

function plainDirectory(directory) {
  const parent = path.dirname(directory);
  return parent === directory || (plainDirectory(parent) && fs.lstatSync(directory, { throwIfNoEntry: false })?.isDirectory());
}

// Tests stay offline. Only the actual builder may download, lock or repair its
// toolsets. Use its completion and integrity checks even for pre-migration caches.
async function installerTools(roots = installerCaches()) {
  const { CacheState, readCacheStateFile, validateCacheDirectory } = require(path.join(builderRoot(), 'out/util/cacheState.js'));
  async function find(release, prefix, relative) {
    for (const root of roots) {
      const parent = path.join(root, release);
      if (!plainDirectory(parent)) continue;
      for (const entry of fs.readdirSync(parent, { withFileTypes: true })) {
        if (!entry.isDirectory() || !entry.name.startsWith(prefix + '-')) continue;
        const folder = path.join(parent, entry.name);
        if (!fs.lstatSync(folder + '.state', { throwIfNoEntry: false })?.isFile()) continue;
        const state = await readCacheStateFile(folder);
        if (state?.state !== CacheState.complete || !await validateCacheDirectory(folder, state.fileCount)) continue;
        const target = path.join(folder, relative);
        if (relative.endsWith('.exe') ? plainDirectory(path.dirname(target)) && fs.lstatSync(target, { throwIfNoEntry: false })?.isFile()
          : plainDirectory(target)) return target;
      }
    }
    return null;
  }
  // Match the legacy Windows x64 toolset selected by the locked app-builder-lib.
  const [compiler, plugins, sevenZip] = await Promise.all([
    find('nsis-3.0.4.1', 'nsis-3.0.4.1', 'makensis.exe'),
    find('nsis-resources-3.4.1', 'nsis-resources-3.4.1', 'plugins/x86-unicode'),
    find('7zip@1.0.0', '7zip-win-x64', 'bin/7za.exe'),
  ]);
  return { compiler, plugins, sevenZip };
}

function prepareInstallerProgress(release) {
  const templateRoot = installerTemplateRoot();
  const source = fs.readFileSync(path.join(templateRoot, 'include/extractAppPackage.nsh'), 'utf8');
  const includeDir = path.join(release, 'nsis-progress');
  fs.mkdirSync(includeDir, { recursive: true });
  // Preserve the upstream working-directory layout. Several builder templates
  // share names with NSIS built-ins (notably multiUser.nsh), so adding an
  // include path alone can select a different implementation.
  fs.cpSync(templateRoot, includeDir, { recursive: true });
  // Node quotes the entire /D argument when an installation path contains
  // spaces. The builder's raw command-line parser otherwise keeps the last quote.
  const multiUser = fs.readFileSync(path.join(templateRoot, 'multiUser.nsh'), 'utf8');
  const readDirectory = '      StrCpy $R9 $R8 "" $R6';
  if (multiUser.split(readDirectory).length !== 2) throw new Error('安装器模板已变化，需要检查目录参数解析');
  const trimQuotes = [
    readDirectory,
    '      StrCpy $R5 $R9 1 -1',
    '      ${If} $R5 == \'"\'',
    '        StrCpy $R9 $R9 -1',
    '      ${EndIf}',
    '      StrCpy $R5 $R9 1',
    '      ${If} $R5 == \'"\'',
    '        StrCpy $R9 $R9 "" 1',
    '      ${EndIf}',
  ].join('\n');
  // The outer uninstaller can elevate before customUnInit. Check the same
  // arguments against the entry and registration before asking it to forward.
  const elevate = '        !insertmacro UAC_RunElevated';
  if (multiUser.split(elevate).length !== 2) throw new Error('卸载器模板已变化，需要检查提权位置');
  fs.writeFileSync(path.join(includeDir, 'multiUser.nsh'), multiUser.replace(readDirectory, trimQuotes)
    .replace(elevate, '        Call un.yabSilentDataChoice\n' + elevate));
  // Validate while the controls still exist, before the builder can elevate
  // or adopt a directory. Consume the checked value from that same read.
  const modePage = fs.readFileSync(path.join(templateRoot, 'multiUserUi.nsh'), 'utf8');
  const readScope = 'SendMessage $MultiUser.InstallModePage.AllUsers ${BM_GETCHECK} 0 0 $MultiUser.InstallModePage.ReturnValue';
  if (modePage.split(readScope).length !== 2) throw new Error('卸载范围页模板已变化，需要复核提权前的范围检查');
  const applyScope = '!insertmacro MUI_PAGE_FUNCTION_CUSTOM LEAVE';
  if (modePage.split(applyScope).length !== 2) throw new Error('卸载范围页模板已变化，需要复核目录生效位置');
  fs.writeFileSync(path.join(includeDir, 'multiUserUi.nsh'), modePage.replace(applyScope,
    '!ifdef BUILD_UNINSTALLER\n  Call un.yabScopeApplied\n!endif\n' + applyScope).replace(readScope, [
    '!ifdef BUILD_UNINSTALLER',
    '  Call un.yabScopeLeave',
    '!else',
    '  ' + readScope,
    '!endif',
  ].join('\n')));
  const section = fs.readFileSync(path.join(templateRoot, 'installSection.nsh'), 'utf8');
  const eol = section.includes('\r\n') ? '\r\n' : '\n';
  const removePrevious = '!insertmacro uninstallOldVersion SHELL_CONTEXT';
  if (section.split(removePrevious).length !== 2) throw new Error('安装器模板已变化，需要检查安装目录权限检查位置');
  const migration = [
    '${if} $installMode == "all"',
    '  !insertmacro uninstallOldVersion HKEY_CURRENT_USER',
    '  !insertmacro handleUninstallResult HKEY_CURRENT_USER',
    '${endIf}',
  ].join(eol);
  if (section.split(migration).length !== 2) throw new Error('安装器模板已变化，需要检查跨范围迁移');
  const scopedMigration = [
    '${if} $installMode == "all"',
    '${andIfNot} ${isUpdated}',
    '  !insertmacro yabCheckPersonalMigration',
    '  ${if} $yabMigratePersonal == 1',
    '    !insertmacro uninstallOldVersion HKEY_CURRENT_USER',
    '    !insertmacro handleUninstallResult HKEY_CURRENT_USER',
    '  ${endIf}',
    '${endIf}',
  ].join(eol);
  fs.writeFileSync(path.join(includeDir, 'installSection.nsh'), section
    .replace(removePrevious, '!insertmacro yabRequireWritableInstallDirectory' + eol + removePrevious)
    .replace(migration, scopedMigration));
  fs.writeFileSync(path.join(includeDir, 'extractAppPackage.nsh'), extractionWithProgress(source));
  const uninstaller = fs.readFileSync(path.join(templateRoot, 'uninstaller.nsh'), 'utf8');
  // The project hook handles both the checkbox and --delete-app-data in the
  // initiating account. The builder would clean more paths as the elevated user.
  const dataStart = '  Var /GLOBAL isDeleteAppData';
  const registryStart = '  DeleteRegKey SHELL_CONTEXT "${UNINSTALL_REGISTRY_KEY}"';
  if (uninstaller.split(dataStart).length !== 2 || uninstaller.split(registryStart).length !== 2
      || uninstaller.indexOf(dataStart) >= uninstaller.indexOf(registryStart)) {
    throw new Error('卸载器模板已变化，需要检查应用数据清理范围');
  }
  const projectDataPolicy = uninstaller.slice(0, uninstaller.indexOf(dataStart)) + uninstaller.slice(uninstaller.indexOf(registryStart));
  fs.writeFileSync(path.join(includeDir, 'uninstaller.nsh'), uninstallerWithTheme(projectDataPolicy));
  const assistedInstaller = fs.readFileSync(path.join(templateRoot, 'assistedInstaller.nsh'), 'utf8');
  fs.writeFileSync(path.join(includeDir, 'assistedInstaller.nsh'), withInstallerNavigation(assistedInstaller));
  return includeDir;
}

function withInstallerNavigation(source) {
  const anchor = '  !insertmacro MUI_UNPAGE_INSTFILES';
  if (source.split(anchor).length !== 2) throw new Error('卸载器模板已变化，需要检查数据确认页');
  const finish = '    !insertmacro MUI_PAGE_FINISH';
  if (source.split(finish).length !== 2) throw new Error('安装器模板已变化，需要检查更新完成页');
  // Test registration before command-line scope flags can manufacture a match,
  // and before setInstallModePerAllUsers can prompt for elevation.
  const parameters = '    ${GetParameters} $R0';
  if (source.split(parameters).length !== 2) throw new Error('卸载器模板已变化，需要检查安装登记读取位置');
  return source.replace(anchor, '  !insertmacro yabUninstallDataPage\n' + anchor)
    .replace(finish, '    !insertmacro yabBindUpdateFinish\n' + finish)
    .replace(parameters, '    !ifdef BUILD_UNINSTALLER\n      !insertmacro yabRequireUninstallRegistration\n    !endif\n' + parameters);
}

function uninstallerWithTheme(source) {
  const normalized = source.replaceAll('\r\n', '\n');
  const anchor = 'Function un.onInit\n';
  if (normalized.split(anchor).length !== 2) throw new Error('卸载器模板已变化，需要检查初始化主题');
  // customUnInit runs after process and elevation checks. Initialize the local
  // drawing policy before any of those checks can display a message box.
  return normalized.replace(anchor, anchor + '!define YAB_UNINSTALLER_EARLY_THEME\n  Call un.yabInitTheme\n');
}

module.exports = { extractionWithProgress, prepareInstallerProgress, uninstallerWithTheme, installerTemplateRoot, installerTools };
