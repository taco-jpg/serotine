/** The light on the public page: one lamp, a wall, a floor, and the shadow of whatever stands between.
 *
 * Every shadow is traced from the lamp, so its edge is sharp where a thing touches the floor and soft
 * further out, and the bytes inside it go out of focus with it. Without a graphics card the page draws
 * flatter shadows in CSS instead; see `cast` in landing-stage.tsx. Nothing here reads or keeps a message:
 * it is given pictures of bytes that are already encrypted. */

export type Box = { left: number; width: number; height: number }
export type View = {
  width: number; height: number
  /** Where the wall meets the floor, and the line things stand on. */
  horizon: number; base: number
  /** The lamp: across, and above the line things stand on. */
  light: { x: number; height: number }; power: number
  /** Distance from the lamp to what it shines past. Longer throws longer shadows. */
  reach: number
  slabs: (Box & { radius: number })[]; people: Box[]
  /** Only at night: the door, how far it stands open, and the pane in it the light comes through. */
  door?: Box & { open: number; pane: { left: number; bottom: number; size: number } }
}
export type Colors = Record<"wall" | "floor" | "figure" | "glow" | "shade", [number, number, number]>
export type Stage = {
  /** False once the card has shown that it cannot keep up; the page then does without. `passed` is the
   * time since the frame right before this one, or 0 when there was a pause. */
  draw(view: View, passed: number): boolean
  /** Hands over a picture that lets light through where it is white. */
  sheet(slot: 0 | 1, source: HTMLCanvasElement): void
  colors(next: Colors): void
  destroy(): void
}

const COVER = `#version 300 es
in vec2 at; void main() { gl_Position = vec4(at, 0., 1.); }`

const SHARED = `#version 300 es
precision highp float;
uniform vec2 uSize; uniform float uScale, uHorizon, uBase, uPower, uReach;
uniform vec2 uLight;
uniform vec3 uWall, uFloor, uFigure, uGlow, uShade;
uniform vec4 uSlab[2]; uniform vec3 uPeople[3]; uniform vec4 uDoor; uniform vec3 uPane;
uniform sampler2D uSheetA, uSheetB, uPlaster;
out vec4 result;
const float LEAN = .52;

vec3 toLight(vec3 c) { return pow(c, vec3(2.2)); }
vec3 toScreen(vec3 c) { return pow(max(c, 0.), vec3(1. / 2.2)); }

/* A keyhole, or somebody standing there: 364 wide, 496 tall, measured up from the floor. */
float person(vec2 p) {
  float head = length(p - vec2(182., 314.)) - 182.;
  float side = (abs(p.x - 182.) - mix(160., 92.8, clamp(p.y / 157.4, 0., 1.))) * .92;
  return min(head, max(side, max(-p.y, p.y - 170.)));
}
/* A message: rounded, except for the corner it speaks from. */
float slab(vec2 p, vec4 s, float speaks) {
  vec2 half_ = s.yz * .5, q = p - half_;
  float r = q.y < 0. && q.x * speaks > 0. ? 4. : s.w;
  vec2 d = abs(q) - half_ + r;
  return min(max(d.x, d.y), 0.) + length(max(d, 0.)) - r;
}
float soft(float distance_, float blur) { return 1. - smoothstep(-blur, blur, distance_); }

/* Somebody, turned on a lathe. The lamp is behind them, so it catches their edge; the room fills the rest. */
vec4 standing(vec2 at, vec3 who, vec2 lamp, vec3 fill, float strength) {
  float s = who.y / 364.;
  vec2 p = vec2(at.x - who.x, uBase - at.y) / s;
  float dx = p.x - 182., foot = -34. * sqrt(max(0., 1. - dx * dx / 25600.));
  float head = length(p - vec2(182., 314.)) - 182.;
  float wide = mix(160., 92.8, clamp(p.y / 157.4, 0., 1.));
  float body = max((abs(dx) - wide) * .92, max(foot - p.y, p.y - 190.));
  float inside = soft(min(head, body) * s, .75 / uScale + .25);
  if (inside <= 0.) return vec4(0.);
  vec3 n;
  if (head < 0. && p.y > 150.) { vec2 k = (p - vec2(182., 314.)) / 182.; n = vec3(k, sqrt(max(0., 1. - dot(k, k)))); }
  else { float k = clamp(dx / wide, -1., 1.); n = normalize(vec3(k, .36, sqrt(1. - k * k))); }
  /* Where the head sits on the shoulders it shades them. */
  float tuck = head < 0. && p.y > 150. ? smoothstep(-182., -60., p.y - 314.) * .35 + .65 : 1. - .42 * smoothstep(60., 158., p.y);
  vec3 to = vec3(lamp.x - at.x, uBase - lamp.y - at.y, -.34 * length(lamp - vec2(at.x, uBase - at.y)) - 40.);
  to.y = lamp.y - (uBase - at.y);
  float far = length(to); to /= far;
  float faces = dot(n, to), catches = pow(max((faces + .3) / 1.3, 0.), 2.4), wrap = pow(max((faces + .7) / 1.7, 0.), 1.5);
  float near = strength / (1. + pow(far / 520., 2.));
  vec3 skin = toLight(uFigure);
  /* What is turned away keeps its colour: clay goes deeper there, not grey. */
  float room = .27 + .54 * n.z + .1 * n.y;
  vec3 c = mix(skin * (skin + .12), skin, clamp(room + wrap * near * .5, 0., 1.)) * room * fill;
  c += skin * wrap * near * .62 + skin * catches * near * 1.1;
  c += toLight(uGlow) * pow(1. - n.z, 3.) * catches * near * .75;
  c += toLight(uFloor) * max(-n.y, 0.) * .14 * fill + toLight(uFloor) * skin * smoothstep(90., -30., p.y) * .22 * fill;
  return vec4(c * mix(1., tuck, .8), inside);
}
/* Plaster, lit from the side: its grain shows most close to the lamp. */
vec3 plaster(vec2 p) { return texture(uPlaster, p / 256.).rgb * .62 + texture(uPlaster, p.yx / 611. + .37).rgb * .38 - .5; }
/* A board along the foot of the wall: a lit upper edge, a groove, and the dark line where it meets the floor. */
float skirting(float up, float lit) {
  float board = 30.;
  float edge = exp(-pow((up - board) / .9, 2.)) * .5 * lit - exp(-pow((up - board + 5.) / 1.1, 2.)) * .2;
  return 1. + (up < board ? .07 * lit : -.16 * exp(-(up - board) / 5.)) + edge - .5 * exp(-up / 3.2) - .12 * exp(-up / 18.);
}
float fine(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
void finish(vec3 c) { result = vec4(toScreen(c) + (fine(gl_FragCoord.xy) - .5) / 170., 1.); }
`

const DUSK = `${SHARED}
void main() {
  vec2 at = vec2(gl_FragCoord.x, uSize.y * uScale - gl_FragCoord.y) / uScale;
  vec3 glow = toLight(uGlow), wall = toLight(uWall), floor_ = toLight(uFloor), shade = toLight(uShade);
  vec2 lamp = vec2(uLight.x, uBase - uLight.y);
  vec3 grain = plaster(at), c;
  if (at.y < uHorizon) {
    vec2 away = at - lamp; float d = length(away), span = .3 * length(uSize);
    float lit = pow(1. + d * d / (span * span), -1.5) * uPower;
    float relief = dot(grain.xy, away / (d + 30.));
    lit *= 1. + relief * .8 * smoothstep(900., 60., d) + grain.z * .1;
    c = wall * (.3 + .1 * uPower + 1.55 * lit) + glow * (pow(lit, 6.) * .1 + exp(-d / 40.) * .36 * uPower);
    /* The floor sends some of its warmth back up, and the corner stays dark. */
    float up = uHorizon - at.y;
    c += wall * floor_ * exp(-up / 90.) * .5 * uPower * exp(-abs(away.x) / 700.);
    c *= skirting(up, .5 + lit);
  } else {
    float z = (at.y - uBase) / LEAN, dx = at.x - uLight.x;
    float r = dx * dx + (z + 90.) * (z + 90.) + uLight.y * uLight.y;
    float lit = pow(uLight.y * uLight.y / r, 1.1) * uPower;
    c = floor_ * (.66 + .5 * lit + grain.z * .05 + grain.x * .035 * lit);
    c += glow * floor_ * exp(-dx * dx / 9000.) * .09 * uPower * smoothstep(-40., 60., z);
    c *= 1. - .3 * exp(-(at.y - uHorizon) / 5.);

    /* Back along the ray to the lamp: did it pass beside everybody? */
    float t = uReach / (uReach + max(z, 0.));
    vec2 q = vec2(uLight.x + dx * t, uLight.y * (1. - t));
    float blur = 34. * (1. - t) + .8, dark = 0., through = 0.;
    for (int i = 0; i < 2; i++) if (uSlab[i].y > 0.) {
      vec2 p = vec2(q.x - uSlab[i].x, q.y);
      float covers = soft(slab(p, vec4(uSlab[i].xyz, uSlab[i].w), i == 0 ? -1. : 1.), blur * .6);
      if (covers > 0.) {
        vec2 uv = vec2(p.x / uSlab[i].y, p.y / uSlab[i].z);
        vec2 step_ = vec2(blur * .24) / uSlab[i].yz; float ink = 0., level = log2(1. + blur * .24 * .6 * float(textureSize(uSheetA, 0).x) / uSlab[0].y);
        for (int k = 0; k < 12; k++) {
          float a = float(k) * 2.39996, far = sqrt((float(k) + .5) / 12.);
          vec2 o = uv + vec2(cos(a), sin(a)) * far * step_;
          ink += i == 0 ? textureLod(uSheetA, o, level + .6).r : textureLod(uSheetB, o, level + .6).r;
        }
        dark = max(dark, covers); through = max(through, ink / 12. * covers);
      }
    }
    for (int i = 0; i < 3; i++) if (uPeople[i].y > 0.) {
      float s = uPeople[i].y / 364.;
      dark = max(dark, soft(person(vec2(q.x - uPeople[i].x, q.y) / s) * s, blur * .6));
      /* Right under somebody the floor sees nothing of the room. */
      vec2 under = vec2(at.x - uPeople[i].x - uPeople[i].y * .5, (at.y - uBase) * 3.2) / (uPeople[i].y * .5);
      c *= 1. - .5 * exp(-max(length(under) - .8, 0.) * 5.);
    }
    dark *= step(0., z) * mix(1., .84, 1. - t) * min(uPower * 1.3, 1.);
    c = mix(c, shade * (1.05 + .35 * (1. - t)) + wall * .1 * (1. - t), dark);
    c = mix(c, floor_ * (.86 + .3 * lit) + glow * .035, through * step(0., z) * .97);
    if (uSlab[0].y > 0.) {
      float in_ = max(uSlab[0].x - at.x, at.x - uSlab[0].x - uSlab[0].y);
      c *= 1. - .3 * exp(-abs(at.y - uBase) / 4.) * soft(in_, 12.);
    }
    /* A little polish: whatever stands on the floor is faintly upside down in it. */
    float below = at.y - uBase, mirror = 0.;
    if (below > 0. && below < 90.) {
      if (uSlab[0].y > 0.) mirror = soft(slab(vec2(at.x - uSlab[0].x, below), uSlab[0], -1.), 1.5 + below * .1);
      for (int i = 0; i < 3; i++) if (uPeople[i].y > 0.) { float s = uPeople[i].y / 364.; mirror = max(mirror, soft(person(vec2(at.x - uPeople[i].x, below) / s) * s, 1.5 + below * .1)); }
      c += toLight(uFigure) * mirror * .13 * exp(-below / 20.) * smoothstep(90., 50., below) * uPower;
    }
    /* By the edge of the scene the floor is simply the colour of the page below it. */
    c = mix(c, floor_, smoothstep(.62, 1., (at.y - uBase) / (uSize.y - uBase)));
  }
  for (int i = 0; i < 3; i++) if (uPeople[i].y > 0.) { vec4 who = standing(at, uPeople[i], uLight, vec3(1.), uPower); c = mix(c, who.rgb, who.a); }
  finish(c);
}`

const NIGHT = `${SHARED}
float pane(vec2 q, float blur) {
  vec2 uv = vec2(q.x - uPane.x, uPane.z + uPane.y - q.y) / uPane.z;
  if (any(greaterThan(abs(uv - .5), vec2(.5 + blur / uPane.z)))) return 0.;
  float sum = 0., level = log2(1. + blur * .5 * float(textureSize(uSheetA, 0).x) / uPane.z);
  for (int k = 0; k < 16; k++) {
    float a = float(k) * 2.39996;
    sum += textureLod(uSheetA, clamp(uv + vec2(cos(a), sin(a)) * sqrt((float(k) + .5) / 16.) * blur / uPane.z, 0., 1.), level).r;
  }
  /* The glass ends in one clean slope, not sixteen small steps. */
  vec2 out_ = (abs(uv - .5) - .5) * uPane.z;
  return sum / 16. * soft(out_.x, blur * .8) * soft(out_.y, blur * .8);
}
float turned(vec2 a, vec2 b) { return a.x * b.y - a.y * b.x; }
/* What reaches a place on the floor: past the door, or through the pane in it, wherever the door stands.
   Seen from above the lamp is uReach behind the doorway and the door turns around its left post. */
float through(float dx, float z) {
  float t = uReach / (uReach + z), blur = 7. * (1. - t) + .3;
  vec2 q = vec2(uLight.x + dx * t, uLight.y * (1. - t));
  if (uDoor.w <= 0.) return pane(q, blur);
  vec2 leaf = uDoor.y * vec2(cos(uDoor.w), sin(uDoor.w)), ray = vec2(dx, z + uReach), from = vec2(uLight.x - uDoor.x, -uReach);
  float met = -turned(from, leaf) / turned(ray, leaf), along = turned(from, ray) / turned(leaf, ray), high = uLight.y * (1. - met), stopped = 0., shines = 0.;
  if (met > 0. && met < 1.03) {
    float wide = 7. * max(1. - met, 0.) + .3;
    /* Nothing gets past the hinges, and its foot ends softly where it meets the floor. */
    stopped = soft((along - 1.) * uDoor.y, wide) * soft(high - uDoor.z, wide) * soft((met - 1.) * (z + uReach), 3.);
    shines = pane(vec2(uDoor.x + along * uDoor.y, high), wide);
  }
  float open = soft(max(uDoor.x - q.x, q.x - uDoor.x - uDoor.y), blur) * soft(q.y - uDoor.z, blur);
  return max(shines, open * (1. - stopped) * smoothstep(0., .06, uDoor.w));
}
void main() {
  vec2 at = vec2(gl_FragCoord.x, uSize.y * uScale - gl_FragCoord.y) / uScale;
  vec3 glow = toLight(uGlow), wall = toLight(uWall), floor_ = toLight(uFloor), c;
  vec3 grain = plaster(at);
  float mid = uDoor.x + uDoor.y * .5, up = uBase - at.y;
  /* How far outside the door: the light finds every gap around it. */
  vec2 d = vec2(abs(at.x - mid) - uDoor.y * .5, up - uDoor.z);
  float gap = length(max(d, 0.)) + min(max(d.x, d.y), 0.);
  vec2 pool = vec2(mid + (mid - uLight.x) * .5, uBase + 110.);
  float wideOpen = sin(min(uDoor.w, 1.57)), bounce = uPower * (1. + 1.5 * wideOpen) / (1. + pow(length(at - pool) / (.3 * uSize.x), 2.));
  if (at.y < uHorizon) {
    c = wall * (.42 + 1.1 * bounce + grain.z * .12 + grain.y * .5 * bounce);
    c += glow * uPower * (exp(-max(gap, 0.) / 2.2) * .34 + exp(-max(gap, 0.) / 26.) * .035) * (1. + grain.x * .8);
    c *= skirting(uHorizon - at.y, .5 + bounce);
  } else {
    float z = (at.y - uBase) / LEAN, dx = at.x - uLight.x;
    c = floor_ * (.34 + .55 * bounce + grain.z * .06);
    c *= 1. - .4 * exp(-(at.y - uHorizon) / 6.);
    float t = uReach / (uReach + max(z, 0.));
    float lit = through(dx, max(z, 0.)) * step(0., z), fade = pow(t, 1.5) * uPower;
    c += (toLight(uFigure) * .5 + glow * .5) * lit * fade * (1.02 + grain.z * .16);
    /* Under the door, and a little around where the pattern falls. */
    float sill = soft(abs(at.x - mid) - uDoor.y * .5 + 3., 5. + max(z, 0.) * .5);
    c += glow * uPower * sill * (1. - wideOpen) * step(0., z) * (exp(-z / 7.) * .8 + exp(-z / 60.) * .07);
    for (int i = 0; i < 3; i++) if (uPeople[i].y > 0.) {
      vec2 under = vec2(at.x - uPeople[i].x - uPeople[i].y * .5, (at.y - uBase) * 3.2) / (uPeople[i].y * .5);
      c *= 1. - .6 * exp(-max(length(under) - .8, 0.) * 4.);
    }
  }
  for (int i = 0; i < 3; i++) if (uPeople[i].y > 0.) {
    vec4 who = standing(at, uPeople[i], vec2(pool.x, -30.), vec3(.17, .19, .22) * (1. + wideOpen), uPower * (1.15 + wideOpen));
    c = mix(c, who.rgb, who.a);
  }
  finish(c);
}`

/** A patch of plaster that repeats without a seam: its slope in two directions, and its tone. */
function plaster(size = 256): Uint8Array {
  let state = 20_011
  const random = () => { state = Math.imul(state ^ (state >>> 15), 0x2c1b3c6d) + 0x6d2b79f5 | 0; return ((state ^ (state >>> 12)) >>> 0) / 2 ** 32 }
  const height = new Float32Array(size * size)
  for (const [cells, weight, stretch] of [[6, 1, 2], [40, .3, 1], [128, .4, 1], [256, .5, 1]] as const) {
    const wide = Math.max(2, cells / stretch), grid = Float32Array.from({ length: wide * cells }, random)
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      const u = x / size * wide, v = y / size * cells, i = Math.floor(u), j = Math.floor(v)
      const a = (u - i) ** 2 * (3 - 2 * (u - i)), b = (v - j) ** 2 * (3 - 2 * (v - j))
      const at = (m: number, n: number) => grid[(j + n) % cells * wide + (i + m) % wide]
      height[y * size + x] += weight * ((at(0, 0) * (1 - a) + at(1, 0) * a) * (1 - b) + (at(0, 1) * (1 - a) + at(1, 1) * a) * b - .5)
    }
  }
  const out = new Uint8Array(size * size * 4), byte = (value: number) => Math.min(255, Math.max(0, 127.5 + value * 127.5))
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const here = y * size + x, right = y * size + (x + 1) % size, down = (y + 1) % size * size + x
    out.set([byte((height[right] - height[here]) * 1.6), byte((height[down] - height[here]) * 1.6), byte(height[here] * .9), 255], here * 4)
  }
  return out
}

export function createStage(canvas: HTMLCanvasElement, hour: "dusk" | "night"): Stage | null {
  // A browser that would paint this on the processor does better with the page's CSS shadows.
  const gl = canvas.getContext("webgl2", { alpha: false, antialias: false, depth: false, stencil: false, powerPreference: "low-power", failIfMajorPerformanceCaveat: true })
  if (!gl) return null
  const program = gl.createProgram()
  for (const [kind, source] of [[gl.VERTEX_SHADER, COVER], [gl.FRAGMENT_SHADER, hour === "dusk" ? DUSK : NIGHT]] as const) {
    const shader = gl.createShader(kind)
    if (!shader) return null
    gl.shaderSource(shader, source); gl.compileShader(shader); gl.attachShader(program, shader); gl.deleteShader(shader)
  }
  gl.linkProgram(program)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) { gl.deleteProgram(program); return null }
  gl.useProgram(program)
  const places = new Map<string, WebGLUniformLocation | null>()
  const at = (name: string) => { if (!places.has(name)) places.set(name, gl.getUniformLocation(program, name)); return places.get(name)! }

  const buffer = gl.createBuffer(), corner = gl.getAttribLocation(program, "at")
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW)
  gl.enableVertexAttribArray(corner); gl.vertexAttribPointer(corner, 2, gl.FLOAT, false, 0, 0)

  const textures = [0, 1, 2].map(unit => {
    const texture = gl.createTexture(), edge = unit === 2 ? gl.REPEAT : gl.CLAMP_TO_EDGE
    gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, texture)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, edge); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, edge)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR)
    if (unit === 2) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 256, 256, 0, gl.RGBA, gl.UNSIGNED_BYTE, plaster())
    else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 255]))
    gl.generateMipmap(gl.TEXTURE_2D)
    return texture
  })
  gl.uniform1i(at("uSheetA"), 0); gl.uniform1i(at("uSheetB"), 1); gl.uniform1i(at("uPlaster"), 2)

  // Sharp enough for small type, and never more pixels than a modest card draws in one frame.
  let slow = 0, detail = 1
  return {
    draw(view, passed) {
      // Thirty a second is a phone saving its battery, not one that can't keep up.
      if (passed > 40) slow += passed > 60 ? 4 : 1; else slow = Math.max(0, slow - 1)
      if (slow > 24) { if (detail < .5) return false; detail *= .7; slow = 0 }
      const scale = Math.min(devicePixelRatio, 2, Math.sqrt(3.4e6 / (view.width * view.height))) * detail
      const wide = Math.round(view.width * scale), high = Math.round(view.height * scale)
      if (canvas.width !== wide || canvas.height !== high) { canvas.width = wide; canvas.height = high; gl.viewport(0, 0, wide, high) }
      gl.uniform2f(at("uSize"), view.width, high / scale); gl.uniform1f(at("uScale"), scale)
      gl.uniform1f(at("uHorizon"), view.horizon); gl.uniform1f(at("uBase"), view.base)
      gl.uniform2f(at("uLight"), view.light.x, view.light.height); gl.uniform1f(at("uPower"), view.power); gl.uniform1f(at("uReach"), view.reach)
      for (let index = 0; index < 2; index++) { const slab = view.slabs[index]; gl.uniform4f(at(`uSlab[${index}]`), slab?.left ?? 0, slab?.width ?? 0, slab?.height ?? 0, slab?.radius ?? 0) }
      for (let index = 0; index < 3; index++) { const who = view.people[index]; gl.uniform3f(at(`uPeople[${index}]`), who?.left ?? 0, who?.width ?? 0, who?.height ?? 0) }
      if (view.door) { gl.uniform4f(at("uDoor"), view.door.left, view.door.width, view.door.height, view.door.open); gl.uniform3f(at("uPane"), view.door.pane.left, view.door.pane.bottom, view.door.pane.size) }
      gl.drawArrays(gl.TRIANGLES, 0, 3)
      return true
    },
    sheet(slot, source) {
      gl.activeTexture(gl.TEXTURE0 + slot)
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source); gl.generateMipmap(gl.TEXTURE_2D)
    },
    colors(next) { for (const [name, color] of Object.entries(next)) gl.uniform3fv(at(`u${name[0].toUpperCase()}${name.slice(1)}`), color) },
    destroy() { textures.forEach(texture => gl.deleteTexture(texture)); gl.deleteBuffer(buffer); gl.deleteProgram(program) },
  }
}

/** Reads the palette's colours as the screen shows them, whatever notation they are written in. */
export function readColors(root: HTMLElement): Colors {
  const brush = Object.assign(document.createElement("canvas"), { width: 1, height: 1 }).getContext("2d", { willReadFrequently: true })!
  const probe = root.appendChild(document.createElement("i"))
  probe.hidden = true
  const read = (name: string) => {
    probe.style.color = `var(--${name})`
    brush.clearRect(0, 0, 1, 1); brush.fillStyle = getComputedStyle(probe).color; brush.fillRect(0, 0, 1, 1)
    return Array.from(brush.getImageData(0, 0, 1, 1).data.slice(0, 3), value => value / 255) as [number, number, number]
  }
  try { return { wall: read("wall"), floor: read("floor"), figure: read("figure"), glow: read("glow"), shade: read("shade") } } finally { probe.remove() }
}

/** Writes bytes onto the sheet a message's shadow is cut from, as large as its size allows. */
export function writeBytes(canvas: HTMLCanvasElement, bytes: string[], width: number, height: number, font: string) {
  const sharp = Math.min(3, 2200 / width), brush = canvas.getContext("2d")!
  const inset = Math.min(26, width * .09), wide = width - inset * 2, high = height - 22
  // A cell is a little wider than it is tall; take the row length that fills the sheet best.
  const columns = Math.max(3, Math.min(bytes.length, Math.round(Math.sqrt(bytes.length * wide / high / 1.42)))), rows = Math.ceil(bytes.length / columns)
  const cell = wide / columns, row = high / rows, size = Math.min(cell / 1.5, row * .98)
  canvas.width = Math.round(width * sharp); canvas.height = Math.round(height * sharp)
  brush.setTransform(sharp, 0, 0, sharp, 0, 0)
  brush.fillStyle = "black"; brush.fillRect(0, 0, width, height)
  brush.fillStyle = "white"; brush.textAlign = "center"; brush.textBaseline = "middle"; brush.font = `600 ${size}px ${font}`
  brush.letterSpacing = `${size * .015}px` // Keeps "ff" two letters.
  bytes.forEach((byte, index) => brush.fillText(byte, inset + (index % columns + .5) * cell, 12 + (Math.floor(index / columns) + .5) * row))
}
