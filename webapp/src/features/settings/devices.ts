import type { ConfigKey, Meta } from '../../shared/api/types';
type OptKey =
  | 'then_options'
  | 'screenshot_methods'
  | 'control_methods'
  | 'servers'
  | 'multi_emulator_names';

export interface FieldDef {
  key: ConfigKey;
  label: string;
  kind: 'text' | 'switch' | 'select';
  optKey?: OptKey;
  options?: [string, string][];
  hint?: string;
  placeholder?: string;
}

interface Section {
  title: string;
  fields: FieldDef[];
  adb?: boolean;
  hint?: string;
}

export const deviceAddress: FieldDef = {
  key: 'adbIP',
  label: '设备地址或序列号',
  kind: 'text',
  hint: '网络设备填写地址；已连接的真机也可以填写序列号，并将端口留空。',
};
export const devicePort: FieldDef = {
  key: 'adbPort',
  label: '设备端口',
  kind: 'text',
  placeholder: '5555',
};

export const SECTIONS: Section[] = [
  {
    title: '游戏服务器与设备',
    adb: true,
    hint: '游戏服务器决定使用哪个版本的游戏，与设备类型无关。可以连接真机、模拟器或 redroid（容器安卓设备）。',
    fields: [
      { key: 'server', label: '游戏服务器', kind: 'select', optKey: 'servers' },
      {
        key: 'android_global_ocr_language',
        label: '安卓国际服识别语言',
        kind: 'select',
        options: [
          ['auto', '跟随游戏语言'],
          ['en-us', 'English'],
          ['zh-tw', '繁體中文'],
          ['ko-kr', '한국어'],
        ],
      },
    ],
  },
  {
    title: '脚本相关',
    fields: [
      { key: 'screenshot_interval', label: '截图间隔', kind: 'text', hint: '请填写您的截图间隔' },
      { key: 'autostart', label: '启动Baas后直接运行', kind: 'switch' },
      { key: 'then', label: '完成后', kind: 'select', optKey: 'then_options' },
      {
        key: 'screenshot_method',
        label: '截图方式',
        kind: 'select',
        optKey: 'screenshot_methods',
        hint: '通用安卓设备可先用 adb（通用截图）或 scrcpy（投屏截图）；nemu（MuMu 专用截图）仅适用于对应的本机模拟器。',
      },
      {
        key: 'control_method',
        label: '控制方式',
        kind: 'select',
        optKey: 'control_methods',
        hint: '通用安卓设备可先用 adb（通用触控）；maatouch（触控服务）需要设备支持。',
      },
    ],
  },
  {
    title: '模拟器启动设置',
    hint: '这部分只用于自动打开本机模拟器。使用真机或 redroid（容器安卓设备）时保持关闭，无需填写模拟器路径。',
    fields: [
      { key: 'open_emulator_stat', label: '启动Baas时打开模拟器', kind: 'switch' },
      { key: 'emulator_wait_time', label: '等待时间（秒）', kind: 'text' },
      { key: 'emulatorIsMultiInstance', label: '模拟器多开', kind: 'switch' },
      {
        key: 'program_address',
        label: '模拟器路径',
        kind: 'text',
        placeholder: '例如 D:\\MuMu\\shell\\MuMuPlayer.exe',
      },
      {
        key: 'multiEmulatorName',
        label: '多开模拟器类型',
        kind: 'select',
        optKey: 'multi_emulator_names',
      },
      { key: 'emulatorMultiInstanceNumber', label: '多开编号', kind: 'text' },
    ],
  },
];

/** 拉取下拉选项：multi_emulator_names 用中文显示名，其余原样 */
export function optEntries(f: FieldDef, m: Meta | null): [string, string][] {
  if (f.options) return f.options;
  if (!f.optKey || !m) return [];
  if (f.optKey === 'multi_emulator_names') return Object.entries(m.multi_emulator_names ?? {});
  return (m[f.optKey] ?? []).map((o) => [o, o] as [string, string]);
}
