// 3Dモデルの粒（ガウシアン）を描く直前に手を加える処理をまとめたファイル。
// どの処理も、モデルの回転・移動・縮尺を反映したあとの座標で働く。そのため長さの単位は常にメートルである。
import { dyno } from "@sparkjsdev/spark";

// 起動の演出の長さ（秒）
export const INTRO_SEC = 3.6;
// これより短い粒（m）は、細長くても消さない。絨毯の柄のような細かい模様を残すためである。
const NEEDLE_MIN = 0.03;

export function createEffects() {
  const haze = { minOpacity: dyno.dynoFloat(0), maxNeedle: dyno.dynoFloat(1e6) };
  const intro = {
    introOn: dyno.dynoFloat(0),
    time: dyno.dynoFloat(0),
    radius: dyno.dynoFloat(5),
    cx: dyno.dynoFloat(0),
    cy: dyno.dynoFloat(0),
    cz: dyno.dynoFloat(0),
  };

  const modifier = dyno.dynoBlock({ gsplat: dyno.Gsplat }, { gsplat: dyno.Gsplat }, ({ gsplat }) => {
    const d = new dyno.Dyno({
      inTypes: {
        gsplat: dyno.Gsplat,
        minOp: "float",
        maxNeedle: "float",
        introOn: "float",
        time: "float",
        radius: "float",
        cx: "float",
        cy: "float",
        cz: "float",
      },
      outTypes: { gsplat: dyno.Gsplat },
      globals: () => [
        dyno.unindent(`
          float simHash(int i, uint salt) {
            uint x = uint(i) * 747796405u + salt * 2891336453u;
            x = ((x >> ((x >> 28u) + 4u)) ^ x) * 277803737u;
            x = (x >> 22u) ^ x;
            return float(x) / 4294967295.0;
          }
        `),
      ],
      statements: ({ inputs: i, outputs: o }) =>
        dyno.unindentLines(`
          ${o.gsplat} = ${i.gsplat};
          {
            // もやを減らす: 薄い粒と、針のように細長い粒を描かない
            vec3 sc = ${i.gsplat}.scales;
            float hi = max(sc.x, max(sc.y, sc.z));
            float lo = min(sc.x, min(sc.y, sc.z));
            float mid = sc.x + sc.y + sc.z - hi - lo;
            if (${i.gsplat}.rgba.a < ${i.minOp} || (hi > ${NEEDLE_MIN.toFixed(3)} && hi > ${i.maxNeedle} * max(mid, 1e-7))) {
              ${o.gsplat}.rgba.a = 0.0;
            }
          }
          if (${i.introOn} > 0.5) {
            // 起動の演出: 先に光る塵の波が走り、少し遅れて面の波が追いかける
            vec3 center = vec3(${i.cx}, ${i.cy}, ${i.cz});
            float maxR = ${i.radius};
            float t = ${i.time};
            vec3 rel = ${o.gsplat}.center - center;
            float dist = length(rel);
            float d = min(dist, maxR);
            int id = ${i.gsplat}.index;
            float h1 = simHash(id, 1u);
            float h2 = simHash(id, 2u);
            float h3 = simHash(id, 3u);

            float jitter = 0.16 * maxR;
            float dustBand = 0.22 * maxR;
            float bandR = 0.42 * maxR;
            float p1 = clamp(t / 2.3, 0.0, 1.0);
            p1 = 1.0 - (1.0 - p1) * (1.0 - p1) * (1.0 - p1);
            float dust = clamp((p1 * (maxR + dustBand + 2.0 * jitter) - d - 2.0 * h1 * jitter) / dustBand, 0.0, 1.0);
            float p2 = clamp((t - 0.3) / (${INTRO_SEC.toFixed(2)} - 0.3), 0.0, 1.0);
            p2 = mix(p2, p2 * p2 * (3.0 - 2.0 * p2), 0.5);
            float e = clamp((p2 * (maxR + bandR + jitter) - d - h1 * jitter) / bandR, 0.0, 1.0);
            float k = e * e * e * (e * (e * 6.0 - 15.0) + 10.0);
            float loose = 1.0 - k;

            float a0 = ${o.gsplat}.rgba.a;
            vec3 c0 = ${o.gsplat}.rgba.rgb;

            // 塵の粒は、画面の上でほぼ同じ大きさに見えるように、距離に比例させる
            float dustSize = dist * (0.0008 + 0.0013 * h3 * h3);
            ${o.gsplat}.scales = mix(vec3(dustSize), ${o.gsplat}.scales, k * k);

            float twinkle = 0.55 + 0.45 * sin(t * (5.0 + 6.0 * h2) + 6.2832 * h3);
            float dustAlpha = step(h2, 0.6) * smoothstep(0.1, 0.5, a0) * dust * twinkle;
            ${o.gsplat}.rgba.a = mix(dustAlpha, a0, smoothstep(0.0, 0.75, e));

            // 波の先頭は明るい暖色で、落ち着くと本来の色になる
            float lum = dot(c0, vec3(0.3, 0.59, 0.11));
            vec3 glow = mix(vec3(1.0, 0.74, 0.42), vec3(1.0, 0.95, 0.86), h3) * (0.55 + 0.6 * lum);
            float flash = smoothstep(0.0, 0.25, e) * (1.0 - smoothstep(0.25, 0.9, e));
            ${o.gsplat}.rgba.rgb = mix(c0, glow, 0.62 * loose) + vec3(0.30, 0.22, 0.12) * flash;

            // 粒は中心に少し寄った位置から外へ押し出され、漂いながら本来の位置に降りる
            float amp = 0.035 * maxR * loose;
            vec3 q = ${i.gsplat}.center * (6.0 / maxR);
            vec3 drift = vec3(sin(q.y * 2.1 + t * 1.3 + 6.0 * h1), 0.6 + 0.8 * h2 + 0.5 * sin(q.x * 1.7 + t), cos(q.y * 1.9 - t * 1.1 + 6.0 * h3));
            ${o.gsplat}.center += drift * amp - rel * (0.16 * loose);
          }
        `),
    });
    return {
      gsplat: d.apply({ gsplat, minOp: haze.minOpacity, maxNeedle: haze.maxNeedle, ...intro }).gsplat,
    };
  });

  // 描画と同じ基準で、粒を残すかどうかを決める。クリックした面を探すときに使う。
  function keeps(op, sx, sy, sz) {
    if (op < haze.minOpacity.value) return false;
    const hi = Math.max(sx, sy, sz);
    const mid = sx + sy + sz - hi - Math.min(sx, sy, sz);
    return hi <= NEEDLE_MIN || hi <= haze.maxNeedle.value * Math.max(mid, 1e-7);
  }
  return { haze, intro, modifier, keeps };
}
