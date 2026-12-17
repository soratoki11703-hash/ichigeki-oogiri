# 一撃大喜利（オンライン大喜利対戦）

部屋を作ってコードかリンクを送ると、2〜10人で大喜利の対戦ができます。

## 遊び方
- お題に、時間内なら何回でも回答できる（順番待ちは1人2つまで）
- 回答が出るたびに、ほかの人が「押す」ボタンで採点（1人2回まで・8秒）
- 採点の合計を10個のメーターに直して点灯。10個全部で「一撃」
- 一撃の数が多い人が優勝（同じなら点いたランプの合計）

## 起動
```
node server.js        # http://localhost:3000
PORT=8080 GA_ID=G-XXXX node server.js   # ポートと GA4 を指定するとき
```
依存なし（Node 18 以上）。通信は POST と Server-Sent Events。部屋はメモリに置くので、サーバーを再起動すると消える。

## ファイル
- `server.js` … 部屋・回答・採点・ラウンドの進行
- `topics.js` … お題（オリジナル40個）。待合室で自分たちのお題も足せる
- `public/` … 画面（index.html / style.css / app.js）

## 分析
`GA_ID` を渡すと GA4 に送る（`room_create` `join_group` `game_start` `answer_submit` `ichigeki_scored` `share` `game_finish`）。送るのは `app.js` の `track()` の1か所。

## 本番環境
まだ無し（手元で動かす版）。

## コードの置き場所
- 本体: https://github.com/TicketMe-Meets/ichigeki-oogiri（非公開）
- コピー: soratoki11703-hash/ichigeki-oogiri-copy（非公開・Actions 停止）

## 公開版の記録
まだ無し。
