'use strict';
/*
 * 花卷源配置（自写）
 * pans.quark.cookie：夸克登录 cookie，填了才能播夸克文件。
 * 注意：本文件若放在公开仓库，切勿填真实 cookie；
 * 优先在播放器里配置，或用环境变量 QUARK_COOKIE。
 */
const config = {
  pans: {
    quark: { cookie: '' },
    baidu: { cookie: '' },
  },
};
module.exports = config;
module.exports.default = config;
