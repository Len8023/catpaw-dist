'use strict';
/*
 * 花卷源配置（自写）
 * pans.quark.cookie：夸克登录 cookie，填了才能播夸克文件。
 * 注意：本文件若放在公开仓库，切勿填真实 cookie；
 * 优先在播放器里配置，或用环境变量 QUARK_COOKIE。
 * color：播放器主题色，结构与播放器约定一致（light/dark 两套）。
 */
const theme = (dark) => ({
  bg: '',
  bgMask: dark ? '0x50000000' : '0x50ffffff',
  primary: dark ? '0xffa8c7fa' : '0xff0b57d0',
  onPrimary: dark ? '0xff062e6f' : '0xffffffff',
  primaryContainer: dark ? '0xff0842a0' : '0xffd3e3fd',
  onPrimaryContainer: dark ? '0xffd3e3fd' : '0xff041e49',
  secondary: dark ? '0xffc2e7ff' : '0xff00639b',
  onSecondary: dark ? '0xff00344f' : '0xffffffff',
  secondaryContainer: dark ? '0xff004a77' : '0xffc2e7ff',
  onSecondaryContainer: dark ? '0xffc2e7ff' : '0xff001d35',
  tertiary: dark ? '0xffc4eed0' : '0xff146c2e',
  onTertiary: dark ? '0xff0a3818' : '0xffffffff',
  tertiaryContainer: dark ? '0xff0f5223' : '0xffc4eed0',
  onTertiaryContainer: dark ? '0xffc4eed0' : '0xff072711',
  error: dark ? '0xfff2b8b5' : '0xffb3261e',
  onError: dark ? '0xff601410' : '0xffffffff',
  errorContainer: dark ? '0xff8c1d18' : '0xfff9dedc',
  onErrorContainer: dark ? '0xfff9dedc' : '0xff410e0b',
  background: dark ? '0xff111318' : '0xfff8f9ff',
  onBackground: dark ? '0xffe2e2e9' : '0xff1a1c1e',
  surface: dark ? '0xff111318' : '0xfff8f9ff',
  onSurface: dark ? '0xffe2e2e9' : '0xff1a1c1e',
  surfaceVariant: dark ? '0xff44474f' : '0xffe0e2ec',
  onSurfaceVariant: dark ? '0xffc4c6d0' : '0xff44474f',
  inverseSurface: dark ? '0xffe2e2e9' : '0xff2f3033',
  inverseOnSurface: dark ? '0xff2f3033' : '0xfff0f0f4',
  outline: dark ? '0xff8e9099' : '0xff74777f',
  outlineVariant: dark ? '0xff44474f' : '0xffc4c6d0',
  shadow: '0xff000000',
  scrim: '0xff000000',
  inversePrimary: dark ? '0xff0b57d0' : '0xffa8c7fa',
  surfaceTint: dark ? '0xffa8c7fa' : '0xff0b57d0',
});

const config = {
  customSpiders: {
    enabled: true,
    dir: '',
    urls: [],
    strict: false,
    allowOverride: false,
    factoryTimeoutMs: 10000,
    urlTimeoutMs: 10000,
  },
  color: [{ light: theme(false), dark: theme(true) }],
  pans: {
    quark: { cookie: '' },
    baidu: { cookie: '' },
  },
};
module.exports = config;
module.exports.default = config;
