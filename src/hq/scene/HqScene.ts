import { Application, Assets, Container, Graphics, Rectangle, Sprite, Spritesheet, Texture, TilingSprite, type Ticker } from 'pixi.js';
import type { EmployeeState, Provider, RoomId } from '../types';
import { clampCamera, DESK, overviewCamera, pathBetween, ROOMS, roomAt, roomById, roomCamera, spotFor, WORLD, type Camera, type Point, type Region, type Spot } from './world';

export interface SceneEmployee { id: string; state: EmployeeState }
export interface SceneData { employees: SceneEmployee[]; providers: Partial<Record<Provider, 'live' | 'stale' | 'none' | 'error'>>; meeting: boolean }
export interface SceneCallbacks {
  onRoom(id: RoomId): void;
  onHover(id: RoomId | null): void;
  /** Called every frame with screen positions, so labels can be real HTML buttons. */
  onFrame(project: (p: Point) => Point, scale: number, people: Map<string, Point & { h: number }>): void;
}

interface Actor {
  id: string; body: Sprite; bubble: Sprite; shadow: Graphics; state: EmployeeState; spot: Spot; path: Point[]; x: number; y: number; t: number; cheer: number;
}
const BUBBLE: Partial<Record<EmployeeState, string>> = { needs_approval: 'icon/ask', blocked: 'icon/alert', offline: 'icon/sleep', in_meeting: 'icon/chat' };
const SPEED = 118; // world px per second

/** Draws the building. It knows nothing about the business: it receives states and shows them. */
export class HqScene {
  private app = new Application();
  private world = new Container();
  private people = new Container();
  private actors = new Map<string, Actor>();
  private dim = new Map<RoomId, Graphics>();
  private glow = new Map<string, Graphics>();
  private hover = new Graphics();
  private stars: Graphics[] = [];
  private pinLight = new Graphics();
  private sheet!: Spritesheet;
  private cam: Camera = { x: 0, y: 0, scale: 1 };
  private target: Camera | null = null;
  private from: Camera = this.cam;
  private tween = 1;
  private region: Region = { left: 0, top: 0, width: 1, height: 1 };
  private room: RoomId | null = null;
  private free = false;
  private time = 0;
  private ready = false;
  private dead = false;
  private linear = false;
  private textures: Texture[] = [];
  private cleanup: (() => void)[] = [];
  private reduced = false;
  private pending: SceneData | null = null;

  constructor(private host: HTMLElement, private cb: SceneCallbacks) {}

  async start() {
    const mq = matchMedia('(prefers-reduced-motion: reduce)');
    this.reduced = mq.matches;
    await this.app.init({ resizeTo: this.host, background: '#171029', antialias: false, autoDensity: true, resolution: Math.min(devicePixelRatio || 1, 2), preference: 'webgl' });
    if (this.dead) return this.app.destroy(true);
    this.host.appendChild(this.app.canvas);
    this.app.canvas.setAttribute('aria-hidden', 'true');
    const files = { skyline: 'skyline.png', entrance: 'entrance.png', floor: 'floor.png', palm: 'palm.png', plant: 'plant.png', cooler: 'cooler.png', coffee: 'coffee.png', sofa: 'sofa.png', ...Object.fromEntries(ROOMS.map((r) => [r.id, `rooms/${r.id}.png`])) };
    const load = async (f: string) => { const t = await Assets.load<Texture>({ src: `/hq/${f}`, data: { autoGenerateMipmaps: true } }); this.textures.push(t); return t; };
    const [json, people, ...rest] = await Promise.all([fetch('/hq/people.json').then((r) => r.json()), load('people.png'), ...Object.values(files).map(load)]);
    if (this.dead) return this.app.destroy(true);
    this.sheet = new Spritesheet(people as Texture, json);
    await this.sheet.parse();
    const tex = Object.fromEntries(Object.keys(files).map((k, i) => [k, rest[i] as Texture]));
    this.build(tex);
    this.input();
    this.app.ticker.add(this.tick);
    this.ready = true;
    this.layout();
    this.cam = this.goal();
    if (this.pending) this.setData(this.pending, true);
  }

  destroy() {
    this.dead = true;
    for (const f of this.cleanup) f();
    if (this.ready) { this.ready = false; this.app.destroy({ removeView: true }, { children: true }); }
  }

  /* ---------- building ---------- */
  private build(t: Record<string, Texture>) {
    const w = this.world, add = (tex: Texture, x: number, y: number, s = 1) => { const o = new Sprite(tex); o.position.set(x, y); o.scale.set(s); w.addChild(o); return o; };
    const ground = new Graphics().rect(-3000, 60, 7600, 1700).fill('#2a1c45').rect(-3000, WORLD.h, 7600, 900).fill('#3b2856');
    w.addChild(new Graphics().rect(-3000, -2200, 7600, 1700).fill('#140d2b'));
    const sky = add(t.skyline, WORLD.w / 2 - 1920, -562, 1.6);
    for (let i = 0; i < 34; i++) {
      const s = new Graphics().rect(0, 0, 2, 2).fill('#fff'); s.position.set((i * 397) % 2600 - 480, -560 + ((i * 131) % 330)); this.stars.push(s); w.addChild(s);
    }
    void sky; w.addChild(ground);
    for (const side of [-1, 1]) for (let i = 0; i < 26; i++) {
      const x = side < 0 ? -70 - ((i * 83) % 900) : WORLD.w + 10 + ((i * 97) % 900), p = add(t.palm, x, 40 + i * 36, 1.5); p.tint = 0x8d7bb5;
    }
    w.addChild(new Graphics().rect(-14, -12, WORLD.w + 28, WORLD.floor + 12).fill('#120b20').rect(-9, -7, WORLD.w + 18, WORLD.floor + 7).fill('#d8b6bd').rect(-3, -2, WORLD.w + 6, WORLD.floor + 2).fill('#241633'));
    const floor = new TilingSprite({ texture: t.floor, width: WORLD.w, height: WORLD.floor }); w.addChild(floor);
    // Light falls from each room onto the hall in front of it.
    const pools = new Graphics();
    for (const r of ROOMS) for (let k = 0; k < 4; k++) pools.rect(r.x + 14 + k * 9, r.y + r.h, r.w - 28 - k * 18, 10 + k * 8).fill({ color: '#ffd9c9', alpha: 0.05 });
    w.addChild(pools);
    for (const r of ROOMS) add(t[r.id], r.x, r.y);
    add(t.plant, 1163, 146); add(t.palm, 1160, 262 + 24); add(t.palm, 415, 100); add(t.cooler, 418, 560); add(t.coffee, 1166, 560); add(t.plant, 408, 760); add(t.plant, 1168, 742); add(t.palm, 766, 96);
    for (const r of ROOMS) {
      const g = new Graphics().rect(r.x + 3, r.y + 3, r.w - 6, r.h - 6).fill({ color: '#0d0720', alpha: 1 }); g.alpha = 0; this.dim.set(r.id, g); w.addChild(g);
    }
    for (const [id, d] of Object.entries(DESK)) {
      const g = new Graphics().ellipse(0, 0, 44, 26).fill({ color: '#8f7bff', alpha: 0.35 }).ellipse(0, 0, 28, 16).fill({ color: '#b9f5ff', alpha: 0.25 });
      g.position.set(d.x, d.y - 42); g.blendMode = 'add'; g.alpha = 0; this.glow.set(id, g); w.addChild(g);
    }
    this.pinLight.ellipse(0, 0, 46, 60).fill({ color: '#b58cff', alpha: 0.3 }); this.pinLight.position.set(806, 645); this.pinLight.blendMode = 'add'; w.addChild(this.pinLight);
    this.hover.alpha = 0; w.addChild(this.hover);
    this.people.sortableChildren = true; w.addChild(this.people);
    add(t.entrance, 0, WORLD.floor);
    this.app.stage.addChild(w);
  }

  /* ---------- state ---------- */
  setData(d: SceneData, instant = false) {
    this.pending = d;
    if (!this.ready) return;
    for (const r of ROOMS) if (r.provider) this.dim.get(r.id)!.alpha = { live: 0, stale: 0.18, error: 0.3, none: 0.42 }[d.providers[r.provider] ?? 'none'];
    const attending = d.employees.filter((e) => e.state === 'in_meeting').map((e) => e.id);
    for (const e of d.employees) {
      const spot = spotFor(e.id, e.state, attending);
      let a = this.actors.get(e.id);
      if (!a) {
        const body = new Sprite(), bubble = new Sprite(), shadow = new Graphics().ellipse(0, 0, 15, 4).fill({ color: '#160c26', alpha: 0.35 });
        body.anchor.set(0.5, 1); bubble.anchor.set(0.5, 1); this.people.addChild(shadow, body, bubble);
        a = { id: e.id, body, bubble, shadow, state: e.state, spot, path: [], x: spot.x, y: spot.y, t: (e.id.length * 7) % 5, cheer: 0 };
        this.actors.set(e.id, a);
      } else if (a.spot.x !== spot.x || a.spot.y !== spot.y || a.spot.pose !== spot.pose) {
        if (instant || this.reduced) { a.x = spot.x; a.y = spot.y; a.path = []; }
        else a.path = pathBetween(a.path.length ? { x: a.x, y: a.y, pose: 'stand', room: null } : a.spot, spot);
      }
      a.state = e.state; a.spot = spot;
    }
  }
  /** A task was just completed by this employee. */
  celebrate(id: string) { const a = this.actors.get(id); if (a) a.cheer = 2.6; }

  private draw(a: Actor, dt: number) {
    const f = this.sheet.textures; a.t += dt;
    let y = a.y, name: string, bubbleY: number, alpha = 1;
    if (a.path.length) {
      const p = a.path[0], dx = p.x - a.x, dy = p.y - a.y, dist = Math.hypot(dx, dy), step = SPEED * dt;
      if (dist <= step) { a.x = p.x; a.y = p.y; a.path.shift(); } else { a.x += (dx / dist) * step; a.y += (dy / dist) * step; }
      const walk = `${a.id}/walk${1 + (Math.floor(a.t * 5) % 2)}`, has = !!f[walk];
      name = has ? walk : `${a.id}/stand`; y = a.y - (has ? 0 : Math.abs(Math.sin(a.t * 9)) * 3);
      if (Math.abs(dx) > 1) a.body.scale.x = dx < 0 ? -1 : 1;
      bubbleY = a.y - 82;
    } else if (a.spot.pose === 'desk' || a.spot.pose === 'chair-near') {
      const typing = a.state === 'working' && !this.reduced;
      name = `${a.id}/type${typing ? Math.floor(a.t * 6) % 2 : 0}`; a.body.scale.x = 1;
      y = a.y - 12 + (typing ? Math.floor(a.t * 3) % 2 : a.state === 'offline' ? 4 : 0); bubbleY = y - 44;
      if (a.state === 'offline') alpha = 0.55;
    } else {
      name = a.cheer > 0 && f[`${a.id}/cheer`] ? `${a.id}/cheer` : `${a.id}/stand`; a.body.scale.x = 1;
      y = a.spot.pose === 'chair-far' ? a.y : a.y - (this.reduced ? 0 : Math.sin(a.t * 1.7) > 0.6 ? 1 : 0); bubbleY = y - 80;
    }
    if (a.cheer > 0) a.cheer -= dt;
    const seatedFar = !a.path.length && a.spot.pose === 'chair-far';
    a.body.texture = seatedFar ? this.bust(a.id) : f[name] ?? f[`${a.id}/stand`];
    if (seatedFar) { y = a.y + 8; bubbleY = y - 50; }
    a.body.position.set(Math.round(a.x), Math.round(y)); a.body.alpha = alpha; a.body.zIndex = a.y;
    a.shadow.visible = a.path.length > 0 || a.spot.pose === 'stand'; a.shadow.position.set(a.x, a.y - 2); a.shadow.zIndex = a.y - 1;
    const icon = a.cheer > 0 ? 'icon/ok' : a.path.length ? null : BUBBLE[a.state];
    a.bubble.visible = !!icon;
    if (icon) { a.bubble.texture = f[icon]; a.bubble.scale.set(1.25); a.bubble.zIndex = 5000; a.bubble.position.set(a.x + (a.state === 'offline' ? 16 : 0), bubbleY + (this.reduced ? 0 : Math.sin(a.t * 3) * 2)); }
    const g = this.glow.get(a.id)!, on = a.state === 'working' && !a.path.length;
    g.alpha += ((on ? 0.55 + 0.2 * Math.sin(a.t * 4) : 0) - g.alpha) * Math.min(1, dt * 6);
    return { x: a.x, y: Math.round(y), h: a.body.height };
  }
  private busts = new Map<string, Texture>();
  /** Head and shoulders, for the chairs behind the meeting table. */
  private bust(id: string) {
    let t = this.busts.get(id);
    if (!t) { const s = this.sheet.textures[`${id}/stand`]; t = new Texture({ source: s.source, frame: new Rectangle(s.frame.x, s.frame.y, s.frame.width, 47) }); this.busts.set(id, t); }
    return t;
  }

  /* ---------- camera ---------- */
  setRegion(r: Region) { this.region = r; if (this.ready) this.layout(); }
  focus(room: RoomId | null) {
    if (room === this.room && !this.free) return;
    this.room = room; this.free = false; this.go();
  }
  zoomBy(k: number, at?: Point) {
    const p = at ?? { x: this.region.left + this.region.width / 2, y: this.region.top + this.region.height / 2 }, min = overviewCamera(this.region).scale, c = this.target ?? this.cam;
    const scale = Math.min(3, Math.max(min, c.scale * k)), r = scale / c.scale;
    this.free = true; this.target = null; this.tween = 1;
    this.cam = clampCamera({ scale, x: p.x - (p.x - c.x) * r, y: p.y - (p.y - c.y) * r }, this.region);
  }
  private goal() { return this.room ? roomCamera(this.room, this.region) : overviewCamera(this.region); }
  private layout() { if (this.free) this.cam = clampCamera(this.cam, this.region); else this.go(); }
  private go() {
    if (!this.ready) return;
    this.from = this.cam; this.target = this.goal(); this.tween = this.reduced ? 1 : 0;
    if (this.reduced) { this.cam = this.target; this.target = null; }
  }

  private tick = (tk: Ticker) => {
    const dt = Math.min(tk.deltaMS / 1000, 0.1); this.time += dt;
    if (this.target) {
      this.tween = Math.min(1, this.tween + dt / 0.75);
      const e = 1 - (1 - this.tween) ** 3, a = this.from, b = this.target, s = a.scale * (b.scale / a.scale) ** e;
      // Interpolating the centre point keeps the move straight while the scale changes.
      const cx = this.region.left + this.region.width / 2, cy = this.region.top + this.region.height / 2;
      const wx = (cx - a.x) / a.scale + ((cx - b.x) / b.scale - (cx - a.x) / a.scale) * e, wy = (cy - a.y) / a.scale + ((cy - b.y) / b.scale - (cy - a.y) / a.scale) * e;
      this.cam = { scale: s, x: cx - wx * s, y: cy - wy * s };
      if (this.tween >= 1) { this.cam = b; this.target = null; }
    }
    const c = this.cam;
    this.world.scale.set(c.scale); this.world.position.set(Math.round(c.x), Math.round(c.y));
    // Pixel art is drawn with hard edges when enlarged and smoothed when reduced.
    const linear = c.scale * this.app.renderer.resolution < 1.4;
    if (linear !== this.linear) { this.linear = linear; for (const t of this.textures) t.source.scaleMode = linear ? 'linear' : 'nearest'; }
    if (!this.reduced) {
      this.stars.forEach((s, i) => { s.alpha = 0.35 + 0.55 * Math.abs(Math.sin(this.time * 0.7 + i * 1.7)); });
      this.pinLight.alpha = 0.55 + 0.3 * Math.sin(this.time * 1.4);
    }
    const at = new Map<string, Point & { h: number }>();
    for (const a of this.actors.values()) at.set(a.id, this.draw(a, dt));
    this.cb.onFrame((p) => ({ x: p.x * c.scale + Math.round(c.x), y: p.y * c.scale + Math.round(c.y) }), c.scale, at);
  };

  highlight(id: RoomId | null) {
    this.hover.clear();
    if (id && id !== this.room) { const r = roomById[id]; this.hover.roundRect(r.x + 2, r.y + 2, r.w - 4, r.h - 4, 4).fill({ color: '#b58cff', alpha: 0.1 }).stroke({ color: '#c9a8ff', width: 3 }); this.hover.alpha = 1; } else this.hover.alpha = 0;
  }

  /* ---------- pointer ---------- */
  private input() {
    const el = this.app.canvas, active = new Map<number, Point>(); let moved = 0, pinch = 0;
    const on = <K extends keyof HTMLElementEventMap>(n: K, f: (e: HTMLElementEventMap[K]) => void, o?: AddEventListenerOptions) => { el.addEventListener(n, f as EventListener, o); this.cleanup.push(() => el.removeEventListener(n, f as EventListener)); };
    const pos = (e: MouseEvent): Point => { const b = el.getBoundingClientRect(); return { x: e.clientX - b.left, y: e.clientY - b.top }; };
    const find = (p: Point) => roomAt((p.x - this.cam.x) / this.cam.scale, (p.y - this.cam.y) / this.cam.scale);
    el.style.touchAction = 'none';
    on('pointerdown', (e) => { active.set(e.pointerId, pos(e)); if (active.size === 1) moved = 0; el.setPointerCapture(e.pointerId); });
    on('pointermove', (e) => {
      const p = pos(e), was = active.get(e.pointerId);
      if (!was) { const r = find(p); el.style.cursor = r && r.id !== this.room ? 'pointer' : 'grab'; this.cb.onHover(r?.id ?? null); return; }
      active.set(e.pointerId, p);
      if (active.size === 2) {
        const [a, b] = [...active.values()], d = Math.hypot(a.x - b.x, a.y - b.y);
        if (pinch) this.zoomBy(d / pinch, { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
        pinch = d; moved = 99; return;
      }
      moved += Math.abs(p.x - was.x) + Math.abs(p.y - was.y);
      if (moved > 6) { this.free = true; this.target = null; this.cam = clampCamera({ ...this.cam, x: this.cam.x + p.x - was.x, y: this.cam.y + p.y - was.y }, this.region); el.style.cursor = 'grabbing'; }
    });
    const up = (e: PointerEvent) => { const p = active.get(e.pointerId); active.delete(e.pointerId); pinch = 0; if (e.type === 'pointerup' && p && moved <= 6) { const r = find(p); if (r) this.cb.onRoom(r.id); } };
    on('pointerup', up); on('pointercancel', up); on('pointerleave', () => this.cb.onHover(null));
    on('wheel', (e) => { e.preventDefault(); this.zoomBy(Math.exp(-e.deltaY * 0.0015), pos(e)); }, { passive: false });
  }
}
