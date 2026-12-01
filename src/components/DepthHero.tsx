import { useEffect, useRef, useState } from "react";

/**
 * Photoreal "2.5D" hero: the Corallium render is projected onto a WebGL
 * plane and displaced by a depth map, so the camera can orbit slightly
 * (mouse / gentle sway), dolly in on load and push forward on scroll,
 * while stars twinkle in the sky, windows breathe and a light sweep
 * crosses the facade.
 *
 * Depth texture channels: R = depth (0 far, 1 near), G = sky mask,
 * B = warm-light mask (windows, lamps).
 *
 * Plain WebGL1, no dependencies. The <img> underneath stays the LCP
 * element and the fallback (no WebGL, reduced motion, load failure).
 */

interface DepthHeroProps {
  image: string;
  depth: string;
  /** 0 → 1 progress of the hero scrolling out of view. */
  progress?: { get: () => number };
  className?: string;
}

const VERT = `
attribute vec2 p;
varying vec2 vUv;
void main(){ vUv = p * 0.5 + 0.5; gl_Position = vec4(p, 0.0, 1.0); }
`;

const FRAG = `
precision highp float;
varying vec2 vUv;
uniform sampler2D uImg;
uniform sampler2D uDepth;
uniform vec2 uRes;      // canvas px
uniform vec2 uImgSize;  // image px
uniform vec2 uMouse;    // -1..1, eased
uniform float uTime;
uniform float uIntro;   // 0 → 1
uniform float uScroll;  // 0 → 1

float hash(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float noise(vec2 p){
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), u.x),
             mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), u.x), u.y);
}

void main(){
  // object-fit: cover, anchored a little to the right so the tower
  // stays clear of the headline on wide screens
  float ra = uRes.x / uRes.y, ia = uImgSize.x / uImgSize.y;
  vec2 uv = vUv;
  if (ra > ia) { float s = ia / ra; uv.y = uv.y * s + (1.0 - s) * 0.5; }
  else { float s = ra / ia; uv.x = uv.x * s + (1.0 - s) * (ra < 1.0 ? 0.5 : 0.62); }
  uv.y = 1.0 - uv.y;

  // camera: overall zoom from intro + scroll, parallax from mouse
  float zoom = 1.0 + (1.0 - uIntro) * 0.18 + uScroll * 0.10;
  vec2 c = vec2(0.52, 0.42);
  vec2 base = (uv - c) / zoom + c;

  vec2 par = uMouse * vec2(0.022, 0.012);
  float dolly = (1.0 - uIntro) * 0.10 + uScroll * 0.16;

  // iterative parallax to reduce smearing at depth edges
  vec2 st = base;
  float d = 0.0;
  for (int i = 0; i < 4; i++) {
    d = texture2D(uDepth, st).r;
    float k = d - 0.45;
    st = base + par * k - (base - c) * dolly * k * 0.5;
  }
  st = clamp(st, vec2(0.001), vec2(0.999));

  vec3 col = texture2D(uImg, st).rgb;
  vec3 m = texture2D(uDepth, st).rgb;
  float sky = m.g, warm = m.b;

  // twinkling stars in the sky only
  vec2 sg = st * vec2(uImgSize.x, uImgSize.y) / 3.0;
  float star = step(0.9965, hash(floor(sg)));
  float tw = 0.5 + 0.5 * sin(uTime * (1.5 + hash(floor(sg) + 3.0) * 3.0) + hash(floor(sg)) * 6.28);
  col += vec3(0.85, 0.9, 1.0) * star * tw * sky * 0.55 * smoothstep(0.75, 0.2, st.y);

  // windows breathe softly, each at its own pace
  float flick = 0.85 + 0.15 * sin(uTime * 0.6 + hash(floor(st * 90.0)) * 6.28);
  col += vec3(1.0, 0.72, 0.4) * warm * 0.22 * flick;

  // gold light sweep across the building (depth band of the tower)
  float onTower = smoothstep(0.36, 0.40, d) * (1.0 - smoothstep(0.55, 0.6, d)) * (1.0 - sky);
  float sweepX = fract(uTime * 0.045) * 1.8 - 0.4;
  float band = exp(-pow((st.x + st.y * 0.35 - sweepX) * 9.0, 2.0));
  col += vec3(0.77, 0.61, 0.42) * band * onTower * 0.16 * smoothstep(0.85, 0.3, st.y);

  // low drifting mist along the street, behind the near foreground
  float fogY = smoothstep(0.70, 0.86, st.y) * (1.0 - smoothstep(0.92, 1.0, st.y));
  float n = noise(st * vec2(5.0, 18.0) + vec2(uTime * 0.03, 0.0)) * 0.6
          + noise(st * vec2(11.0, 30.0) - vec2(uTime * 0.05, 0.0)) * 0.4;
  col = mix(col, vec3(0.55, 0.62, 0.72), fogY * n * 0.16 * (1.0 - smoothstep(0.6, 0.9, d)));

  // dark-fade at the edges if the parallax ever reaches them
  vec2 e = smoothstep(vec2(0.0), vec2(0.015), st) * smoothstep(vec2(0.0), vec2(0.015), 1.0 - st);
  col *= mix(0.6, 1.0, e.x * e.y);

  gl_FragColor = vec4(col, 1.0);
}
`;

function compile(gl: WebGLRenderingContext, type: number, src: string) {
  const s = gl.createShader(type)!;
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) || "shader");
  return s;
}

function loadImage(src: string) {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new Image();
    img.decoding = "async";
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
  });
}

export default function DepthHero({ image, depth, progress, className = "" }: Readonly<DepthHeroProps>) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [ready, setReady] = useState(false);
  const progressRef = useRef(progress);
  progressRef.current = progress;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

    const gl = canvas.getContext("webgl", { antialias: false, alpha: false, powerPreference: "high-performance" });
    if (!gl) return;

    let raf = 0;
    let disposed = false;
    let visible = true;
    const cleanups: Array<() => void> = [];

    void (async () => {
      let imgs: HTMLImageElement[];
      try {
        imgs = await Promise.all([loadImage(image), loadImage(depth)]);
      } catch {
        return;
      }
      if (disposed) return;

      let prog: WebGLProgram;
      try {
        prog = gl.createProgram()!;
        gl.attachShader(prog, compile(gl, gl.VERTEX_SHADER, VERT));
        gl.attachShader(prog, compile(gl, gl.FRAGMENT_SHADER, FRAG));
        gl.linkProgram(prog);
        if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return;
      } catch {
        return;
      }
      gl.useProgram(prog);

      const buf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
      const loc = gl.getAttribLocation(prog, "p");
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);

      const tex = (img: HTMLImageElement, unit: number) => {
        const t = gl.createTexture();
        gl.activeTexture(gl.TEXTURE0 + unit);
        gl.bindTexture(gl.TEXTURE_2D, t);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, img);
      };
      tex(imgs[0], 0);
      tex(imgs[1], 1);

      const u = (n: string) => gl.getUniformLocation(prog, n);
      gl.uniform1i(u("uImg"), 0);
      gl.uniform1i(u("uDepth"), 1);
      gl.uniform2f(u("uImgSize"), imgs[0].naturalWidth, imgs[0].naturalHeight);
      const uRes = u("uRes"), uMouse = u("uMouse"), uTime = u("uTime"), uIntro = u("uIntro"), uScroll = u("uScroll");

      const resize = () => {
        const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
        const w = Math.round(canvas.clientWidth * dpr), h = Math.round(canvas.clientHeight * dpr);
        if (canvas.width !== w || canvas.height !== h) {
          canvas.width = w;
          canvas.height = h;
        }
        gl.viewport(0, 0, w, h);
        gl.uniform2f(uRes, w, h);
      };
      const ro = new ResizeObserver(resize);
      ro.observe(canvas);
      cleanups.push(() => ro.disconnect());
      resize();

      const io = new IntersectionObserver(([e]) => { visible = e.isIntersecting; });
      io.observe(canvas);
      cleanups.push(() => io.disconnect());

      // input: mouse on desktop, slow sway on touch
      const target = { x: 0, y: 0 };
      const cur = { x: 0, y: 0 };
      const fine = window.matchMedia("(pointer: fine)").matches;
      const onMove = (e: PointerEvent) => {
        target.x = (e.clientX / window.innerWidth) * 2 - 1;
        target.y = (e.clientY / window.innerHeight) * 2 - 1;
      };
      if (fine) {
        window.addEventListener("pointermove", onMove, { passive: true });
        cleanups.push(() => window.removeEventListener("pointermove", onMove));
      }

      const t0 = performance.now();
      const frame = (now: number) => {
        raf = requestAnimationFrame(frame);
        if (!visible || document.hidden) return;
        const t = (now - t0) / 1000;
        if (!fine) {
          target.x = Math.sin(t * 0.25) * 0.7;
          target.y = Math.sin(t * 0.17) * 0.3;
        }
        cur.x += (target.x - cur.x) * 0.045;
        cur.y += (target.y - cur.y) * 0.045;
        const intro = 1 - Math.pow(1 - Math.min(t / 3.2, 1), 3);
        gl.uniform2f(uMouse, cur.x, cur.y);
        gl.uniform1f(uTime, t);
        gl.uniform1f(uIntro, intro);
        gl.uniform1f(uScroll, progressRef.current?.get() ?? 0);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      };
      raf = requestAnimationFrame((n) => {
        frame(n);
        setReady(true);
      });
    })();

    return () => {
      disposed = true;
      cancelAnimationFrame(raf);
      cleanups.forEach((c) => c());
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    };
  }, [image, depth]);

  return (
    <div aria-hidden="true" className={`absolute inset-0 pointer-events-none ${className}`}>
      <canvas
        ref={canvasRef}
        tabIndex={-1}
        className={`block w-full h-full transition-opacity duration-700 ${ready ? "opacity-100" : "opacity-0"}`}
      />
    </div>
  );
}
