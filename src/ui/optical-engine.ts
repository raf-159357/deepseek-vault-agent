import type { UiVibeTheme } from "../settings";

const MODE_INDEX: Record<UiVibeTheme, number> = {
	washi: 0,
	komorebi: 1,
	rain: 2,
	caustics: 3,
	fluid: 4,
};

const THEME_ACCENT: Record<UiVibeTheme, string> = {
	washi: "#5b5280",
	komorebi: "#2c7a5b",
	rain: "#3d6cb0",
	caustics: "#0f8296",
	fluid: "#6855d6",
};

const VERT_SRC = `
attribute vec2 a_pos;
varying vec2 v_uv;
void main() {
  v_uv = a_pos * 0.5 + 0.5;
  gl_Position = vec4(a_pos, 0.0, 1.0);
}
`;

const FRAG_SRC = `
precision mediump float;
varying vec2 v_uv;
uniform float u_time;
uniform vec2  u_res;
uniform vec2  u_ptr;
uniform vec2  u_vel;
uniform vec3  u_ripple0;
uniform float u_dark;
uniform float u_intensity;
uniform int   u_mode;

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}
vec2 hash22(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.xx + p3.yz) * p3.zy);
}
float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash21(i), hash21(i + vec2(1.0, 0.0)), u.x),
    mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}
float fbm(vec2 p) {
  float v = 0.0, amp = 0.5;
  mat2 rot = mat2(0.80, 0.60, -0.60, 0.80);
  for (int i = 0; i < 4; i++) {
    v += amp * vnoise(p);
    p = rot * p * 2.02 + vec2(1.7, 9.2);
    amp *= 0.5;
  }
  return v;
}
float rippleWave(vec2 uv, vec3 rp, float aspect) {
  if (rp.z < 0.0 || rp.z > 1.5) return 0.0;
  float dist = length((uv - rp.xy) * vec2(aspect, 1.0));
  float front = rp.z * 0.52;
  float env = exp(-rp.z * 2.2) * exp(-pow((dist - front) * 14.0, 2.0));
  return sin((dist - front) * 38.0) * env;
}

vec3 renderKomorebi(vec2 uv, float aspect) {
  float t = u_time * 0.22;
  vec2 p = vec2(uv.x * aspect, uv.y);
  mat2 slant = mat2(0.84, -0.54, 0.54, 0.84);
  vec2 wind = vec2(sin(t) * 0.08, cos(t * 0.8) * 0.04) + u_vel * 0.12;
  vec2 ptrShift = (u_ptr - 0.5) * 0.05;
  float cFar = fbm(slant * (p * 2.0 + ptrShift) + wind + vec2(t * 0.12, -t * 0.06));
  float cNear = fbm(slant * (p * vec2(4.2, 2.3) + ptrShift * 1.4) + wind * 1.4);
  float raw = cFar * 0.58 + cNear * 0.42 + rippleWave(uv, u_ripple0, aspect) * 0.10;
  float spot = smoothstep(0.42, 0.76, raw);
  float fringe = smoothstep(0.38, 0.56, raw) * (1.0 - smoothstep(0.56, 0.75, raw));
  vec3 shadowC = mix(vec3(0.86, 0.90, 0.87), vec3(0.06, 0.09, 0.08), u_dark);
  vec3 baseC   = mix(vec3(0.97, 0.975, 0.96), vec3(0.09, 0.13, 0.11), u_dark);
  vec3 sunC    = mix(vec3(1.0, 0.985, 0.94), vec3(0.16, 0.25, 0.20), u_dark);
  vec3 fringeC = mix(vec3(0.97, 0.92, 0.80), vec3(0.20, 0.30, 0.24), u_dark);
  vec3 col = mix(shadowC, sunC, spot);
  col = mix(col, fringeC, fringe * 0.36);
  return mix(baseC, col, mix(0.25, 0.88, u_intensity));
}

vec3 rainLayer(vec2 uv, float scale, float t) {
  vec2 aspect = vec2(2.0, 1.0);
  vec2 st = uv * scale * aspect;
  vec2 id = floor(st);
  st.y += t * 0.22 + hash21(id) * 6.283;
  id = floor(st);
  vec2 gv = fract(st) - 0.5;
  vec2 rnd = hash22(id);
  float x = (rnd.x - 0.5) * 0.70;
  float ph = t * (0.55 + rnd.y * 0.32) + rnd.x * 6.283;
  float y = -sin(ph + sin(ph + sin(ph) * 0.5)) * 0.40;
  vec2 d = (gv - vec2(x, y)) / aspect;
  float drop = smoothstep(0.050, 0.022, length(d));
  vec2 tp = (gv - vec2(x, t * 0.22)) / aspect;
  tp.y = (fract(tp.y * 8.0) - 0.5) / 8.0;
  float tm = smoothstep(-0.02, 0.03, gv.y - y) * smoothstep(0.5, y, gv.y);
  float trail = smoothstep(0.020, 0.008, length(tp)) * tm * 0.7;
  return vec3(d * drop * 24.0, max(drop, trail));
}

vec3 renderRain(vec2 uv, float aspect) {
  float t = u_time * 0.7;
  vec2 p = vec2(uv.x * aspect, uv.y);
  vec3 bg = mix(
    mix(vec3(0.87, 0.90, 0.94), vec3(0.96, 0.97, 0.99), uv.y),
    mix(vec3(0.06, 0.08, 0.13), vec3(0.11, 0.15, 0.22), uv.y),
    u_dark
  );
  float b1 = smoothstep(0.42, 0.04, length(p - vec2(0.24 * aspect, 0.76)));
  float b2 = smoothstep(0.38, 0.04, length(p - vec2(0.82 * aspect, 0.62)));
  bg += mix(vec3(1.0, 0.92, 0.80), vec3(0.92, 0.64, 0.36), u_dark) * b1 * (u_dark > 0.5 ? 0.28 : 0.18);
  bg += mix(vec3(0.78, 0.88, 1.0), vec3(0.36, 0.62, 0.94), u_dark) * b2 * (u_dark > 0.5 ? 0.24 : 0.14);
  vec3 r1 = rainLayer(uv, 4.6, t);
  vec3 r2 = rainLayer(uv + vec2(0.37, 0.19), 7.8, t * 0.82);
  float wet = clamp(r1.z + r2.z * 0.65, 0.0, 1.0) * u_intensity;
  float wipe = smoothstep(0.20, 0.02, length((uv - u_ptr) * vec2(aspect, 1.0))) * 0.4;
  float rim = smoothstep(0.18, 0.72, length(r1.xy + r2.xy)) * 0.48 * u_intensity;
  vec3 fog = mix(bg, mix(vec3(0.95, 0.96, 0.98), vec3(0.13, 0.16, 0.23), u_dark), 0.30);
  return mix(fog, bg + vec3(0.14, 0.18, 0.24) * wet, clamp(wet + wipe, 0.0, 1.0)) + vec3(1.0) * rim * 0.45;
}

float caustic(vec2 p, float t) {
  vec2 i = p;
  float c = 1.0;
  for (int n = 0; n < 3; n++) {
    float tn = t * (1.0 - (3.0 / float(n + 1)));
    i = p + vec2(cos(tn - i.x) + sin(tn + i.y), sin(tn - i.y) + cos(tn + i.x));
    c += 1.0 / length(vec2(p.x / (sin(i.x + tn) / 0.006), p.y / (cos(i.y + tn) / 0.006)));
  }
  c = 1.16 - pow(c / 3.0, 1.4);
  return clamp(pow(abs(c), 7.5), 0.0, 1.0);
}

vec3 renderCaustics(vec2 uv, float aspect) {
  float t = u_time * 0.38;
  vec2 p = (uv - 0.5) * vec2(aspect, 1.0) * 3.2 + (u_ptr - 0.5) * 0.14;
  float rp = rippleWave(uv, u_ripple0, aspect) * 0.22;
  p += vec2(rp, -rp * 0.7);
  vec3 ca = vec3(caustic(p + 0.018, t), caustic(p, t), caustic(p - 0.018, t));
  vec3 base = mix(
    mix(vec3(0.93, 0.97, 0.98), vec3(0.97, 0.99, 0.995), uv.y),
    mix(vec3(0.05, 0.11, 0.15), vec3(0.08, 0.16, 0.21), uv.y),
    u_dark
  );
  float str = mix(0.20, 0.58, u_intensity);
  return u_dark > 0.5
    ? base + ca * vec3(0.28, 0.74, 0.86) * str * 0.6
    : mix(base, base + (ca - 0.16) * vec3(0.20, 0.62, 0.72) * 0.42, str);
}

vec3 renderFluid(vec2 uv, float aspect) {
  float t = u_time * 0.20;
  vec2 p = vec2(uv.x * aspect, uv.y) * 1.4;
  vec2 toP = (uv - u_ptr) * vec2(aspect, 1.0);
  p += vec2(-toP.y, toP.x) * exp(-length(toP) * 3.4) * 0.38;
  float q = fbm(p + vec2(t * 0.28, -t * 0.18));
  float f = fbm(p + 2.0 * vec2(q) + vec2(1.7, 9.2) + t * 0.15);
  vec3 c1 = mix(vec3(0.96, 0.96, 0.99), vec3(0.08, 0.09, 0.16), u_dark);
  vec3 c2 = mix(vec3(0.86, 0.89, 0.99), vec3(0.18, 0.16, 0.34), u_dark);
  vec3 c3 = mix(vec3(0.86, 0.95, 0.97), vec3(0.11, 0.24, 0.34), u_dark);
  vec3 col = mix(mix(c1, c2, smoothstep(0.2, 0.7, f)), c3, smoothstep(0.3, 0.8, q) * 0.62);
  return mix(c1, col, mix(0.32, 0.95, u_intensity));
}

vec3 renderWashi(vec2 uv, float aspect) {
  vec2 p = vec2(uv.x * aspect, uv.y);
  float fiber = fbm(p * vec2(22.0, 7.0)) * 0.5 + fbm(p * vec2(7.0, 22.0)) * 0.5;
  float glow = smoothstep(1.3, 0.0, length(uv - vec2(0.5, 1.05)));
  vec3 l = vec3(0.978, 0.978, 0.984) + (fiber - 0.5) * 0.014 + vec3(0.012, 0.012, 0.018) * glow;
  vec3 d = vec3(0.086, 0.092, 0.114) + (fiber - 0.5) * 0.014 + vec3(0.020, 0.022, 0.036) * glow;
  return mix(l, d, u_dark);
}

void main() {
  float aspect = u_res.x / max(1.0, u_res.y);
  vec3 col;
  if (u_mode == 0)      col = renderWashi(v_uv, aspect);
  else if (u_mode == 1) col = renderKomorebi(v_uv, aspect);
  else if (u_mode == 2) col = renderRain(v_uv, aspect);
  else if (u_mode == 3) col = renderCaustics(v_uv, aspect);
  else                  col = renderFluid(v_uv, aspect);
  float grain = (hash21(gl_FragCoord.xy) - 0.5) * (u_dark > 0.5 ? 0.018 : 0.014);
  gl_FragColor = vec4(clamp(col + grain, 0.0, 1.0), 1.0);
}
`;

interface RippleRing {
	x: number;
	y: number;
	r: number;
	maxR: number;
	life: number;
	maxLife: number;
	color: string;
}

/**
 * 轻量化 30fps / 0.5x 分辨率 WebGL 光学背景引擎（支持静谧纸墨 / 窗边树影 / 窗前微雨 / 晴光水影 / 丝绸流光）。
 * 在弹窗弹出菜单/抽屉或隐藏标签页时自动暂停帧循环，在不支持 WebGL 或 Node 单测桩中静默降级为纯 CSS。
 */
export class OpticalWebGLEngine {
	private gl: WebGLRenderingContext | null = null;
	private program: WebGLProgram | null = null;
	private glAttempted = false;
	private uniforms: Record<string, WebGLUniformLocation | null> = {};
	private fxCtx: CanvasRenderingContext2D | null = null;
	private theme: UiVibeTheme = "washi";
	private dark = false;
	private paused = false;
	private destroyed = false;
	private hasPhoto = false;
	private w = 368;
	private h = 680;
	private ptr = { x: 0.5, y: 0.5, tx: 0.5, ty: 0.5 };
	private vel = { x: 0, y: 0, tx: 0, ty: 0 };
	private ripple = { x: 0.5, y: 0.5, start: -10 };
	private rings: RippleRing[] = [];
	private hadRings = false;
	private rafId = 0;
	private startTime = 0;
	private lastDraw = 0;
	private resizeObs: ResizeObserver | null = null;
	private themeObs: MutationObserver | null = null;

	constructor(
		private readonly hostEl: HTMLElement,
		private readonly bgCanvas: HTMLCanvasElement,
		private readonly fxCanvas: HTMLCanvasElement,
		private readonly photoImg: HTMLImageElement | null,
		initialTheme: UiVibeTheme = "washi"
	) {
		this.startTime = typeof performance !== "undefined" ? performance.now() : Date.now();
		this.dark = this.detectDark();
		this.theme = initialTheme;
		if (initialTheme !== "washi") {
			this.ensureWebGL();
		}
		try {
			this.fxCtx = typeof fxCanvas.getContext === "function" ? fxCanvas.getContext("2d") : null;
		} catch {
			this.fxCtx = null;
		}
		this.resize();
		if (typeof ResizeObserver !== "undefined") {
			this.resizeObs = new ResizeObserver(() => this.resize());
			this.resizeObs.observe(hostEl);
		}
		if (typeof MutationObserver !== "undefined" && typeof activeDocument !== "undefined" && activeDocument.body) {
			this.themeObs = new MutationObserver(() => {
				this.dark = this.detectDark();
			});
			this.themeObs.observe(activeDocument.body, { attributes: true, attributeFilter: ["class"] });
		}
		this.syncLoop();
	}

	private detectDark(): boolean {
		try {
			return !!activeDocument?.body?.classList?.contains("theme-dark");
		} catch {
			return false;
		}
	}

	isWebGLActive(): boolean {
		return this.theme !== "washi" && !!this.gl && !!this.program;
	}

	private ensureWebGL(): void {
		if (this.glAttempted || this.destroyed) return;
		this.glAttempted = true;
		this.initWebGL();
		if (this.gl) {
			this.gl.viewport(0, 0, this.bgCanvas.width, this.bgCanvas.height);
		}
	}

	private shouldAnimate(): boolean {
		if (this.destroyed || this.paused) return false;
		if (this.isWebGLActive()) return true;
		if (this.rings.length > 0 || this.hadRings) return true;
		if (this.hasPhoto) {
			const dx = Math.abs(this.ptr.tx - this.ptr.x);
			const dy = Math.abs(this.ptr.ty - this.ptr.y);
			if (dx > 0.004 || dy > 0.004) return true;
		}
		return false;
	}

	private syncLoop(): void {
		if (this.shouldAnimate()) {
			if (!this.rafId) this.startLoop();
		} else if (this.rafId && typeof window !== "undefined" && typeof window.cancelAnimationFrame === "function") {
			window.cancelAnimationFrame(this.rafId);
			this.rafId = 0;
		}
	}

	private initWebGL(): void {
		if (typeof this.bgCanvas.getContext !== "function") return;
		let gl: WebGLRenderingContext | null = null;
		try {
			gl = this.bgCanvas.getContext("webgl", {
				alpha: false,
				antialias: false,
				powerPreference: "low-power",
			});
		} catch {
			return;
		}
		if (!gl) return;

		const compile = (type: number, src: string): WebGLShader | null => {
			const shader = gl.createShader(type);
			if (!shader) return null;
			gl.shaderSource(shader, src);
			gl.compileShader(shader);
			if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
				gl.deleteShader(shader);
				return null;
			}
			return shader;
		};

		const vs = compile(gl.VERTEX_SHADER, VERT_SRC);
		const fs = compile(gl.FRAGMENT_SHADER, FRAG_SRC);
		if (!vs || !fs) return;
		const prog = gl.createProgram();
		if (!prog) return;
		gl.attachShader(prog, vs);
		gl.attachShader(prog, fs);
		gl.linkProgram(prog);
		if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
			gl.deleteProgram(prog);
			return;
		}

		const buf = gl.createBuffer();
		gl.bindBuffer(gl.ARRAY_BUFFER, buf);
		gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]), gl.STATIC_DRAW);
		const loc = gl.getAttribLocation(prog, "a_pos");
		gl.enableVertexAttribArray(loc);
		gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);

		this.gl = gl;
		this.program = prog;
		for (const name of ["u_time", "u_res", "u_ptr", "u_vel", "u_ripple0", "u_dark", "u_intensity", "u_mode"]) {
			this.uniforms[name] = gl.getUniformLocation(prog, name);
		}
	}

	resize(): void {
		const w = this.hostEl.clientWidth || 380;
		const h = this.hostEl.clientHeight || 680;
		this.w = w;
		this.h = h;
		this.bgCanvas.width = Math.max(120, Math.round(w * 0.5));
		this.bgCanvas.height = Math.max(180, Math.round(h * 0.5));
		if (this.gl) this.gl.viewport(0, 0, this.bgCanvas.width, this.bgCanvas.height);
		if (this.fxCtx) {
			const dpr = Math.min(typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1, 1.5);
			this.fxCanvas.width = Math.round(w * dpr);
			this.fxCanvas.height = Math.round(h * dpr);
			this.fxCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
		}
	}

	setTheme(theme: UiVibeTheme): void {
		this.theme = theme;
		if (theme !== "washi") {
			this.ensureWebGL();
		}
		this.syncLoop();
	}

	setHasPhoto(hasPhoto: boolean): void {
		this.hasPhoto = hasPhoto;
		this.bgCanvas.toggleClass("is-dimmed", hasPhoto);
		if (!hasPhoto && this.photoImg) {
			this.photoImg.setCssProps({ transform: "" });
		}
		this.syncLoop();
	}

	setPaused(paused: boolean): void {
		this.paused = paused;
		this.syncLoop();
	}

	onPointerMove(localX: number, localY: number, dx: number, dy: number): void {
		this.ptr.tx = Math.max(0, Math.min(1, localX / Math.max(1, this.w)));
		this.ptr.ty = 1 - Math.max(0, Math.min(1, localY / Math.max(1, this.h)));
		this.vel.tx = Math.max(-1.4, Math.min(1.4, dx * 0.032));
		this.vel.ty = Math.max(-1.4, Math.min(1.4, -dy * 0.032));
		if (this.hasPhoto || this.isWebGLActive()) this.syncLoop();
	}

	onClick(localX: number, localY: number): void {
		const now = typeof performance !== "undefined" ? performance.now() : Date.now();
		this.ripple = {
			x: Math.max(0, Math.min(1, localX / Math.max(1, this.w))),
			y: 1 - Math.max(0, Math.min(1, localY / Math.max(1, this.h))),
			start: (now - this.startTime) / 1000,
		};
		if (this.rings.length < 4 && this.fxCtx) {
			this.rings.push({
				x: localX,
				y: localY,
				r: 4,
				maxR: 52,
				life: 0,
				maxLife: 0.42,
				color: THEME_ACCENT[this.theme] ?? "#5b5280",
			});
			this.syncLoop();
		}
	}

	private startLoop(): void {
		if (typeof window === "undefined" || typeof window.requestAnimationFrame !== "function") return;
		const tick = (now: number): void => {
			if (this.destroyed) {
				this.rafId = 0;
				return;
			}
			if (!this.shouldAnimate()) {
				this.rafId = 0;
				return;
			}
			this.rafId = window.requestAnimationFrame(tick);
			if (typeof activeDocument !== "undefined" && activeDocument.visibilityState === "hidden") return;

			const dtMs = now - this.lastDraw;
			if (dtMs < 32 && this.rings.length === 0) return;
			const dt = Math.min(0.05, Math.max(0.008, dtMs / 1000));
			this.lastDraw = now;
			const t = (now - this.startTime) / 1000;

			const ease = Math.min(1, dt * 6);
			this.ptr.x += (this.ptr.tx - this.ptr.x) * ease;
			this.ptr.y += (this.ptr.ty - this.ptr.y) * ease;
			this.vel.x += (this.vel.tx - this.vel.x) * Math.min(1, dt * 7);
			this.vel.y += (this.vel.ty - this.vel.y) * Math.min(1, dt * 7);
			this.vel.tx *= Math.pow(0.08, dt);
			this.vel.ty *= Math.pow(0.08, dt);

			if (this.hasPhoto && this.photoImg) {
				const px = (this.ptr.x - 0.5) * -9;
				const py = (this.ptr.y - 0.5) * 9;
				this.photoImg.setCssProps({
					transform: `translate3d(${px.toFixed(1)}px, ${py.toFixed(1)}px, 0) scale(1.04)`,
				});
			}

			if (this.isWebGLActive() && this.gl && this.program) {
				try {
					const gl = this.gl;
					gl.useProgram(this.program);
					gl.uniform1f(this.uniforms.u_time, t);
					gl.uniform2f(this.uniforms.u_res, this.bgCanvas.width, this.bgCanvas.height);
					gl.uniform2f(this.uniforms.u_ptr, this.ptr.x, this.ptr.y);
					gl.uniform2f(this.uniforms.u_vel, this.vel.x, this.vel.y);
					gl.uniform3f(this.uniforms.u_ripple0, this.ripple.x, this.ripple.y, t - this.ripple.start);
					gl.uniform1f(this.uniforms.u_dark, this.dark ? 1.0 : 0.0);
					gl.uniform1f(this.uniforms.u_intensity, 0.68);
					gl.uniform1i(this.uniforms.u_mode, MODE_INDEX[this.theme] ?? 0);
					gl.drawArrays(gl.TRIANGLES, 0, 6);
				} catch {
					this.gl = null;
					this.program = null;
				}
			}

			if (this.fxCtx) {
				if (this.rings.length > 0) {
					this.fxCtx.clearRect(0, 0, this.w, this.h);
					for (let i = this.rings.length - 1; i >= 0; i--) {
						const rp = this.rings[i];
						rp.life += dt;
						if (rp.life >= rp.maxLife) {
							this.rings.splice(i, 1);
							continue;
						}
						const k = rp.life / rp.maxLife;
						const e = 1 - Math.pow(1 - k, 3);
						this.fxCtx.save();
						this.fxCtx.globalAlpha = (1 - k) * 0.24;
						this.fxCtx.strokeStyle = rp.color;
						this.fxCtx.lineWidth = 1.4;
						this.fxCtx.beginPath();
						this.fxCtx.arc(rp.x, rp.y, rp.r + (rp.maxR - rp.r) * e, 0, Math.PI * 2);
						this.fxCtx.stroke();
						this.fxCtx.restore();
					}
					this.hadRings = true;
				} else if (this.hadRings) {
					this.fxCtx.clearRect(0, 0, this.w, this.h);
					this.hadRings = false;
				}
			}
		};
		this.rafId = window.requestAnimationFrame(tick);
	}

	destroy(): void {
		this.destroyed = true;
		if (this.rafId && typeof window !== "undefined" && typeof window.cancelAnimationFrame === "function") {
			window.cancelAnimationFrame(this.rafId);
			this.rafId = 0;
		}
		this.resizeObs?.disconnect();
		this.resizeObs = null;
		this.themeObs?.disconnect();
		this.themeObs = null;
		this.gl = null;
		this.program = null;
		this.fxCtx = null;
	}
}
