'use strict';
/*
 * 花卷源 · 自写运行时（单文件，零依赖，只用 Node 内置模块）
 *
 * 播放器加载方式（四文件 dist）：
 *   配置地址填 index.js.md5 的 URL，播放器下载 index.js / index.config.js 并校验 md5，
 *   然后 require 本文件、调用 start(config)，再访问本地服务器：
 *     GET  /full-config                  -> 站点列表
 *     POST /spider/huajuan/3/init|home|category|detail|search|play
 *     GET  /spider/huajuan/3/proxy/...   -> 网盘流代理（带 cookie 转发）
 *
 * 站点：www.hjzhencai.top（花卷，MacCMS mxpro，网盘下载站）
 * 详情页只有百度/夸克等分享链接。夸克走分享接口列文件；
 * 播放直链需要夸克登录 cookie，可在 index.config.js 的 pans.quark.cookie
 * 或环境变量 QUARK_COOKIE 里填（注意：公开仓库不要填真实 cookie，
 * 优先用播放器传给 start(config) 的配置）。
 */
const http = require('node:http');
const https = require('node:https');
const os = require('node:os');
const { URL } = require('node:url');

function lanIp() {
  const envIp = String(
    process.env.CATPAW_HOST_IP || process.env.HOST_IP || ''
  ).trim();
  if (/^\d+\.\d+\.\d+\.\d+$/.test(envIp)) return envIp;
  try {
    const ifaces = os.networkInterfaces() || {};
    for (const list of Object.values(ifaces)) {
      for (const c of list || []) {
        if (
          c &&
          !c.internal &&
          (c.family === 'IPv4' || c.family === 4) &&
          c.address &&
          !c.address.startsWith('169.254.')
        ) {
          return c.address;
        }
      }
    }
  } catch (_) {}
  return '127.0.0.1';
}

const DEFAULT_HOST = 'https://www.hjzhencai.top';
let HOST = DEFAULT_HOST;
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const CLASSES = [
  { type_id: '22', type_name: '臻彩严选' },
  { type_id: '1', type_name: '电影' },
  { type_id: '2', type_name: '剧集' },
  { type_id: '3', type_name: '动漫' },
  { type_id: '21', type_name: '综艺' },
];

let CONFIG = {};
let server = null;
let port = 0;

/* ---------------- 基础 HTTP ---------------- */
function request(url, opts = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const lib = u.protocol === 'https:' ? https : http;
    const body = opts.body == null ? null : Buffer.from(String(opts.body));
    const req = lib.request(
      {
        method: opts.method || (body ? 'POST' : 'GET'),
        hostname: u.hostname,
        port: u.port || (u.protocol === 'https:' ? 443 : 80),
        path: u.pathname + u.search,
        headers: {
          'User-Agent': UA,
          ...(body ? { 'Content-Length': body.length } : {}),
          ...(opts.headers || {}),
        },
        timeout: opts.timeout || 20000,
      },
      (res) => {
        if (
          res.statusCode >= 300 &&
          res.statusCode < 400 &&
          res.headers.location &&
          (opts.redirects == null || opts.redirects > 0)
        ) {
          res.resume();
          const next = new URL(res.headers.location, url).toString();
          resolve(request(next, { ...opts, redirects: (opts.redirects ?? 5) - 1 }));
          return;
        }
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () =>
          resolve({
            status: res.statusCode,
            headers: res.headers,
            body: Buffer.concat(chunks),
          }),
        );
      },
    );
    req.on('timeout', () => req.destroy(new Error('request timeout')));
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

async function getHtml(path) {
  const url = path.startsWith('http') ? path : HOST + path;
  const r = await request(url, { headers: { Referer: HOST + '/' } });
  if (r.status >= 400) throw new Error(`站点返回 ${r.status}`);
  return r.body.toString('utf8');
}

async function getJson(url, opts = {}) {
  const r = await request(url, opts);
  const text = r.body.toString('utf8');
  let json = null;
  try {
    json = JSON.parse(text);
  } catch (_) {}
  return { status: r.status, json, text };
}

/* ---------------- HTML 解析（正则，够用为止） ---------------- */
function decodeEntities(s) {
  return String(s || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, ' ');
}
function stripTags(s) {
  return decodeEntities(String(s || '').replace(/<[^>]*>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}
function abs(url) {
  const raw = String(url || '').trim();
  if (!raw) return '';
  if (/^https?:\/\//i.test(raw)) return raw;
  if (raw.startsWith('//')) return 'https:' + raw;
  try {
    return new URL(raw, HOST + '/').toString();
  } catch (_) {
    return raw;
  }
}

function parseCards(html) {
  const list = [];
  const seen = new Set();
  const re = /<a[^>]+href="[^"]*\/vod\/detail\/id\/(\d+)\.html"[^>]*>/g;
  let m;
  while ((m = re.exec(html))) {
    const id = m[1];
    if (seen.has(id)) continue;
    const tag = m[0];
    const windowHtml = html.slice(m.index, m.index + 1200);
    const titleAttr = tag.match(/title="([^"]+)"/);
    const titleDiv = windowHtml.match(
      /module-(?:poster|card)-item-title[^>]*>(?:<a[^>]*>)?(?:<strong>)?([^<]+)/,
    );
    const img = windowHtml.match(/<img[^>]+>/);
    const imgTag = img ? img[0] : '';
    const pic =
      (imgTag.match(/data-original="([^"]+)"/) || [])[1] ||
      (imgTag.match(/src="([^"]+)"/) || [])[1] ||
      '';
    const alt = (imgTag.match(/alt="([^"]+)"/) || [])[1] || '';
    const note = windowHtml.match(/module-item-note[^>]*>([^<]+)</);
    const name = decodeEntities(
      (titleAttr && titleAttr[1]) || (titleDiv && titleDiv[1]) || alt || '',
    ).trim();
    if (!name) continue;
    seen.add(id);
    list.push({
      vod_id: id,
      vod_name: name,
      vod_pic: abs(pic),
      vod_remarks: note ? stripTags(note[1]) : '',
    });
  }
  return list;
}

function pageCountOf(html, page, count) {
  let max = page;
  const re = /\/page\/(\d+)\.html/g;
  let m;
  while ((m = re.exec(html))) max = Math.max(max, parseInt(m[1], 10) || page);
  if (max === page && count >= 30) max = page + 1;
  return max;
}

function isShareUrl(url) {
  return /magnet:|pan\.quark\.cn|drive\.uc\.cn|aliyundrive\.com|alipan\.com|pan\.baidu\.com|cloud\.189\.cn|115\.com|123pan\.com|pan\.xunlei\.com/i.test(
    String(url || ''),
  );
}
function extractShareUrls(html) {
  const set = new Set();
  const re = /href="([^"]+)"/g;
  let m;
  while ((m = re.exec(html))) {
    const href = decodeEntities(m[1]).trim();
    if (isShareUrl(href)) set.add(href);
  }
  const plain = html.match(/https?:\/\/[^\s"'<>，。；、]+/g) || [];
  for (const u of plain) if (isShareUrl(u)) set.add(decodeEntities(u));
  return [...set];
}

/* ---------------- 夸克网盘 ---------------- */
function quarkCookie() {
  return (
    process.env.QUARK_COOKIE ||
    CONFIG?.pans?.quark?.cookie ||
    CONFIG?.quark?.cookie ||
    ''
  );
}
function parseQuarkShare(url) {
  const m = String(url).match(/pan\.quark\.cn\/s\/([A-Za-z0-9]+)/);
  if (!m) return null;
  const pwd = String(url).match(/[?&](?:pwd|passcode)=([A-Za-z0-9]+)/);
  return { pwdId: m[1], passcode: pwd ? pwd[1] : '' };
}
async function quarkToken(pwdId, passcode) {
  const { status, json } = await getJson(
    'https://drive-h.quark.cn/1/clouddrive/share/sharepage/token?pr=ucpro&fr=pc',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pwd_id: pwdId, passcode: passcode || '' }),
    },
  );
  if (status !== 200 || !json?.data?.stoken) {
    throw new Error(json?.message || `夸克分享接口 ${status}`);
  }
  return json.data.stoken;
}
async function quarkList(pwdId, stoken, pdirFid) {
  const u =
    'https://drive-h.quark.cn/1/clouddrive/share/sharepage/detail?pr=ucpro&fr=pc' +
    `&pwd_id=${encodeURIComponent(pwdId)}&stoken=${encodeURIComponent(stoken)}` +
    `&pdir_fid=${encodeURIComponent(pdirFid || '0')}&_page=1&_size=100` +
    '&_fetch_banner=0&_fetch_share=0&_fetch_total=1';
  const { status, json } = await getJson(u);
  if (status !== 200 || !Array.isArray(json?.data?.list)) {
    throw new Error(json?.message || `夸克文件列表 ${status}`);
  }
  return json.data.list;
}
const VIDEO_EXT = /\.(mp4|mkv|avi|mov|wmv|flv|ts|m3u8|rmvb|webm)$/i;
async function quarkFiles(shareUrl, depth = 0) {
  const share = parseQuarkShare(shareUrl);
  if (!share) return [];
  const stoken = await quarkToken(share.pwdId, share.passcode);
  const out = [];
  async function walk(pdir, d) {
    const list = await quarkList(share.pwdId, stoken, pdir);
    for (const f of list) {
      if (f.dir) {
        if (d < 3) await walk(f.fid, d + 1);
      } else if (VIDEO_EXT.test(f.file_name || '')) {
        out.push({
          fid: f.fid,
          name: f.file_name,
          size: f.size || 0,
          token: f.share_fid_token || '',
        });
      }
    }
  }
  await walk('0', depth);
  out.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN', { numeric: true }));
  return out.map((f) => ({ ...f, pwdId: share.pwdId, stoken }));
}
async function quarkDownloadUrl(fid) {
  const cookie = quarkCookie();
  if (!cookie) return '';
  const { status, json } = await getJson(
    'https://drive-h.quark.cn/1/clouddrive/file/download?pr=ucpro&fr=pc',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ fids: [fid] }),
    },
  );
  if (status !== 200) return '';
  const item = Array.isArray(json?.data) ? json.data[0] : json?.data;
  return item?.download_url || item?.url || '';
}

/* ---------------- 源接口 ---------------- */
function pageOf(v) {
  const p = parseInt(v, 10);
  return Number.isFinite(p) && p > 0 ? p : 1;
}

async function home() {
  let list = [];
  try {
    list = parseCards(await getHtml('/')).slice(0, 36);
  } catch (_) {}
  return { class: CLASSES, filters: {}, list };
}

async function category(body) {
  const page = pageOf(body.page);
  const tid = String(body.id || '1').trim() || '1';
  const html = await getHtml(
    `/index.php/vod/show/id/${encodeURIComponent(tid)}/page/${page}.html`,
  );
  const list = parseCards(html);
  const pagecount = pageCountOf(html, page, list.length);
  return { page, pagecount, limit: 40, total: pagecount * 40, list };
}

async function search(body) {
  const page = pageOf(body.page);
  const wd = String(body.wd || '').trim();
  if (!wd) return { page, pagecount: page, limit: 30, total: 0, list: [] };
  const html = await getHtml(
    `/index.php/vod/search/wd/${encodeURIComponent(wd)}/page/${page}.html`,
  );
  const list = parseCards(html);
  const pagecount = pageCountOf(html, page, list.length);
  return { page, pagecount, limit: 30, total: pagecount * 30, list };
}

async function detail(body, req) {
  const ids = Array.isArray(body.id) ? body.id : [body.id];
  const list = [];
  for (const rawId of ids.filter(Boolean)) {
    const id = String(rawId).replace(/\D/g, '') || String(rawId);
    const html = await getHtml(`/index.php/vod/detail/id/${encodeURIComponent(id)}.html`);
    const h1 = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/);
    const titleTag = html.match(/<title>([\s\S]*?)<\/title>/);
    const name = h1
      ? stripTags(h1[1])
      : stripTags(titleTag ? titleTag[1] : '').replace(/详情介绍.*$/, '');
    const poster = html.match(
      /module-info-poster[\s\S]{0,600}?<img[^>]+(?:data-original|src)="([^"]+)"/,
    );
    const desc = html.match(/name="description" content="([^"]*)"/);
    const info = {};
    const infoRe =
      /module-info-item-title[^>]*>([^<]+)<\/span>([\s\S]*?)<\/div>/g;
    let im;
    while ((im = infoRe.exec(html))) {
      info[im[1].trim().replace(/[：:]$/, '')] = stripTags(im[2]);
    }
    const tags = [...html.matchAll(/module-info-tag-link">([\s\S]*?)<\/div>/g)]
      .map((x) => stripTags(x[1]).replace(/\s*\/\s*$/, ''))
      .filter(Boolean);
    const year = tags.find((t) => /^\d{4}$/.test(t)) || '';
    const rest = tags.filter((t) => t !== year);

    const vod = {
      vod_id: id,
      vod_name: name,
      vod_pic: abs(poster ? poster[1] : ''),
      vod_remarks: info['备注'] || info['集数'] || '',
      vod_content: desc
        ? decodeEntities(desc[1]).replace(/^[^：:]{0,40}剧情[:：]/, '').trim()
        : '',
      vod_year: year,
      vod_area: rest[0] || '',
      vod_actor: (info['主演'] || '').replace(/\s*\/\s*$/, ''),
      vod_director: (info['导演'] || '').replace(/\s*\/\s*$/, ''),
      vod_class: rest[1] || '',
      vod_play_from: '',
      vod_play_url: '',
    };

    const shareUrls = extractShareUrls(html);
    const froms = [];
    const urls = [];
    for (const shareUrl of shareUrls) {
      if (/pan\.quark\.cn/.test(shareUrl)) {
        try {
          const files = await quarkFiles(shareUrl);
          if (files.length) {
            froms.push('夸克网盘');
            urls.push(
              files
                .map(
                  (f) =>
                    `${f.name.replace(/[$#]/g, ' ')}$quark|${f.pwdId}|${f.fid}`,
                )
                .join('#'),
            );
            continue;
          }
        } catch (_) {}
      }
      const label = /pan\.baidu\.com/.test(shareUrl)
        ? '百度网盘'
        : /pan\.quark\.cn/.test(shareUrl)
          ? '夸克网盘'
          : '网盘链接';
      froms.push(label);
      urls.push(`打开链接$${shareUrl}`);
    }
    vod.vod_play_from = froms.join('$$$');
    vod.vod_play_url = urls.join('$$$');
    list.push(vod);
  }
  return { list };
}

async function play(body, req) {
  const id = String(body.id || '').trim();
  if (id.startsWith('quark|')) {
    const [, , fid] = id.split('|');
    const url = await quarkDownloadUrl(fid).catch(() => '');
    if (url) {
      const host = req.headers.host || `127.0.0.1:${port}`;
      return {
        parse: 0,
        url: `http://${host}/spider/huajuan/3/proxy/quark/${encodeURIComponent(fid)}`,
        header: {},
      };
    }
    return {
      parse: 0,
      url: '',
      msg: '夸克播放需要登录 cookie：到「设」配置里填入夸克 cookie 后再试',
    };
  }
  if (/^https?:\/\//.test(id)) return { parse: 1, url: id, header: {} };
  return { parse: 0, url: '', msg: '没有可播放地址' };
}

/* ---------------- 二维码生成（byte 模式，纠错等级 M，版本 1-10） ---------------- */
const zlib = require('node:zlib');
const QR_EC_M = [
  null,
  { ec: 10, g: [[1, 16]] },
  { ec: 16, g: [[1, 28]] },
  { ec: 26, g: [[1, 44]] },
  { ec: 18, g: [[2, 32]] },
  { ec: 24, g: [[2, 43]] },
  { ec: 16, g: [[4, 27]] },
  { ec: 18, g: [[4, 31]] },
  { ec: 22, g: [[2, 38], [2, 39]] },
  { ec: 22, g: [[3, 36], [2, 37]] },
  { ec: 26, g: [[4, 43], [1, 44]] },
];
const QR_ALIGN = [
  null, [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34],
  [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50],
];
const QR_REMAINDER = [0, 0, 7, 7, 7, 7, 0, 0, 0, 0, 0];
const GF_EXP = new Array(512);
const GF_LOG = new Array(256);
{
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
}
function gfMul(a, b) {
  return a && b ? GF_EXP[GF_LOG[a] + GF_LOG[b]] : 0;
}
function rsGenerator(deg) {
  let poly = [1];
  for (let i = 0; i < deg; i++) {
    const next = new Array(poly.length + 1).fill(0);
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= gfMul(poly[j], GF_EXP[i]);
      next[j + 1] ^= poly[j];
    }
    poly = next;
  }
  return poly; // 低次在前
}
function rsRemainder(data, gen) {
  const deg = gen.length - 1;
  const res = new Array(deg).fill(0);
  for (const b of data) {
    const factor = b ^ res.shift();
    res.push(0);
    for (let i = 0; i < deg; i++) {
      res[i] ^= gfMul(gen[deg - 1 - i], factor);
    }
  }
  return res;
}
function qrMatrix(text) {
  const bytes = [...Buffer.from(text, 'utf8')];
  let version = 0;
  let spec = null;
  for (let v = 1; v <= 10; v++) {
    const s = QR_EC_M[v];
    const dataCw = s.g.reduce((a, [n, d]) => a + n * d, 0);
    const lenBits = v <= 9 ? 8 : 16;
    if (4 + lenBits + bytes.length * 8 <= dataCw * 8) {
      version = v;
      spec = s;
      break;
    }
  }
  if (!version) throw new Error('二维码内容太长');
  const dataCwTotal = spec.g.reduce((a, [n, d]) => a + n * d, 0);
  // 位流
  const bits = [];
  const push = (val, len) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >> i) & 1);
  };
  push(0b0100, 4);
  push(bytes.length, version <= 9 ? 8 : 16);
  for (const b of bytes) push(b, 8);
  const cap = dataCwTotal * 8;
  push(0, Math.min(4, cap - bits.length));
  while (bits.length % 8) bits.push(0);
  const data = [];
  for (let i = 0; i < bits.length; i += 8) {
    data.push(bits.slice(i, i + 8).reduce((a, b) => (a << 1) | b, 0));
  }
  for (let i = 0; data.length < dataCwTotal; i++) {
    data.push(i % 2 ? 0x11 : 0xec);
  }
  // 分块 + 纠错 + 交织
  const blocks = [];
  let off = 0;
  const gen = rsGenerator(spec.ec);
  for (const [count, dcw] of spec.g) {
    for (let i = 0; i < count; i++) {
      const block = data.slice(off, off + dcw);
      off += dcw;
      blocks.push({ data: block, ec: rsRemainder(block, gen) });
    }
  }
  const finalBits = [];
  const maxData = Math.max(...blocks.map((b) => b.data.length));
  for (let i = 0; i < maxData; i++) {
    for (const b of blocks) if (i < b.data.length) pushByte(finalBits, b.data[i]);
  }
  for (let i = 0; i < spec.ec; i++) {
    for (const b of blocks) pushByte(finalBits, b.ec[i]);
  }
  for (let i = 0; i < QR_REMAINDER[version]; i++) finalBits.push(0);

  const size = version * 4 + 17;
  const mod = Array.from({ length: size }, () => new Array(size).fill(null));
  const set = (x, y, v) => {
    if (x >= 0 && x < size && y >= 0 && y < size) mod[y][x] = v;
  };
  const finder = (x0, y0) => {
    for (let dy = -1; dy <= 7; dy++) {
      for (let dx = -1; dx <= 7; dx++) {
        const x = x0 + dx;
        const y = y0 + dy;
        if (x < 0 || x >= size || y < 0 || y >= size) continue;
        const inOuter = dx >= 0 && dx <= 6 && dy >= 0 && dy <= 6;
        const ring = inOuter && (dx === 0 || dx === 6 || dy === 0 || dy === 6);
        const core = dx >= 2 && dx <= 4 && dy >= 2 && dy <= 4;
        mod[y][x] = ring || core ? 1 : 0;
      }
    }
  };
  finder(0, 0);
  finder(size - 7, 0);
  finder(0, size - 7);
  // 对齐图案
  const centers = QR_ALIGN[version];
  for (const cy of centers) {
    for (const cx of centers) {
      if (
        (cx === centers[0] && cy === centers[0]) ||
        (cx === centers[centers.length - 1] && cy === centers[0]) ||
        (cx === centers[0] && cy === centers[centers.length - 1])
      ) {
        continue;
      }
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          mod[cy + dy][cx + dx] =
            Math.max(Math.abs(dx), Math.abs(dy)) === 1 ? 0 : 1;
        }
      }
    }
  }
  // 时序
  for (let i = 8; i < size - 8; i++) {
    if (mod[6][i] === null) mod[6][i] = i % 2 === 0 ? 1 : 0;
    if (mod[i][6] === null) mod[i][6] = i % 2 === 0 ? 1 : 0;
  }
  // 暗模块 + 格式信息预留
  set(8, size - 8, 1);
  for (let i = 0; i < 9; i++) {
    if (mod[8][i] === null) mod[8][i] = 0;
    if (mod[i][8] === null) mod[i][8] = 0;
  }
  for (let i = 0; i < 8; i++) {
    if (mod[8][size - 1 - i] === null) mod[8][size - 1 - i] = 0;
    if (mod[size - 1 - i][8] === null) mod[size - 1 - i][8] = 0;
  }
  // 版本信息（>=7）
  if (version >= 7) {
    let rem = version;
    for (let i = 0; i < 12; i++) {
      rem = (rem << 1) ^ (((rem >> 11) & 1) * 0x1f25);
    }
    const vbits = (version << 12) | (rem & 0xfff);
    for (let i = 0; i < 18; i++) {
      const bit = (vbits >> i) & 1;
      mod[Math.floor(i / 3)][size - 11 + (i % 3)] = bit;
      mod[size - 11 + (i % 3)][Math.floor(i / 3)] = bit;
    }
  }
  // 数据填充（掩码 0: (r+c)%2==0）
  let bitIdx = 0;
  let upward = true;
  for (let col = size - 1; col > 0; col -= 2) {
    if (col === 6) col = 5;
    for (let i = 0; i < size; i++) {
      const row = upward ? size - 1 - i : i;
      for (const c of [col, col - 1]) {
        if (mod[row][c] === null) {
          let bit = bitIdx < finalBits.length ? finalBits[bitIdx++] : 0;
          if ((row + c) % 2 === 0) bit ^= 1;
          mod[row][c] = bit;
        }
      }
    }
    upward = !upward;
  }
  // 格式信息：EC M = 00，掩码 0
  const fmtData = (0b00 << 3) | 0;
  let frem = fmtData;
  for (let i = 0; i < 10; i++) {
    frem = (frem << 1) ^ (((frem >> 9) & 1) * 0x537);
  }
  const fmt = ((fmtData << 10) | (frem & 0x3ff)) ^ 0x5412;
  const fmtBit = (i) => (fmt >> i) & 1;
  for (let i = 0; i < 6; i++) mod[i][8] = fmtBit(i);
  mod[7][8] = fmtBit(6);
  mod[8][8] = fmtBit(7);
  mod[8][7] = fmtBit(8);
  for (let i = 9; i < 15; i++) mod[8][14 - i] = fmtBit(i);
  for (let i = 0; i < 8; i++) mod[8][size - 1 - i] = fmtBit(i);
  for (let i = 8; i < 15; i++) mod[size - 15 + i][8] = fmtBit(i);
  set(8, size - 8, 1);
  return mod;
}
function pushByte(arr, b) {
  for (let i = 7; i >= 0; i--) arr.push((b >> i) & 1);
}
function qrPng(text, scale = 8, border = 2) {
  const mod = qrMatrix(text);
  const size = mod.length;
  const dim = (size + border * 2) * scale;
  const raw = Buffer.alloc(dim * (dim + 1));
  for (let y = 0; y < dim; y++) {
    const rowOff = y * (dim + 1);
    raw[rowOff] = 0;
    const my = Math.floor(y / scale) - border;
    for (let x = 0; x < dim; x++) {
      const mx = Math.floor(x / scale) - border;
      const dark =
        my >= 0 && my < size && mx >= 0 && mx < size && mod[my][mx] === 1;
      raw[rowOff + 1 + x] = dark ? 0 : 255;
    }
  }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(td) >>> 0);
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(dim, 0);
  ihdr.writeUInt32BE(dim, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 0; // grayscale
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return c ^ 0xffffffff;
}

/* ---------------- 服务器 ---------------- */
const SITES = [
  {
    key: 'nodejs_huajuan',
    name: '「盘」花卷',
    type: 3,
    api: '/spider/huajuan/3',
    searchable: 1,
    quickSearch: 1,
    filterable: 0,
  },
  {
    key: 'nodejs_baseset',
    name: '「设」配置',
    type: 3,
    api: '/spider/baseset/3',
    searchable: 0,
    quickSearch: 0,
    filterable: 0,
  },
];

/* ---------------- 用户配置（cookie 等）持久化 ---------------- */
const fs = require('node:fs');
const pathMod = require('node:path');
function configFile() {
  const dir = process.env.NODE_PATH || '.';
  return pathMod.join(dir, 'huajuan-config.json');
}
const PAN_FIELDS = [
  ['quark', '夸克 cookie', 'pan.quark.cn 登录后复制'],
  ['uc', 'UC cookie', 'drive.uc.cn 登录后复制'],
  ['baidu', '百度 cookie', 'pan.baidu.com 登录后复制'],
];
function loadUserConfig() {
  try {
    const data = JSON.parse(fs.readFileSync(configFile(), 'utf8'));
    if (data && typeof data === 'object') {
      CONFIG.pans = CONFIG.pans || {};
      for (const [name] of PAN_FIELDS) {
        const v = data[name + 'Cookie'];
        if (v) CONFIG.pans[name] = { ...(CONFIG.pans[name] || {}), cookie: v };
      }
      if (data.siteHost && /^https?:\/\//.test(data.siteHost)) {
        HOST = data.siteHost.replace(/\/+$/, '');
      }
    }
  } catch (_) {}
}
function saveUserConfig() {
  const data = { siteHost: HOST };
  for (const [name] of PAN_FIELDS) {
    data[name + 'Cookie'] =
      (CONFIG.pans && CONFIG.pans[name] && CONFIG.pans[name].cookie) || '';
  }
  try {
    fs.writeFileSync(configFile(), JSON.stringify(data, null, 2));
    return true;
  } catch (_) {
    return false;
  }
}
function cookieStatus(name) {
  const c =
    (CONFIG.pans && CONFIG.pans[name] && CONFIG.pans[name].cookie) || '';
  return c ? `已填写（${c.length} 字符）` : '未填写';
}


/* ---------------- 站点健康检测 ---------------- */
let siteHealth = { ok: null, checkedAt: 0, msg: '未检测' };
async function probeHost(host) {
  const started = Date.now();
  try {
    const r = await request(host + '/', {
      headers: { Referer: host + '/' },
      timeout: 12000,
    });
    const html = r.body.toString('utf8');
    const looksRight =
      /module-poster-item|module-card-item|vod\/detail|花卷/.test(html);
    return {
      ok: r.status < 400 && looksRight,
      status: r.status,
      ms: Date.now() - started,
      msg:
        r.status >= 400
          ? `站点返回 ${r.status}`
          : looksRight
            ? '站点正常'
            : '能打开但不像花卷站（页面结构不对）',
    };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      ms: Date.now() - started,
      msg: '连不上：' + String(err && err.message ? err.message : err),
    };
  }
}
async function checkSiteHealth(force) {
  const now = Date.now();
  if (!force && siteHealth.checkedAt && now - siteHealth.checkedAt < 10 * 60 * 1000) {
    return siteHealth;
  }
  const r = await probeHost(HOST);
  siteHealth = { ...r, host: HOST, checkedAt: now };
  if (!r.ok) console.error('[huajuan] 站点检测失败', HOST, r.msg);
  return siteHealth;
}

function sendJson(res, obj, status = 200) {
  const data = Buffer.from(JSON.stringify(obj));
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': data.length,
    'Cache-Control': 'no-store',
  });
  res.end(data);
}

async function handle(req, res) {
  const u = new URL(req.url, 'http://127.0.0.1');
  const path = u.pathname.replace(/\/+$/, '') || '/';

  if (req.method === 'GET' && path === '/check') {
    return sendJson(res, { run: true });
  }
  if (
    req.method === 'GET' &&
    (path === '/full-config' || path === '/config')
  ) {
    const base = `http://127.0.0.1:${port}`;
    return sendJson(res, {
      video: {
        sites: SITES,
        danmuSearchUrl: `${base}/website/danmu/fe`,
        homePageUrl: `${base}/homepage`,
        searchSuggestionUrl: `${base}/search-suggest`,
      },
      read: { sites: [] },
      comic: { sites: [] },
      music: { sites: [] },
      pan: { sites: [] },
      color: Array.isArray(CONFIG.color) ? CONFIG.color : [],
    });
  }
  if (req.method === 'GET' && (path === '/website' || (path.startsWith('/website/') && path !== '/website/health'))) {
    const fieldHtml = PAN_FIELDS.map(
      ([name, label, tip]) => `
      <div class="field">
        <div class="frow"><span>${label}</span><span class="st" id="st-${name}">${cookieStatus(name)}</span></div>
        <textarea id="${name}" placeholder="粘贴${label}（${tip}）"></textarea>
        <div class="btnrow">
          ${name === 'quark' ? '<button class="ghost" onclick="testCookie()">检测 cookie</button>' : ''}
          <button class="ghost" onclick="clearField('${name}')">清除</button>
        </div>
      </div>`
    ).join('');
    const html = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>花卷源配置</title>
<style>
*{box-sizing:border-box}
body{font-family:-apple-system,sans-serif;margin:0;padding:20px 16px 40px;background:#0f1115;color:#e2e2e9}
h2{margin:0;font-size:22px}
.sub{color:#9aa0a6;font-size:13px;margin:6px 0 18px;line-height:1.6}
.card{background:#171a21;border:1px solid #262b36;border-radius:14px;padding:16px;margin-bottom:14px}
.card h3{margin:0 0 4px;font-size:16px}
.card .desc{color:#9aa0a6;font-size:12px;line-height:1.6;margin-bottom:12px}
.frow{display:flex;justify-content:space-between;align-items:center;margin:14px 0 6px;font-size:14px}
.st{color:#a8c7fa;font-size:12px}
textarea{width:100%;min-height:76px;border-radius:10px;border:1px solid #333a47;background:#10131a;color:#e2e2e9;padding:10px;font-size:13px;resize:vertical}
textarea.one{min-height:44px}
button{padding:11px 16px;border:0;border-radius:10px;background:#0b57d0;color:#fff;font-size:15px}
button.ghost{background:#1c2029;border:1px solid #333a47;color:#c4c6d0;font-size:13px;padding:8px 12px}
.btnrow{display:flex;gap:8px;margin-top:8px}
.save{width:100%;padding:14px;font-size:16px;margin-top:4px}
#msg{margin-top:14px;font-size:14px;line-height:1.6;min-height:20px}
.ok{color:#c4eed0}.bad{color:#f2b8b5}
.dot{display:inline-block;width:8px;height:8px;border-radius:50%;background:#9aa0a6;margin-right:6px}
</style></head><body>
<h2>花卷源配置</h2>
<div class="sub">配置只保存在本机，不上传。保存后立即生效，回到播放器重新进入详情页即可。</div>

<div class="card">
  <h3>站点</h3>
  <div class="desc">源站失效/换域名时改这里。保存前会自动检测新站可用性，验不过不会保存。</div>
  <div class="frow"><span>站点地址</span><span class="st" id="health"><span class="dot"></span>检测中…</span></div>
  <textarea id="siteHost" class="one" placeholder="https://www.hjzhencai.top">${HOST}</textarea>
  <div class="btnrow"><button class="ghost" onclick="testHost()">检测站点</button></div>
</div>

<div class="card">
  <h3>网盘账号</h3>
  <div class="desc">花卷详情页是网盘分享链接。填入登录 cookie 后才能取直链播放；当前实际使用夸克，UC/百度为预留。留空保存不会清除已填内容，清除请点对应按钮。</div>
  ${fieldHtml}
</div>

<button class="save" onclick="save()">保存全部</button>
<div id="msg"></div>

<script>
const $=id=>document.getElementById(id);
function show(text,ok){const m=$('msg');m.textContent=text;m.className=ok?'ok':'bad';}
async function loadHealth(){
  try{
    const j=await (await fetch('/website/health')).json();
    $('health').innerHTML='<span class="dot" style="background:'+(j.ok?'#34a853':'#d93025')+'"></span>'+(j.ok?'正常':'失效')+' · '+j.msg+'（'+j.ms+'ms）';
  }catch(e){$('health').textContent='检测失败';}
}
async function testHost(){
  const host=$('siteHost').value.trim();
  show('正在检测 '+host+' …',true);
  const r=await fetch('/website/test-host',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({host})});
  const j=await r.json().catch(()=>({}));
  show(j.msg||'检测失败',!!j.ok);
}
async function testCookie(){
  show('正在检测夸克 cookie …',true);
  const cookie=$('quark').value.trim();
  const r=await fetch('/website/test-cookie',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({cookie})});
  const j=await r.json().catch(()=>({}));
  show(j.msg||'检测失败',!!j.ok);
}
async function clearField(name){
  if(!confirm('确定清除已保存的 '+name+' cookie？'))return;
  const body={};body[name+'Cookie']=' ';
  const r=await fetch('/website/save',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  const j=await r.json().catch(()=>({}));
  show(j.ok?'已清除':'清除失败',!!j.ok);
  if(j.ok)setTimeout(()=>location.reload(),700);
}
async function save(){
  const body={siteHost:$('siteHost').value.trim()};
  for(const n of ['quark','uc','baidu'])body[n+'Cookie']=$(n).value;
  show('保存中…',true);
  const r=await fetch('/website/save',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  const j=await r.json().catch(()=>({}));
  show(j.msg||'保存失败',!!j.ok);
  if(j.ok)setTimeout(()=>location.reload(),900);
}
loadHealth();
</script></body></html>`;
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end(html);
  }
  if (req.method === 'GET' && path === '/website/health') {
    return sendJson(res, await checkSiteHealth(false));
  }
  if (req.method === 'POST' && path === '/website/test-cookie') {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    let body = {};
    try {
      body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
    } catch (_) {}
    const cookie =
      String(body.cookie || '').trim() ||
      (CONFIG.pans && CONFIG.pans.quark && CONFIG.pans.quark.cookie) ||
      '';
    if (!cookie) return sendJson(res, { ok: false, msg: '还没有填夸克 cookie' });
    try {
      const r = await request(
        'https://drive-h.quark.cn/1/clouddrive/config?pr=ucpro&fr=pc',
        { headers: { Cookie: cookie }, timeout: 12000 }
      );
      const j = JSON.parse(r.body.toString('utf8') || '{}');
      const ok = r.status < 400 && j.status !== 401;
      return sendJson(res, {
        ok,
        msg: ok
          ? '夸克 cookie 有效，已登录'
          : '夸克 cookie 无效或已过期，请重新登录后复制',
      });
    } catch (err) {
      return sendJson(res, {
        ok: false,
        msg: '检测失败：' + String(err && err.message ? err.message : err),
      });
    }
  }
  if (req.method === 'POST' && path === '/website/test-host') {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    let body = {};
    try {
      body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
    } catch (_) {}
    let host = String(body.host || '').trim().replace(/\/+$/, '');
    if (host && !/^https?:\/\//.test(host)) host = 'https://' + host;
    if (!host) return sendJson(res, { ok: false, msg: '请先填站点地址' });
    const r = await probeHost(host);
    return sendJson(res, {
      ...r,
      host,
      msg: r.ok
        ? `新站可用（${r.ms}ms），点保存后立即生效`
        : `新站不可用：${r.msg}`,
    });
  }
  if (req.method === 'POST' && path === '/website/save') {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    let body = {};
    try {
      body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
    } catch (_) {}
    CONFIG.pans = CONFIG.pans || {};
    const apply = (name, val) => {
      if (typeof val !== 'string' || val === '') return;
      const v = val.trim();
      CONFIG.pans[name] = { ...(CONFIG.pans[name] || {}), cookie: v };
    };
    for (const [name] of PAN_FIELDS) apply(name, body[name + 'Cookie']);
    let hostMsg = '';
    if (typeof body.siteHost === 'string' && body.siteHost.trim()) {
      let host = body.siteHost.trim().replace(/\/+$/, '');
      if (!/^https?:\/\//.test(host)) host = 'https://' + host;
      if (host !== HOST) {
        const probe = await probeHost(host);
        if (!probe.ok) {
          return sendJson(res, {
            ok: false,
            msg: `新站检测未通过（${probe.msg}），未保存。先点「检测站点」确认可用再保存`,
          });
        }
        HOST = host;
        siteHealth = { ok: true, host: HOST, checkedAt: Date.now(), msg: '站点正常', ms: probe.ms, status: probe.status };
        hostMsg = '，新站已生效';
      }
    }
    const persisted = saveUserConfig();
    return sendJson(res, {
      ok: true,
      msg: persisted
        ? '已保存' + hostMsg + '，重新进入详情页即可播放'
        : '已保存到内存（本机文件写入失败，重启后需重填）',
    });
  }
  const basesetProxy = path.match(/^\/spider\/baseset\/3\/proxy\/(.+)$/);
  if (req.method === 'GET' && basesetProxy) {
    let target = '';
    try {
      target = Buffer.from(
        decodeURIComponent(basesetProxy[1]),
        'base64'
      ).toString('utf8');
    } catch (_) {}
    if (!/^https?:\/\//.test(target)) {
      return sendJson(res, { code: 1, msg: 'bad target' }, 400);
    }
    const png = qrPng(target);
    res.writeHead(200, {
      'Content-Type': 'image/png',
      'Content-Length': png.length,
      'Cache-Control': 'no-store',
    });
    return res.end(png);
  }
  const basesetMatch = path.match(/^\/spider\/baseset\/3\/(\w+)$/);
  if (req.method === 'POST' && basesetMatch) {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const action = basesetMatch[1];
    const host = req.headers.host || `127.0.0.1:${port}`;
    const websiteUrl = `http://${host}/website`;
    if (action === 'init') return sendJson(res, {});
    if (action === 'home' || action === 'homeVod') {
      return sendJson(res, {
        class: [{ type_id: 'setting', type_name: websiteUrl }],
        list: [],
      });
    }
    if (action === 'category') {
      const qrUrl =
        `http://${host}/spider/baseset/3/proxy/` +
        Buffer.from(websiteUrl).toString('base64');
      return sendJson(res, {
        page: 1,
        pagecount: 1,
        limit: 1,
        total: 1,
        list: [
          {
            vod_id: 'openInternalWebsite',
            vod_name: '通用配置',
            vod_pic: qrUrl,
            vod_remarks: '点开配置网盘 cookie',
          },
        ],
      });
    }
    if (action === 'detail') {
      let id = '';
      try {
        id = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}').id || '';
      } catch (_) {}
      if (id === 'openInternalWebsite') {
        if (typeof globalThis.messageToDart === 'function') {
          await globalThis
            .messageToDart({
              action: 'openInternalWebview',
              opt: { url: websiteUrl },
            })
            .catch(() => {});
        }
      }
      return sendJson(res, { list: [{ vod_name: '', vod_content: '' }] });
    }
    return sendJson(res, {});
  }
  if (req.method === 'GET' && path === '/') {
    return sendJson(res, { code: 0, name: '花卷源', sites: SITES });
  }
  if (req.method === 'GET' && path === '/search-suggest') {
    return sendJson(res, []);
  }
  if (req.method === 'GET' && path === '/homepage') {
    return sendJson(res, { code: 0, data: {} });
  }

  const proxyMatch = path.match(/^\/spider\/huajuan\/3\/proxy\/quark\/(.+)$/);
  if (req.method === 'GET' && proxyMatch) {
    const fid = decodeURIComponent(proxyMatch[1]);
    const url = await quarkDownloadUrl(fid).catch(() => '');
    if (!url) return sendJson(res, { code: 1, msg: '夸克直链获取失败' }, 502);
    const headers = { 'User-Agent': UA };
    if (req.headers.range) headers.Range = req.headers.range;
    const upstream = await request(url, { headers, redirects: 5 }).catch(() => null);
    if (!upstream) return sendJson(res, { code: 1, msg: '上游请求失败' }, 502);
    const outHeaders = { 'Content-Type': 'video/mp4' };
    for (const h of ['content-length', 'content-range', 'accept-ranges']) {
      if (upstream.headers[h]) outHeaders[h] = upstream.headers[h];
    }
    res.writeHead(upstream.status, outHeaders);
    return res.end(upstream.body);
  }

  const actionMatch = path.match(/^\/spider\/huajuan\/3\/(\w+)$/);
  if (req.method === 'POST' && actionMatch) {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    let body = {};
    try {
      body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
    } catch (_) {}
    const action = actionMatch[1];
    try {
      if (action === 'init') return sendJson(res, {});
      if (action === 'home' || action === 'homeVod') return sendJson(res, await home(body));
      if (action === 'category') return sendJson(res, await category(body));
      if (action === 'detail') return sendJson(res, await detail(body, req));
      if (action === 'search') return sendJson(res, await search(body));
      if (action === 'play') return sendJson(res, await play(body, req));
      return sendJson(res, { code: 1, msg: `未知接口 ${action}` }, 404);
    } catch (err) {
      const msg = String(err && err.message ? err.message : err);
      checkSiteHealth(true).catch(() => {});
      return sendJson(
        res,
        {
          code: 1,
          msg,
          class: CLASSES,
          list: [
            {
              vod_id: 'site-down',
              vod_name: `站点可能失效（${HOST}），到「设」配置换新站地址`,
              vod_pic: '',
              vod_remarks: msg,
            },
          ],
        },
        200,
      );
    }
  }

  return sendJson(res, { code: 1, msg: 'not found' }, 404);
}

async function start(config) {
  CONFIG =
    config && typeof config === 'object'
      ? config.default && typeof config.default === 'object'
        ? { ...config, ...config.default }
        : config
      : {};
  loadUserConfig();
  checkSiteHealth(true).catch(() => {});
  if (server) return server;
  const handler = (req, res) => {
    handle(req, res).catch((err) => {
      try {
        sendJson(res, { code: 1, msg: String(err) }, 500);
      } catch (_) {}
    });
  };
  // 播放器会注入 catServerFactory，用它建服务器才能被播放器接管/探测；
  // 独立运行时退回 Node 内置 http。
  const factory =
    typeof globalThis.catServerFactory === 'function'
      ? globalThis.catServerFactory
      : null;
  server = factory ? factory(handler) : http.createServer(handler);
  // 与参考实现一致：messageToDart 通过播放器 Dart 服务器端口发 /msg
  const messageToDart = async (msg) => {
    try {
      if (typeof globalThis.catDartServerPort !== 'function') return null;
      const p = globalThis.catDartServerPort();
      if (!p) return null;
      const r = await request(`http://127.0.0.1:${p}/msg`, {
        method: 'POST',
        body: JSON.stringify(msg),
        headers: { 'Content-Type': 'application/json' },
        timeout: 5000,
      });
      const text = r.body.toString('utf8');
      try {
        return JSON.parse(text);
      } catch (_) {
        return text;
      }
    } catch (err) {
      console.error(err);
      return null;
    }
  };
  globalThis.messageToDart = messageToDart;
  try {
    server.messageToDart = messageToDart;
  } catch (_) {}
  // 启动握手（不阻塞监听）
  messageToDart({ action: 'queryProfile' }).catch(() => {});
  try {
    const origAddress =
      typeof server.address === 'function' ? server.address.bind(server) : null;
    server.address = () => {
      let a = null;
      try {
        a = origAddress ? origAddress() : null;
      } catch (_) {}
      const p = (a && a.port) || port;
      return {
        ...(a || {}),
        port: p,
        url: `http://${lanIp()}:${p}`,
        dynamic: 'js2p://_WEB_',
      };
    };
  } catch (_) {}
  await new Promise((resolve) => {
    const tryListen = (p) => {
      let done = false;
      const finish = () => {
        if (!done) {
          done = true;
          resolve();
        }
      };
      const onError = (err) => {
        if (err && err.code === 'EADDRINUSE' && p < 2400) tryListen(p + 1);
        else finish();
      };
      try {
        if (typeof server.once === 'function') server.once('error', onError);
        else if (typeof server.on === 'function') server.on('error', onError);
      } catch (_) {}
      try {
        server.listen(p, '0.0.0.0', () => {
          port = p;
          console.log(`[huajuan] listening on http://127.0.0.1:${p}`);
          finish();
        });
      } catch (err) {
        onError(err);
      }
      setTimeout(finish, 3000);
    };
    tryListen(Number(process.env.DEV_HTTP_PORT) || 2333);
  });
  return server;
}

async function stop() {
  if (!server) return;
  const s = server;
  server = null;
  await new Promise((resolve) => s.close(() => resolve()));
}

function registerCatpawLogRoutes() {}
function _installEmbeddedProfileReadOverlay() {}

module.exports = {
  start,
  stop,
  registerCatpawLogRoutes,
  _installEmbeddedProfileReadOverlay,
};
module.exports.default = module.exports;

if (require.main === module) {
  start({}).then(() => console.log('[huajuan] standalone mode'));
}
