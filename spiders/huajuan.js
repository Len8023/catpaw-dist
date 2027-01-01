// 花卷 (www.hjzhencai.top) — 猫源 JS 网盘源
// 站点为 MacCMS (mxpro, /index.php/vod/... 路径式)，详情页只有网盘分享链接
// （百度/夸克/UC/迅雷/阿里/115/123 等），播放交给 util/pan.js 解析。
// 按《猫源js脚本开发文档》第 6 节网盘源骨架编写：单文件、工厂函数导出、白名单依赖。
import req from '../../util/req.js';
import { load } from 'cheerio';
import {
  init as panInit,
  detail as panDetail,
  play as panPlay,
  proxy as panProxy,
} from '../../util/pan.js';
import {
  getHomeCache,
  setHomeCache,
  buildHomeCacheKey,
  HOME_CACHE_TTL,
} from '../../util/home-cache.js';
import {
  withConcurrencyControl,
  withInflightDedup,
  buildRequestKey,
} from '../../util/concurrency-limiter.js';

const KEY = 'huajuan';
const NAME = '花卷';
const HOST = 'https://www.hjzhencai.top';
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

function pageOf(value) {
  const page = Number.parseInt(value, 10);
  return Number.isFinite(page) && page > 0 ? page : 1;
}

function abs(url) {
  const raw = String(url || '').trim();
  if (!raw) return '';
  if (/^https?:\/\//i.test(raw)) return raw;
  if (raw.startsWith('//')) return 'https:' + raw;
  return new URL(raw, HOST + '/').toString();
}

async function getHtml(path) {
  const { data } = await req.get(abs(path), {
    headers: { 'User-Agent': UA, Referer: HOST + '/' },
    timeout: 15000,
  });
  return String(data || '');
}

// 列表卡片：module-poster-item（分类页）/ module-card-item（搜索页）
function parseCards($) {
  const list = [];
  const seen = new Set();
  $('a[href*="/vod/detail/id/"]').each((_, a) => {
    const href = String($(a).attr('href') || '');
    const m = href.match(/\/vod\/detail\/id\/(\d+)\.html/);
    if (!m || seen.has(m[1])) return;
    const card = $(a).closest('.module-item');
    const name =
      String($(a).attr('title') || '').trim() ||
      card.find('.module-poster-item-title, .module-card-item-title').first().text().trim() ||
      String($(a).find('img').attr('alt') || '').trim();
    if (!name) return;
    seen.add(m[1]);
    const img = card.find('img').first();
    list.push({
      vod_id: m[1],
      vod_name: name,
      vod_pic: abs(img.attr('data-original') || img.attr('src') || ''),
      vod_remarks: card.find('.module-item-note').first().text().trim(),
    });
  });
  return list;
}

function pageCountOf($, page, count) {
  let max = page;
  $('a[href*="/page/"]').each((_, a) => {
    const m = String($(a).attr('href') || '').match(/\/page\/(\d+)\.html/);
    if (m) max = Math.max(max, Number.parseInt(m[1], 10) || page);
  });
  if (max === page && count >= 30) max = page + 1;
  return max;
}

async function home(reqIn) {
  const cacheKey = buildHomeCacheKey(KEY, reqIn || {});
  const cached = getHomeCache(cacheKey);
  if (cached) return cached;
  let list = [];
  try {
    list = parseCards(load(await getHtml('/'))).slice(0, 36);
  } catch (err) {
    console.warn(`[${KEY}] home list failed:`, err?.message || err);
  }
  const result = { class: CLASSES, filters: {}, list };
  setHomeCache(cacheKey, result, HOME_CACHE_TTL.semiStatic);
  return result;
}

async function category(reqIn) {
  const body = reqIn?.body || {};
  const page = pageOf(body.page);
  const tid = String(body.id || '1').trim() || '1';
  const html = await getHtml(`/index.php/vod/show/id/${encodeURIComponent(tid)}/page/${page}.html`);
  const $ = load(html);
  const list = parseCards($);
  const pagecount = pageCountOf($, page, list.length);
  return { page, pagecount, limit: 40, total: pagecount * 40, list };
}

async function search(reqIn) {
  const body = reqIn?.body || {};
  const page = pageOf(body.page);
  const wd = String(body.wd || '').trim();
  if (!wd) return { page, pagecount: page, limit: 30, total: 0, list: [] };
  return withConcurrencyControl(
    KEY,
    'search',
    buildRequestKey('search', { wd, page }),
    () =>
      withInflightDedup(buildRequestKey('search-html', { wd, page }), async () => {
        const html = await getHtml(
          `/index.php/vod/search/wd/${encodeURIComponent(wd)}/page/${page}.html`,
        );
        const $ = load(html);
        const list = parseCards($);
        const pagecount = pageCountOf($, page, list.length);
        return { page, pagecount, limit: 30, total: pagecount * 30, list };
      }),
    { timeout: 30000 },
  );
}

function isShareUrl(url = '') {
  return /magnet:|pan\.quark\.cn|drive\.uc\.cn|aliyundrive\.com|alipan\.com|pan\.baidu\.com|cloud\.189\.cn|115\.com|123pan\.com|pan\.xunlei\.com/i
    .test(String(url || ''));
}

function extractShareUrls($) {
  const set = new Set();
  // 网盘下载区优先，顺序即页面顺序
  $('.down-card a[href], a[href]').each((_, a) => {
    const href = String($(a).attr('href') || '').trim();
    if (isShareUrl(href)) set.add(href);
  });
  const plain = $('body').text().match(/https?:\/\/[^\s"'<>，。；、]+/g) || [];
  plain.forEach((url) => {
    if (isShareUrl(url)) set.add(url);
  });
  return [...set];
}

async function detail(reqIn) {
  const ids = Array.isArray(reqIn?.body?.id) ? reqIn.body.id : [reqIn?.body?.id];
  const list = [];

  for (const rawId of ids.filter(Boolean)) {
    const id = String(rawId).replace(/\D/g, '') || String(rawId);
    const html = await getHtml(`/index.php/vod/detail/id/${encodeURIComponent(id)}.html`);
    const $ = load(html);

    const title =
      $('h1').first().text().trim() ||
      String($('title').text() || '').replace(/详情介绍.*$/, '').trim();
    const pic = abs(
      $('.module-info-poster img, .module-item-pic img').first().attr('data-original') ||
        $('.module-info-poster img, .module-item-pic img').first().attr('src') ||
        '',
    );
    const info = {};
    $('.module-info-item').each((_, el) => {
      const k = $(el).find('.module-info-item-title').text().trim().replace(/[：:]$/, '');
      if (k) info[k] = $(el).text().replace($(el).find('.module-info-item-title').text(), '').trim();
    });
    const tags = $('.module-info-tag-link')
      .map((_, el) => $(el).text().trim().replace(/\s*\/\s*$/, ''))
      .get()
      .filter(Boolean);
    const year = tags.find((t) => /^\d{4}$/.test(t)) || '';
    const rest = tags.filter((t) => t !== year);
    const desc =
      $('meta[name="description"]').attr('content')?.replace(/^[^：:]{0,40}剧情[:：]/, '').trim() ||
      '';

    const vod = {
      vod_id: id,
      vod_name: title,
      vod_pic: pic,
      vod_remarks: info['备注'] || info['集数'] || '',
      vod_content: desc,
      vod_year: year,
      vod_area: rest[0] || '',
      vod_actor: (info['主演'] || '').replace(/\s*\/\s*$/, ''),
      vod_director: (info['导演'] || '').replace(/\s*\/\s*$/, ''),
      vod_class: rest[1] || '',
      vod_play_from: '',
      vod_play_url: '',
    };

    const shareUrls = extractShareUrls($);
    if (shareUrls.length > 0) {
      const panVod = await panDetail(shareUrls, reqIn).catch((err) => {
        console.warn(`[${KEY}] panDetail failed:`, err?.message || err);
        return null;
      });
      if (panVod?.froms && panVod?.urls) {
        vod.vod_play_from = panVod.froms;
        vod.vod_play_url = panVod.urls;
        if (Array.isArray(panVod.links) && panVod.links.length > 0) {
          vod.vod_links = panVod.links;
        }
      } else {
        // 网盘解析失败也保留分享链接，至少能复制去下载
        vod.vod_play_from = '网盘链接';
        vod.vod_play_url = shareUrls.map((u, i) => `链接${i + 1}$${u}`).join('#');
      }
    }

    list.push(vod);
  }

  return { list };
}

export default function createSpider(name, config) {
  return {
    meta: { key: KEY, name: NAME, type: 3 },
    api: async (fastify) => {
      fastify.post('/init', panInit);
      fastify.post('/home', home);
      fastify.post('/category', category);
      fastify.post('/detail', detail);
      fastify.post('/play', panPlay);
      fastify.post('/search', search);
      fastify.get('/proxy/:site/:what/:flag/:shareId/:fileId/:end', panProxy);
    },
    check: async () => true,
  };
}
