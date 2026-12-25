/* ============================================================
   放課後デイサービス情報ポータル
   施設情報は data.json から読み込みます（Apps Scriptが自動更新）。
   口コミの本文は data.json には入れず、下の REVIEWS_URL から読み込みます。
   このファイルとindex.html/style.cssは手動管理です。
   ============================================================ */

'use strict';

// 口コミの読み込み先（スプレッドシートの Apps Script「ウェブアプリ」のURL）
// ※Apps Script で「新しいデプロイ」をするとURLが変わるので、そのときはここも直す
const REVIEWS_URL =
  'https://script.google.com/macros/s/AKfycbxMF6oaQgqEiB2LipF41bGpgAheIzM4PJlo8QKM3AqnjOJuH_ZpGZgQJ1NeuB894yan/exec';
const REVIEWS_TIMEOUT = 15000; // この時間（ミリ秒）で返事がなければ、あきらめる

// 修正依頼フォームのURL（変更時は index.html の「情報の修正を依頼する」も修正）
const CORRECTION_FORM_BASE =
  'https://docs.google.com/forms/d/e/1FAIpQLSd-RPua2cF5l8owzfruNEXcDQLzvuqIO8__LLlOBluM_NL4hA/viewform?usp=pp_url';

const CITY_ORDER = ['西東京市', '武蔵野市', '練馬区'];

// 市区ごとの色を付けるための名前（色そのものは style.css の冒頭で決める）
const CITY_CLASS = {
  '西東京市': 'city-nishitokyo',
  '武蔵野市': 'city-musashino',
  '練馬区': 'city-nerima'
};

const NO_REVIEW_TEXT = '口コミはまだありません。通っている方の感想をお待ちしています。';

// アイコン（Lucide: https://lucide.dev/ より）
const ICONS = {
  alert: '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4"/><path d="M12 17h.01"/></svg>',
  searchBig: '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>'
};

// ---------- 状態 ----------
let facilities = [];
// 口コミ。{ 施設のno: [口コミ, …] } の形。null = まだ読み込めていない
// （口コミの本文は data.json には入れず、別に読み込む）
let reviewsByNo = null;
let reviewsFailed = false; // 口コミの読み込みに失敗したら true
const selectedCities = new Set(); // 空 = すべて表示
let jujiOnly = false;
let query = '';
const openCards = new Set(); // 再描画時に開いたカードを維持

// ---------- 初期化 ----------
document.addEventListener('DOMContentLoaded', () => {
  document.getElementById('searchInput').addEventListener('input', (e) => {
    query = e.target.value.trim().toLowerCase();
    render();
  });

  document.querySelectorAll('.chip[data-city]').forEach((chip) => {
    chip.addEventListener('click', () => {
      const city = chip.dataset.city;
      if (selectedCities.has(city)) selectedCities.delete(city);
      else selectedCities.add(city);
      syncCityChips();
      render();
    });
  });

  // 市区カード：その市区だけに絞り込む（一覧への移動はリンク先 #list が行う）
  document.querySelectorAll('[data-city-card]').forEach((card) => {
    card.addEventListener('click', () => {
      selectedCities.clear();
      selectedCities.add(card.dataset.cityCard);
      syncCityChips();
      render();
    });
  });

  document.getElementById('jujiChip').addEventListener('click', (e) => {
    jujiOnly = !jujiOnly;
    e.currentTarget.setAttribute('aria-pressed', jujiOnly ? 'true' : 'false');
    render();
  });

  // 施設カードの「詳しく見る」「閉じる」
  document.getElementById('facilityList').addEventListener('click', (e) => {
    const btn = e.target.closest('.card-toggle');
    if (btn) toggleCard(btn.closest('.card'));
  });

  // 口コミの読み込みが遅くても失敗しても、施設情報は先に表示する
  loadData();
  loadReviews();
});

// 市区ボタンの見た目を、いま選ばれている市区に合わせる
function syncCityChips() {
  document.querySelectorAll('.chip[data-city]').forEach((chip) => {
    chip.setAttribute('aria-pressed', selectedCities.has(chip.dataset.city) ? 'true' : 'false');
  });
}

// 施設数を data.json から数えて、見出し文と市区カードに入れる
function showCounts() {
  document.querySelectorAll('[data-total-count]').forEach((el) => {
    el.textContent = facilities.length;
  });
  document.querySelectorAll('[data-city-count]').forEach((el) => {
    el.textContent = facilities.filter((f) => f.city === el.dataset.cityCount).length;
  });
}

function loadData() {
  fetch('data.json')
    .then((res) => {
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return res.json();
    })
    .then((data) => {
      facilities = data.facilities || [];
      showCounts();
      showLastUpdated(data.generated_at);
      render();
    })
    .catch((err) => {
      document.getElementById('facilityList').innerHTML =
        '<div class="empty-state" role="alert"><p>データの読み込みに失敗しました。<br>時間をおいて再読み込みしてください。</p></div>';
      console.error('data.json の読み込みに失敗:', err);
    });
}

// ---------- 口コミの読み込み ----------
async function loadReviews() {
  try {
    reviewsByNo = await fetchReviews().catch(fetchReviews); // 失敗したら1回だけやり直す
    reviewsFailed = false;
  } catch (err) {
    reviewsFailed = true;
    console.warn('口コミの読み込みに失敗:', err);
  }
  refreshReviews();
}

// 返ってくる形：{ "reviews": { "施設のno": [ { rating, content, childStatus, status, date }, … ] } }
async function fetchReviews() {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), REVIEWS_TIMEOUT);
  try {
    const res = await fetch(REVIEWS_URL, { signal: abort.signal, cache: 'no-store', credentials: 'omit' });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const data = await res.json();
    if (!data || !data.reviews || typeof data.reviews !== 'object') throw new Error('口コミの形が違います');
    const result = {};
    Object.keys(data.reviews).forEach((no) => {
      const list = data.reviews[no];
      if (Array.isArray(list)) result[no] = list.filter((r) => r && r.content);
    });
    return result;
  } finally {
    clearTimeout(timer);
  }
}

// 口コミが届いたら（または失敗したら）、関係するカードだけを描き直す
function refreshReviews() {
  if (!facilities.length) return; // 施設情報がまだなら、そちらの描画に任せる
  if (query) { render(); return; } // 検索中は、口コミの言葉でも探し直す
  facilities.forEach((f) => {
    if (!Number(f.review_count) && !reviewsOf(f).length) return;
    const card = document.querySelector('.card[data-no="' + CSS.escape(String(f.no)) + '"]');
    if (card) replaceCard(card, f, card.contains(document.activeElement));
  });
}

function showLastUpdated(iso) {
  if (!iso) return;
  const d = new Date(iso);
  if (isNaN(d)) return;
  document.getElementById('lastUpdated').textContent =
    '最終更新 ' + d.getFullYear() + '年' + (d.getMonth() + 1) + '月' + d.getDate() + '日';
}

// ---------- 口コミ ----------
// その施設の口コミ（読み込み前は空）
function reviewsOf(f) {
  return (reviewsByNo && reviewsByNo[f.no]) || [];
}

// 口コミの件数。口コミを読み込む前も、件数だけは data.json から分かる
function reviewCount(f) {
  return reviewsByNo ? reviewsOf(f).length : Number(f.review_count) || 0;
}

// 口コミの本文がまだないときの案内
function waitingText(count) {
  return reviewsFailed
    ? '口コミ' + count + '件を読み込めませんでした。時間をおいて、ページを開き直してください。'
    : '口コミ' + count + '件を読み込んでいます…';
}

// ---------- フィルタ ----------
function isJuji(f) {
  return f.juji === true || f.juji === '○'; // 移行期は "○" 形式も受け付ける
}

function matchesQuery(f, q) {
  if (!q) return true;
  const targets = [f.name, f.address, f.operator, f.features, f.type];
  // 口コミの言葉でも探せる（口コミを読み込んだあと）
  reviewsOf(f).forEach((r) => targets.push(r.content));
  return targets.some((v) => v && String(v).toLowerCase().includes(q));
}

function getFiltered() {
  return facilities.filter((f) => {
    const cityOk = selectedCities.size === 0 || selectedCities.has(f.city);
    const jujiOk = !jujiOnly || isJuji(f);
    return cityOk && jujiOk && matchesQuery(f, query);
  });
}

// ---------- 「情報が古い可能性」判定 ----------
// 「2025年」「令和7年7月」等の自由テキストを解析し、
// 明らかに12ヶ月を超えている場合のみ警告する（保守的ルール）。
// 年のみの場合はその年の12月とみなす。解析できない場合は警告しない。
function isStale(updatedText) {
  if (!updatedText) return false;
  let year = null;
  let month = 12;

  const west = updatedText.match(/(20\d{2})年(?:\s*(\d{1,2})月)?/);
  const reiwa = updatedText.match(/令和\s*(\d{1,2})年(?:\s*(\d{1,2})月)?/);
  if (west) {
    year = parseInt(west[1], 10);
    if (west[2]) month = parseInt(west[2], 10);
  } else if (reiwa) {
    year = 2018 + parseInt(reiwa[1], 10);
    if (reiwa[2]) month = parseInt(reiwa[2], 10);
  }
  if (!year) return false;

  const now = new Date();
  const monthsDiff = (now.getFullYear() - year) * 12 + (now.getMonth() + 1 - month);
  return monthsDiff > 12;
}

// ---------- 描画 ----------
function esc(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function shortType(type) {
  if (!type) return '';
  if (type.includes('放課後') && type.includes('児童発達')) return '放課後デイ・児発';
  if (type.includes('放課後')) return '放課後デイ';
  if (type.includes('児童発達')) return '児童発達支援';
  return type.substring(0, 12);
}

function countHtml(n) {
  return facilities.length + '件中 <span class="num">' + n + '</span>件';
}

function render() {
  const filtered = getFiltered();
  const container = document.getElementById('facilityList');

  document.getElementById('resultCount').innerHTML = countHtml(filtered.length);

  if (filtered.length === 0) {
    container.innerHTML =
      '<p class="count-sp count-zero" aria-hidden="true">' + countHtml(0) + '</p>' +
      '<div class="empty-state">' + ICONS.searchBig +
      '<p>条件に合う施設が見つかりませんでした</p>' +
      '<button class="btn btn-dark" type="button" onclick="resetFilters()">条件をリセット</button>' +
      '</div>';
    return;
  }

  let html = '';
  let first = true;
  CITY_ORDER.forEach((city) => {
    const list = filtered.filter((f) => f.city === city);
    if (!list.length) return;
    html += '<section class="city-section ' + CITY_CLASS[city] + '">';
    html += '<div class="city-header"><h2>' + esc(city) + '</h2>';
    // スマホでは、件数を最初の見出しの横に出す（読み上げは検索欄側の件数が担当）
    if (first) html += '<p class="count-sp" aria-hidden="true">' + countHtml(filtered.length) + '</p>';
    html += '</div><div class="card-grid">' + list.map(renderCard).join('') + '</div></section>';
    first = false;
  });
  container.innerHTML = html;
}

// カードの開閉。押したカードだけを描き直す
function toggleCard(card) {
  const no = card.dataset.no;
  const f = facilities.find((x) => String(x.no) === no);
  if (!f) return;
  if (openCards.has(no)) openCards.delete(no);
  else openCards.add(no);

  const next = replaceCard(card, f, true);

  // 押したカードが画面の外へ動いたら、見える位置に戻す
  const top = next.getBoundingClientRect().top;
  if (top < 0 || top > window.innerHeight * 0.6) next.scrollIntoView({ block: 'start' });
}

// カード1枚を描き直す。keepFocus なら、キーボード操作の位置を開閉ボタンに保つ
function replaceCard(card, f, keepFocus) {
  const box = document.createElement('div');
  box.innerHTML = renderCard(f);
  const next = box.firstElementChild;
  card.replaceWith(next);
  if (keepFocus) {
    const btn = [...next.querySelectorAll('.card-toggle')].find((b) => b.offsetParent !== null);
    if (btn) btn.focus({ preventScroll: true });
  }
  return next;
}

function renderCard(f) {
  return openCards.has(String(f.no)) ? renderOpenCard(f) : renderClosedCard(f);
}

// 施設名は、なるべく空白のところで改行する
function nameHtml(name) {
  return String(name || '').split(/[ 　]+/).filter(Boolean)
    .map((part) => '<span class="name-part">' + esc(part) + '</span>').join(' ');
}

function badgesHtml(f) {
  const count = reviewCount(f);
  let html = '<div class="badge-row">';
  if (f.type) html += '<span class="badge badge-type">' + esc(shortType(f.type)) + '</span>';
  if (count > 0) html += '<span class="badge badge-review">口コミ ' + count + '件</span>';
  if (isJuji(f)) html += '<span class="badge badge-juji">重症心身障害児対応</span>';
  return html + '</div>';
}

// ---- 閉じたカード ----
function renderClosedCard(f) {
  return '<article class="card" data-no="' + esc(f.no) + '">' +
    '<h3>' + nameHtml(f.name) + '</h3>' +
    badgesHtml(f) +
    previewHtml(f) +
    '<button class="card-toggle btn-open" type="button" aria-expanded="false" aria-label="' +
    esc(f.name) + 'を詳しく見る">詳しく見る</button>' +
    '</article>';
}

// 口コミの書き出し → 読み込み中の案内 → 紹介文 → 「まだありません」の順で、あるものを出す
function previewHtml(f) {
  const review = reviewsOf(f).find((r) => r.content);
  if (review) {
    const chars = [...String(review.content).replace(/\s+/g, ' ').trim()];
    const text = chars.length > 32 ? chars.slice(0, 32).join('') + '…' : chars.join('');
    return '<p class="card-preview clamp">「' + esc(text) + '」</p>';
  }
  if (!reviewsByNo && reviewCount(f) > 0) {
    return '<p class="card-preview">' + esc(waitingText(reviewCount(f))) + '</p>';
  }
  if (f.features) return '<p class="card-preview clamp">' + esc(f.features) + '</p>';
  return '<p class="card-preview">' + NO_REVIEW_TEXT + '</p>';
}

// ---- 開いたカード ----
function renderOpenCard(f) {
  const corrUrl = CORRECTION_FORM_BASE +
    '&entry.1824358995=' + encodeURIComponent(f.city || '') +
    '&entry.1225600427=' + encodeURIComponent(f.name || '');
  const closeBtn = (cls) => '<button class="card-toggle ' + cls +
    '" type="button" aria-expanded="true" aria-label="' + esc(f.name) + 'を閉じる">閉じる</button>';

  let html = '<article class="card card-open" data-no="' + esc(f.no) + '">';
  html += '<div class="card-head"><h3>' + nameHtml(f.name) + '</h3>' + closeBtn('btn-close-pc') + '</div>';
  html += '<div class="card-body">';

  if (isStale(f.updated)) {
    html += '<p class="stale-warning">' + ICONS.alert +
      '<span>情報確認から1年以上経過しています。最新情報は施設に直接お問い合わせください。</span></p>';
  }

  html += '<div class="card-info">' + badgesHtml(f) + '<dl>';
  html += row('住所', esc(f.address));
  html += row('電話', esc(f.tel), 'tel');
  html += row('FAX', esc(f.fax));
  html += row('メール', f.email && '<a href="mailto:' + esc(f.email) + '">' + esc(f.email) + '</a>');
  html += row('ホーム<wbr>ページ', urlHtml(f.url));
  html += row('運営法人', esc(f.operator));
  html += row('情報確認', esc(f.updated || '不明'));
  html += row('紹介文', esc(f.features));
  html += row('備考', esc(f.note));
  html += '</dl></div>';

  html += '<div class="card-reviews">' + reviewsHtml(f) + '</div>';
  html += '<a class="correction-link" href="' + esc(corrUrl) + '" target="_blank" rel="noopener">情報の修正を依頼する</a>';
  html += closeBtn('btn-close-sp');
  return html + '</div></article>';
}

// 中身がない項目は、見出しごと出さない
function row(label, valueHtml, cls) {
  if (!valueHtml) return '';
  return '<dt>' + label + '</dt><dd' + (cls ? ' class="' + cls + '"' : '') + '>' + valueHtml + '</dd>';
}

function urlHtml(url) {
  if (!url) return '';
  if (!/^https?:\/\//i.test(url)) return esc(url);
  return '<a href="' + esc(url) + '" target="_blank" rel="noopener">' + esc(url) + '</a>';
}

function reviewsHtml(f) {
  const reviews = reviewsOf(f);
  if (reviews.length) return reviews.map(reviewHtml).join('');
  const text = reviewCount(f) > 0 ? waitingText(reviewCount(f)) : NO_REVIEW_TEXT;
  return '<p class="review-note">' + esc(text) + '</p>';
}

function reviewHtml(r) {
  let html = '<div class="review-bubble">';
  // 総合評価（1〜5の数値があれば★で表示）
  const rating = Math.round(Number(r.rating));
  if (rating >= 1 && rating <= 5) {
    html += '<div class="review-stars" role="img" aria-label="評価 ' + rating + ' / 5">' +
      '★'.repeat(rating) + '☆'.repeat(5 - rating) + '</div>';
  }
  html += '<p class="review-text">' + esc(r.content) + '</p>';
  // status=利用状況（新形式）、period=利用期間（旧形式）どちらでも表示
  const state = r.status || r.period;
  // 学齢「小学生」→「小学生の保護者」
  const child = String(r.childStatus || '').replace(/(生|児|未就学)$/, '$1の保護者');
  const who = child ? child + (state ? '（' + state + '）' : '') : state;
  if (who || r.date) {
    html += '<p class="review-meta">' +
      (who ? '<span>' + esc(who) + '</span>' : '') +
      (r.date ? '<span>' + esc(r.date) + '</span>' : '') + '</p>';
  }
  return html + '</div>';
}

// 空状態の「条件をリセット」ボタンから呼ばれる
function resetFilters() {
  query = '';
  document.getElementById('searchInput').value = '';
  selectedCities.clear();
  jujiOnly = false;
  document.getElementById('jujiChip').setAttribute('aria-pressed', 'false');
  syncCityChips();
  render();
}
