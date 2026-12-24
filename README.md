# ロケハン撮影シミュレーター

下見で撮った動画や写真から作った 3D Gaussian Splatting のモデルの中を歩き回り、レンズの焦点距離、カメラの高さ、人物の位置を変えながら、撮影の構図を事前に確かめるためのブラウザ用ツールです。

できあがったページは `index.html` をダブルクリックするだけで開きます。サーバーもインターネット接続も要りません。

![テスト用の部屋に人物を座らせた画面](docs/screenshot.png)

## できること

- 焦点距離を 14mm から 200mm まで切り替える。センサーはフルサイズ、APS-C、マイクロフォーサーズから選べる。
- 画面比率を 16:9、2.39:1、3:2、4:3、1:1、9:16 などから選ぶ。
- カメラの高さと向きを変える。画面中央の水準器で、左右と前後の傾きを確かめる。
- 座った人物と立った人物の模型を置く。クリックした場所の高さを読み取って、椅子やベッドの上に座らせる。
- 2点をクリックして距離を測る。
- 構図をショットとして保存し、情報の帯が付いた PNG で書き出す。
- 上から見た図で、カメラの位置と画角を確かめる。
- 「もやを減らす」のスライダーで、薄いガウシアンを描かないようにする。

## 動かし方

Node.js 20 以降と、macOS の Google Chrome を前提にしています。

```sh
npm install
npm run build        # src/ を dist/ にまとめる
npm run test-scene   # テスト用の部屋を作って dist/scene-data.js に埋め込む
open dist/index.html
```

`npm run test-scene` が作るのは、市松模様の床と壁とテーブルだけのテスト用の部屋です。上の画像はこの部屋です。自分のモデルで使うときは、次の節の手順でデータを作ります。

## 自分のモデルを入れる

モデルは、床が高さ 0m の水平面で、Y 軸が上、単位がメートルになるように、あらかじめ座標を合わせておきます。寸法が分かっている物を1つ映しておくと、縮尺を合わせられます。

```sh
# 1. 3D Gaussian Splatting の PLY を、圧縮形式の SPZ に変換する
node tools/ply2spz.mjs model.ply work/model.spz 3

# 2. 付帯情報の meta.json を用意する（下の表）

# 3. 保存データを分ける識別名と、画面に出す注意書きを足す
node tools/add-note.mjs work/meta.json my-room-v1 "寸法は天板 60cm のテーブルで合わせた"

# 4. モデルを dist/scene-data.js に埋め込む。上から見た図は仮の画像でよい
node make-data.mjs work/model.spz work/meta.json test/plan.png dist/scene-data.js

# 5. 上から見た図を描き直して、もう一度埋め込む
node tools/floorplan.mjs work/meta.json work/floorplan.png
node make-data.mjs work/model.spz work/meta.json work/floorplan.png dist/scene-data.js
```

`meta.json` の項目は次のとおりです。

| 項目 | 内容 |
| --- | --- |
| `initial_cam` | 最初のカメラ。`x` `y` `z` はメートル、`yaw` `pitch` はラジアン |
| `table_corners_m` | 寸法の基準にした四角形の四隅の座標。画面に基準の枠として表示される |
| `floorplan_bounds` | 上から見た図が表す範囲。`xmin` `xmax` `zmin` `zmax` |
| `camera_path` | 省略できる。撮影時のカメラの位置の列。`tools/floorplan.mjs` が範囲を決めるのに使う |

## 操作

| 操作 | 動き |
| --- | --- |
| ドラッグ | カメラの向きを変える |
| W A S D | 前後左右に動く |
| Q E | カメラを下げる、上げる |
| Z C | カメラを左右に傾ける |
| ホイール | 前後に動く |
| Shift | 押しているあいだ速く動く |
| 上から見た図をクリック | その場所へカメラを移す |

## 仕組み

- 描画は [three.js](https://threejs.org/) と [Spark](https://sparkjs.dev/) で行っています。
- `build.mjs` が esbuild で `src/` を1本のスクリプトにまとめます。`make-data.mjs` がモデルを base64 にして `scene-data.js` へ埋め込むので、`file://` のままで開けます。
- 画角は、センサーの大きさと画面比率から使う範囲を求めて、焦点距離から計算しています。
- 人物の位置決めと距離の計測は、クリックした視線に沿ってガウシアンの不透明度を積み上げ、表面の位置を求めています。

## 知っておいてほしい限界

- 見え方の質は、元の撮影でカメラを向けた方向に左右されます。撮影時に向けなかった方向は、もやが出たり形が崩れたりします。
- 「もやを減らす」を強くすると、白い壁やシーツのように模様の少ない面に穴が空きます。
- 人物は、身長から各部の長さを決めた簡単な模型です。
- 動作を確かめたのは macOS の Chrome だけです。

## これから入る予定の機能

- 画面からほかのモデルのファイルを読み込む機能
- 読み込んだモデルの床と縮尺を画面の上で合わせる機能
- モデルを開いたときの起動の演出
