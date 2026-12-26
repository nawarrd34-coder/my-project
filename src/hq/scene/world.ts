import type { EmployeeState, Provider, RoomId } from '../types';

/** Office geometry in world pixels. Room art is in public/hq/rooms, drawn from the visual references. */
export const WORLD = { w: 1622, h: 1038, floor: 850, sky: -215 };

export interface Room { id: RoomId; label: string; x: number; y: number; w: number; h: number; provider?: Provider; view: string }
export const ROOMS: Room[] = [
  { id: 'creative', label: 'Creative Studio', x: 0, y: 0, w: 412, h: 222, view: 'creative' },
  { id: 'social', label: 'Social Media HQ', x: 472, y: 9, w: 299, h: 213, provider: 'tiktok', view: 'social' },
  { id: 'salla', label: 'Salla HQ', x: 812, y: 9, w: 328, h: 213, provider: 'salla', view: 'salla' },
  { id: 'meeting', label: 'Meeting Room', x: 1240, y: 7, w: 382, h: 215, view: 'meetings' },
  { id: 'it', label: 'IT & Development', x: 0, y: 364, w: 389, h: 172, view: 'it' },
  { id: 'central', label: 'Central HQ', x: 480, y: 300, w: 661, h: 236, view: 'central' },
  { id: 'whatsapp', label: 'WhatsApp HQ', x: 1241, y: 356, w: 381, h: 180, provider: 'whatsapp', view: 'whatsapp' },
  { id: 'finance', label: 'Finance HQ', x: 0, y: 629, w: 390, h: 189, view: 'finance' },
  { id: 'lobby', label: 'Reception & Lobby', x: 465, y: 600, w: 692, h: 218, view: 'team' },
  { id: 'operations', label: 'Operations', x: 1265, y: 636, w: 357, h: 182, view: 'operations' },
];
export const roomById = Object.fromEntries(ROOMS.map((r) => [r.id, r])) as Record<RoomId, Room>;
export const roomAt = (x: number, y: number) => ROOMS.find((r) => x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h) ?? null;

export interface Point { x: number; y: number }
/** Chair centres measured on the room art. */
const chair = (room: RoomId, x: number, y: number): Point => ({ x: roomById[room].x + x, y: roomById[room].y + y });
export const DESK: Record<string, { room: RoomId } & Point> = {
  creative: { room: 'creative', ...chair('creative', 206, 173) },
  marketing: { room: 'social', ...chair('social', 89, 144) },
  social: { room: 'social', ...chair('social', 157, 144) },
  salla: { room: 'salla', ...chair('salla', 152, 144) },
  orders: { room: 'salla', ...chair('salla', 218, 144) },
  care: { room: 'whatsapp', ...chair('whatsapp', 270, 135) },
  it: { room: 'it', ...chair('it', 205, 121) },
  ceo: { room: 'central', ...chair('central', 152, 189) },
  hr: { room: 'central', ...chair('central', 481, 189) },
  support: { room: 'whatsapp', ...chair('whatsapp', 191, 135) },
  finance: { room: 'finance', ...chair('finance', 121, 134) },
  operations: { room: 'operations', ...chair('operations', 121, 129) },
  pm: { room: 'operations', ...chair('operations', 212, 129) },
};
/** Where people stand while nothing is in progress: feet position. */
const BREAK: Record<string, Point> = {
  creative: { x: 446, y: 268 }, marketing: { x: 705, y: 806 }, social: { x: 636, y: 806 }, salla: { x: 1112, y: 268 }, it: { x: 396, y: 596 },
  ceo: { x: 776, y: 584 }, hr: { x: 852, y: 584 }, support: { x: 1252, y: 596 }, finance: { x: 480, y: 596 }, operations: { x: 1140, y: 596 }, pm: { x: 985, y: 806 },
  orders: { x: 1040, y: 268 }, care: { x: 1332, y: 596 },
};
/** Two people who are both free and stand together: by the sofas, in front of the reception, at the water cooler and at the coffee machine. */
const COMPANY = [['social', 'marketing'], ['ceo', 'hr'], ['it', 'finance'], ['operations', 'support']] as const;
export const chatsBetween = (free: Map<string, Point>): [string, string][] => COMPANY.filter(([a, b]) => free.has(a) && free.has(b)).map(([a, b]) => [a, b]);
/** Small talk only. Nothing here may sound like news about the business. */
export const SMALL_TALK = [['More coffee?', 'Always.'], ['Tea or coffee?', 'Tea, please.'], ['Nice view tonight.', 'Best in Riyadh.'], ['New plant?', 'It just grew.']] as const;
/** Meeting chairs: `far` seats face the viewer from behind the table. */
export const MEETING: ({ far: boolean } & Point)[] = [
  { far: false, ...chair('meeting', 189, 170) }, { far: false, ...chair('meeting', 137, 170) }, { far: false, ...chair('meeting', 245, 170) },
  { far: true, ...chair('meeting', 189, 105) }, { far: true, ...chair('meeting', 137, 105) }, { far: true, ...chair('meeting', 245, 105) },
];
const MEETING_ORDER = ['ceo', 'operations', 'salla', 'support', 'finance', 'social', 'it', 'creative', 'marketing', 'pm', 'hr', 'orders', 'care'];

export type Pose = 'desk' | 'stand' | 'chair-near' | 'chair-far';
export interface Spot extends Point { pose: Pose; room: RoomId | null }

/** The only mapping from a real state to a place in the building. */
export function spotFor(id: string, state: EmployeeState, attending: string[]): Spot {
  const d = DESK[id];
  if (state === 'in_meeting') {
    const i = MEETING_ORDER.filter((x) => attending.includes(x)).indexOf(id), seat = MEETING[i];
    if (seat) return { x: seat.x, y: seat.y, pose: seat.far ? 'chair-far' : 'chair-near', room: 'meeting' };
    return { x: roomById.meeting.x + 60 + (i - MEETING.length) * 50, y: 232, pose: 'stand', room: 'meeting' };
  }
  if (state === 'available') return { ...BREAK[id], pose: 'stand', room: null };
  if (state === 'needs_approval' || state === 'blocked') return { x: d.x + 34, y: roomById[d.room].y + roomById[d.room].h - 2, pose: 'stand', room: d.room };
  return { x: d.x, y: d.y, pose: 'desk', room: d.room };
}

const HALLS = [262, 574, 836], AISLES = [446, 1196];
const hallNear = (y: number) => HALLS.reduce((a, b) => (Math.abs(b - y) < Math.abs(a - y) ? b : a));
/** Rooms are open at the front, so a walk is: out to the hall, along it, up or down an aisle, along the next hall, in. */
export function pathBetween(a: Spot, b: Spot): Point[] {
  const aisle = (p: Spot) => (p.room === null && AISLES.some((x) => Math.abs(x - p.x) < 14) ? AISLES.find((x) => Math.abs(x - p.x) < 14)! : null);
  const out = (p: Spot) => (p.room ? HALLS.find((h) => h > roomById[p.room!].y + roomById[p.room!].h)! : hallNear(p.y));
  const pts: Point[] = [], va = aisle(a), vb = aisle(b);
  const ha = va !== null ? null : out(a), hb = vb !== null ? null : out(b);
  if (ha !== null) pts.push({ x: a.x, y: ha });
  const from = ha ?? a.y, to = hb ?? b.y;
  if (ha === null || hb === null || ha !== hb) {
    const v = va ?? vb ?? AISLES.reduce((m, x) => (Math.abs(x - a.x) + Math.abs(x - b.x) < Math.abs(m - a.x) + Math.abs(m - b.x) ? x : m));
    if (va !== null && vb !== null && va !== vb) { const h = hallNear(a.y); pts.push({ x: va, y: h }, { x: vb, y: h }); }
    else pts.push({ x: v, y: from }, { x: v, y: to });
  }
  if (hb !== null) pts.push({ x: b.x, y: hb });
  pts.push({ x: b.x, y: b.y });
  return pts.filter((p, i) => { const q = i ? pts[i - 1] : a; return Math.abs(p.x - q.x) + Math.abs(p.y - q.y) > 0.5; });
}

export interface Camera { x: number; y: number; scale: number }
/** `least`: how small the whole building may start, on a screen where that would hide the names.
    `fill`: a narrow strip beside a wide panel, where the building should cover the whole height. */
export interface Region { left: number; top: number; width: number; height: number; fill?: boolean; least?: number }
export function overviewCamera(r: Region): Camera {
  const h = WORLD.h - WORLD.sky, contain = Math.min(r.width / WORLD.w, r.height / h);
  // On a phone the whole building would be too small to read: show about half of it and let people pan.
  const scale = Math.max(contain, r.least ?? Math.min(0.5, (r.height * 0.86) / h));
  const top = Math.max(0, (r.height - h * scale) / 2);
  return { scale, x: r.left + r.width / 2 - (WORLD.w / 2) * scale, y: r.top + top - WORLD.sky * scale };
}
/** As far out as people can go: the whole building on screen. */
export const smallest = (r: Region) => Math.min(r.width / WORLD.w, r.height / (WORLD.h - WORLD.sky), overviewCamera(r).scale);
export function roomCamera(id: RoomId, r: Region): Camera {
  if (r.fill) { const m = roomById[id], scale = r.height / (WORLD.h - WORLD.sky); return clampCamera({ scale, x: r.left + r.width / 2 - (m.x + m.w / 2) * scale, y: 0 }, r); }
  const m = roomById[id], pad = 30, scale = Math.min(3, (r.width) / (m.w + pad * 2), (r.height) / (m.h + pad * 2 + 30));
  return { scale, x: r.left + r.width / 2 - (m.x + m.w / 2) * scale, y: r.top + r.height / 2 - (m.y + m.h / 2 + 6) * scale };
}
export function clampCamera(c: Camera, r: Region): Camera {
  const bw = WORLD.w * c.scale, top = WORLD.sky * c.scale, bh = (WORLD.h - WORLD.sky) * c.scale;
  const fit = (v: number, size: number, start: number, len: number) => (size <= len ? start + (len - size) / 2 : Math.min(start, Math.max(start + len - size, v)));
  return { scale: c.scale, x: fit(c.x, bw, r.left, r.width), y: fit(c.y + top, bh, r.top, r.height) - top };
}
