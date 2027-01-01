/* =============================================================
   GIGA school — 読むためのページ（紹介・使い方マニュアル・開発記録）

   1. 画面写真を、押したら大きく見られるようにする
   2. 目次や検索から来たとき、行き先の見出しを画面の上に留める（下のほう）

   依存ライブラリなし。JavaScript が無効なとき、あるいは <dialog> が
   使えないときは、画像そのものが開く（ふつうのリンクのまま）。

   ── なぜ「幅いっぱい＋縦スクロール」なのか ──────────────
   画面写真の 57% は縦長（780×1880 など、スマホの画面）である。
   画面に収まる大きさへ縮めると、幅が 330px ほどになってしまい、
   本文の中で見るのと大して変わらない。大きくした意味がなくなる。
   だから縮めず、元の大きさまでで幅いっぱいに出し、縦は流して読ませる。
   ============================================================= */
(function () {
  'use strict';

  var zooms = document.querySelectorAll('.prose__zoom');
  if (!zooms.length) return;
  if (typeof HTMLDialogElement === 'undefined') return;   // 使えない環境は、ふつうのリンクのまま

  var dialog = document.createElement('dialog');
  dialog.className = 'lightbox';
  dialog.setAttribute('aria-label', '画面写真を大きく表示');
  dialog.innerHTML =
    '<div class="lightbox__inner">'
    + '<img class="lightbox__img" alt="">'
    + '<p class="lightbox__caption"></p>'
    + '</div>'
    + '<button class="lightbox__close" type="button" aria-label="閉じる">'
    + '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"'
    + ' stroke-linecap="round" aria-hidden="true" focusable="false">'
    + '<path d="M6 6 18 18M18 6 6 18"/></svg></button>';
  document.body.appendChild(dialog);

  var img = dialog.querySelector('.lightbox__img');
  var caption = dialog.querySelector('.lightbox__caption');
  var inner = dialog.querySelector('.lightbox__inner');

  function open(link) {
    var source = link.querySelector('img');
    var fig = link.closest('figure');
    var text = fig ? fig.querySelector('figcaption') : null;

    img.src = link.getAttribute('href');
    img.alt = source ? source.alt : '';

    /* ⚠️ textContent で写さない。textContent は <rt> の中身までつなぐので、
       ふりがなの付いた説明が「計算けいさんの がめん です。」になる。
       子ども向けマニュアルの説明文にはふりがなが入る（実物で 15/56 枚）。
       節ごと写せば、拡大した絵の下でもふりがなはふりがなのまま出る。
       写す中身は組み立てが作ったもので、書き手の生 HTML は既に字にしてある。 */
    var copy = text ? text.cloneNode(true) : null;
    while (caption.firstChild) caption.removeChild(caption.firstChild);
    if (copy) { while (copy.firstChild) caption.appendChild(copy.firstChild); }
    caption.hidden = !caption.textContent;

    dialog.showModal();
    inner.scrollTop = 0;   // 前に見た画像の位置を持ち越さない
  }

  Array.prototype.forEach.call(zooms, function (link) {
    link.addEventListener('click', function (event) {
      /* 別のタブで開こうとしている人の邪魔をしない */
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
      event.preventDefault();
      open(link);
    });
  });

  dialog.querySelector('.lightbox__close').addEventListener('click', function () {
    dialog.close();
  });

  /* 画像の外側を押したら閉じる。画像そのものを押したときは閉じない
     （拡大して見ている最中に、少し動かしただけで消えてしまわないように） */
  dialog.addEventListener('click', function (event) {
    if (event.target === dialog || event.target === inner) dialog.close();
  });

  /* 閉じたあとに画像を外す。次に開くまで通信も描画もさせない */
  dialog.addEventListener('close', function () {
    img.removeAttribute('src');
  });
})();

/* =============================================================
   2. 行き先の見出しを、画面の上に留める

   画面写真は、大きさを書いていない遅延読み込みである。見出しへ跳んだあとに
   上の写真が読み込まれると、そのぶん本文が下がって、見出しが画面の外へ流れていく。
   2027-01-01 に測ったら、紹介とマニュアルの 46 枚すべてで、目次や検索から開いた章が
   画面に出ていなかった（10,000px 手前で止まるページもあった）。

   だから、読む人が自分で動かすまでのあいだ、写真が入るたびに見出しへ合わせ直す。
   ============================================================= */
(function () {
  'use strict';

  var aimed = '';   // 留めている行き先（#s-3 など）。読む人が動かしたら空にする

  function hold() {
    /* 「戻る」で前の場所へ帰った人を、引きもどさない */
    if (!aimed || aimed !== location.hash) return;
    var heading = document.getElementById(aimed.slice(1));
    if (heading) heading.scrollIntoView({ block: 'start', behavior: 'instant' });
  }

  function aim(hash) {
    aimed = hash;
    hold();
  }

  /* load は親へ伝わらない。document で受けるには、行きがけ（true）に聞く */
  document.addEventListener('load', hold, true);

  ['wheel', 'touchstart', 'pointerdown', 'keydown'].forEach(function (type) {
    document.addEventListener(type, function () { aimed = ''; }, { capture: true, passive: true });
  });

  /* 同じ章をもう一度押しても hashchange は起きないので、押したことのほうを聞く。
     ブラウザが跳び終えてから合わせる */
  document.addEventListener('click', function (event) {
    var link = event.target.closest('a[href^="#"]');
    if (link) setTimeout(aim, 0, link.hash);
  });

  /* 読み直したときと「戻る」で来たときは、ブラウザが前に読んでいた場所へ戻す */
  var visit = performance.getEntriesByType('navigation')[0];
  if (!visit || visit.type === 'navigate') aim(location.hash);
})();
