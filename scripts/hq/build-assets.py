"""Cuts the YouthStudio HQ sprites out of the supplied reference sheets.

Input : assets/hq/reference/{overview,interiors,characters}.png (extracted from the
        "Pixel Art Visual References" PDF at native resolution)
Output: public/hq/*  -  rooms, one character atlas, portraits, skyline, entrance.

Nothing is redrawn except what the sheets do not contain: the back views used when an
employee sits at a desk (same hair / headwear / outfit colours) and the wider Riyadh sky.
Run: python3 scripts/hq/build-assets.py   (needs pillow, numpy, scipy)
"""
import json, os, random
import numpy as np
from PIL import Image, ImageDraw, ImageFilter
from scipy import ndimage

ROOT = os.path.join(os.path.dirname(__file__), '..', '..')
REF, OUT = os.path.join(ROOT, 'assets/hq/reference'), os.path.join(ROOT, 'public/hq')
load = lambda n: Image.open(os.path.join(REF, n)).convert('RGB')
over, inter, chars = load('overview.png'), load('interiors.png'), load('characters.png')
for d in ('rooms', 'people'):
    os.makedirs(os.path.join(OUT, d), exist_ok=True)


def cutout(img, box, keep_largest=True):
    """Removes the sheet's flat indigo background by flooding in from the crop's edge."""
    a = np.array(img.crop(box)).astype(int)
    r, g, b = a[..., 0], a[..., 1], a[..., 2]
    bg = (r < 48) & (g < 38) & (b > 34) & (b < 98) & (b - r > 12) & (b - g > 16)
    lab, _ = ndimage.label(bg)
    edge = set(np.unique(np.concatenate([lab[0], lab[-1], lab[:, 0], lab[:, -1]]))) - {0}
    fg = ~np.isin(lab, list(edge))
    if keep_largest:
        l2, n = ndimage.label(fg, structure=np.ones((3, 3)))
        if n > 1:
            size = ndimage.sum(fg, l2, range(1, n + 1))
            fg = np.isin(l2, [i + 1 for i, s in enumerate(size) if s >= size.max() * 0.03])
    out = Image.fromarray(np.dstack([a, fg * 255]).astype('uint8'), 'RGBA')
    # The sheet's violet ground shadow is baked under the feet; the office draws its own.
    if keep_largest and box[2] - box[0] < 110:
        o = np.array(out); h0 = out.getbbox()[3]
        zone = np.zeros(o.shape[:2], bool); zone[max(0, h0 - 9):] = True
        rr, bb = o[..., 0].astype(int), o[..., 2].astype(int)
        o[zone & (bb - rr > 34) & (bb < 150)] = 0
        out = Image.fromarray(o, 'RGBA')
    return out.crop(out.getbbox())


def shrink(im, h):
    """Area-downsamples with premultiplied alpha, then hardens the edge so it stays pixel art."""
    w = max(1, round(im.width * h / im.height))
    a = np.array(im).astype(float)
    a[..., :3] *= a[..., 3:] / 255
    ch = [np.array(Image.fromarray(a[..., i].astype('float32'), 'F').resize((w, h), Image.LANCZOS)) for i in range(4)]
    al = np.clip(ch[3], 1, 255)
    rgb = [np.clip(c * 255 / al, 0, 255) for c in ch[:3]]
    return Image.fromarray(np.dstack(rgb + [(ch[3] > 118) * 255]).astype('uint8'), 'RGBA')


# --- characters -------------------------------------------------------------------------
R1, R3, R4 = (28, 224), (498, 660), (674, 834)
SHEET = {
    'ceo': dict(stand=(405, 505, *R1), walk1=(118, 192, *R3), walk2=(222, 302, *R3)),
    'creative': dict(stand=(528, 618, *R1)),
    'marketing': dict(stand=(638, 730, *R1)),
    'social': dict(stand=(754, 836, *R1), walk1=(616, 676, *R3), walk2=(522, 580, *R3)),
    'operations': dict(stand=(870, 948, *R1), walk1=(1178, 1254, *R3), walk2=(1278, 1346, *R3), cheer=(1370, 1460, *R3)),
    'finance': dict(stand=(972, 1062, *R1)),
    'it': dict(stand=(1086, 1168, *R1), walk1=(664, 724, *R4), walk2=(576, 636, *R4)),
    'support': dict(stand=(1198, 1278, *R1), walk1=(1064, 1122, *R4), walk2=(1142, 1202, *R4)),
    'hr': dict(stand=(1306, 1388, *R1)),
    'pm': dict(stand=(1414, 1494, *R1)),
    'salla': dict(stand=(38, 108, *R4), walk1=(140, 212, *R4), walk2=(232, 300, *R4)),
    'care': dict(stand=(972, 1030, *R4), walk1=(1064, 1122, *R4), walk2=(1142, 1202, *R4)),
    'orders': dict(stand=(1082, 1144, *R3), walk1=(1178, 1254, *R3), walk2=(1278, 1346, *R3)),
}


def mint(im):
    """The sheet has one young man in a hoodie; the second one wears it in the green of the Salla sign."""
    a = np.array(im.convert('RGBA')); h = np.array(im.convert('RGB').convert('HSV'))
    m = (h[..., 0] > 178) & (h[..., 0] < 205) & (h[..., 1] > 95)
    h[..., 0][m] = 112; h[..., 1][m] = (h[..., 1][m] * .82).astype('uint8')
    rgb = np.array(Image.fromarray(h, 'HSV').convert('RGB')); a[..., :3][m] = rgb[m]
    return Image.fromarray(a, 'RGBA')


H = 78  # world height of a standing employee, matched to the overview sheet
frames = {}
for cid, poses in SHEET.items():
    for pose, (x0, x1, y0, y1) in poses.items():
        cut = cutout(chars, (x0, y0, x1, y1))
        if cid == 'orders': cut = mint(cut)
        frames[f'{cid}/{pose}'] = shrink(cut, H if pose != 'cheer' else H + 5)
        if pose == 'stand':
            cut.save(os.path.join(OUT, 'people', f'{cid}.png'))

# Back views (employee at a desk). hair: long | short | hijab | shemagh
K = (13, 9, 20)
BACK = {
    'ceo': ('long', (92, 52, 40), (38, 32, 48)), 'creative': ('long', (74, 42, 36), (34, 30, 44)),
    'marketing': ('long', (92, 52, 40), (164, 118, 214)), 'social': ('hijab', (30, 27, 38), (28, 25, 36)),
    'operations': ('short', (38, 30, 38), (112, 62, 190)), 'finance': ('shemagh', (236, 226, 232), (232, 228, 238)),
    'it': ('short', (30, 26, 34), (32, 29, 40)), 'support': ('hijab', (32, 29, 42), (124, 74, 200)),
    'hr': ('long', (74, 42, 36), (164, 118, 214)), 'pm': ('short', (46, 34, 38), (40, 38, 54)),
    'salla': ('shemagh', (236, 226, 232), (232, 228, 238)),
    'care': ('hijab', (32, 29, 42), (150, 104, 216)), 'orders': ('short', (38, 30, 38), (54, 150, 122)),
}
SKIN = (232, 172, 140)


def tone(c, k):
    return tuple(max(0, min(255, int(v * k))) for v in c)


def back(cid, arm):
    kind, head, coat = BACK[cid]
    im = Image.new('RGBA', (36, 42), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    # shoulders and arms reaching the keyboard; `arm` alternates to type
    d.rounded_rectangle((4, 24, 31, 41), 6, fill=coat, outline=K)
    for x, up in ((2, arm == 0), (29, arm == 1)):
        top = 17 if up else 19
        d.rounded_rectangle((x, top, x + 5, 33), 2, fill=coat, outline=K)
        d.rectangle((x + 1, top - 2, x + 4, top + 1), fill=SKIN, outline=K)
    d.line((10, 27, 10, 40), fill=tone(coat, .78)); d.line((25, 27, 25, 40), fill=tone(coat, .78))
    if kind == 'long':
        d.rounded_rectangle((7, 2, 28, 34), 8, fill=head, outline=K)
        for x in (12, 17, 22): d.line((x, 8, x - 1, 31), fill=tone(head, .74))
        d.arc((9, 4, 26, 16), 200, 320, fill=tone(head, 1.45))
    elif kind == 'short':
        d.rectangle((14, 19, 21, 26), fill=SKIN, outline=K)
        d.rounded_rectangle((7, 2, 28, 22), 8, fill=head, outline=K)
        d.arc((9, 4, 26, 18), 200, 320, fill=tone(head, 1.8))
        for x in (11, 16, 21, 25): d.line((x, 18, x + 1, 22), fill=tone(head, .7))
    elif kind == 'hijab':
        d.rounded_rectangle((8, 2, 27, 29), 9, fill=head, outline=K)
        d.arc((10, 4, 25, 18), 200, 320, fill=tone(head, 1.8))
        d.line((13, 22, 17, 28), fill=tone(head, 1.5))
        if cid in ('support', 'care'):
            d.arc((6, 1, 29, 24), 180, 360, fill=(140, 92, 214), width=2)
            for x in (5, 26): d.rounded_rectangle((x, 10, x + 4, 19), 2, fill=(140, 92, 214), outline=K)
    else:  # shemagh: white cloth, red check, black agal
        d.polygon([(9, 6), (13, 2), (22, 2), (26, 6), (29, 34), (18, 38), (6, 34)], fill=head, outline=K)
        for y in range(4, 37):
            for x in range(7, 30):
                if im.getpixel((x, y))[:3] == head and (x // 2 + y // 2) % 2: d.point((x, y), fill=(214, 92, 116))
        d.line((9, 9, 26, 9), fill=K); d.line((9, 11, 26, 11), fill=K)
    return im


for cid in BACK:
    frames[f'{cid}/type0'], frames[f'{cid}/type1'] = back(cid, 0), back(cid, 1)

for name, box in {'ok': (1420, 688, 1458, 724), 'alert': (1474, 688, 1512, 724), 'ask': (1420, 732, 1458, 766),
                  'heart': (1474, 734, 1512, 766), 'chat': (1420, 772, 1458, 802), 'sleep': (1474, 808, 1512, 838)}.items():
    frames[f'icon/{name}'] = shrink(cutout(chars, (box[0], box[1], box[2], box[3])), 20)

W, x, y, row, meta = 1024, 1, 1, 0, {}
sheet = Image.new('RGBA', (W, 1024), (0, 0, 0, 0))
for key, im in sorted(frames.items(), key=lambda kv: -kv[1].height):
    if x + im.width + 1 > W: x, y, row = 1, y + row + 2, 0
    sheet.paste(im, (x, y)); row = max(row, im.height)
    meta[key] = dict(frame=dict(x=x, y=y, w=im.width, h=im.height), sourceSize=dict(w=im.width, h=im.height),
                     spriteSourceSize=dict(x=0, y=0, w=im.width, h=im.height))
    x += im.width + 2
sheet = sheet.crop((0, 0, W, y + row + 1))
sheet.save(os.path.join(OUT, 'people.png'), optimize=True)
json.dump(dict(frames=meta, meta=dict(image='people.png', scale=1, size=dict(w=W, h=sheet.height))),
          open(os.path.join(OUT, 'people.json'), 'w'), separators=(',', ':'))

# --- rooms ------------------------------------------------------------------------------
ROOMS = {
    'creative': (18, 17, 430, 239), 'social': (461, 16, 760, 229), 'salla': (783, 16, 1111, 229),
    'meeting': (1134, 17, 1516, 232), 'it': (17, 247, 406, 419), 'central': (451, 238, 1112, 422),
    'whatsapp': (1135, 245, 1516, 425), 'finance': (17, 428, 407, 617), 'lobby': (447, 427, 1139, 645),
    'operations': (1159, 434, 1516, 616),
}
base = inter.copy()
# The sheet paints two anonymous visitors into the lobby chairs. Everyone in this office is a
# real record, so those seats are replaced with the sheet's own empty armchair.
d = ImageDraw.Draw(base)
rug = base.getpixel((745, 580))
for cx0, cx1 in ((681, 734), (853, 917)):
    strip = inter.crop((536, 522, 604, 543))
    base.paste(strip.crop((0, 0, cx1 - cx0 + 1, 21)), (cx0, 522)); d.rectangle((cx0, 543, cx1, 602), fill=rug)
arm = cutout(inter, (955, 657, 1020, 718))
for cx in (708, 884): base.paste(arm, (cx - arm.width // 2, 543), arm)
for rid, box in ROOMS.items():
    cutout(base, box, False).crop((0, 0, box[2] - box[0], box[3] - box[1])).save(os.path.join(OUT, 'rooms', f'{rid}.png'), optimize=True)

# Main HQ: the overview sheet puts the sign wall and wall screens here, the interiors sheet the
# desks. Both are kept by raising the back wall 52px and hanging the overview's wall on it.
c = Image.open(os.path.join(OUT, 'rooms', 'central.png')); LIFT = 52
hq = Image.new('RGBA', (c.width, c.height + LIFT), (0, 0, 0, 0))
hq.paste(c, (0, LIFT)); hq.paste(c.crop((0, 0, c.width, 11)), (0, 0))
row = c.crop((0, 11, c.width, 12))
for yy in range(11, LIFT + 14): hq.paste(row, (0, yy))
wall = tuple(int(v) for v in np.median(np.array(c.crop((60, 13, 96, 40)).convert('RGB')).reshape(-1, 3), axis=0))
ImageDraw.Draw(hq).rectangle((22, 13, 634, LIFT + 12), fill=wall); ImageDraw.Draw(hq).rectangle((76, 13, 556, LIFT + 66), fill=wall)
sign = over.crop((687, 296, 939, 387)).resize((226, 82), Image.LANCZOS)
hq.paste(sign, (205, 16)); hq.paste(over.crop((550, 302, 679, 375)), (74, 22)); hq.paste(over.crop((946, 302, 1075, 375)), (430, 22))
# desks and monitors go back on top of the new wall
desks = c.crop((78, 66, 557, 120)); hq.paste(desks, (78, 66 + LIFT))
hq.save(os.path.join(OUT, 'rooms', 'central.png'), optimize=True)

# corridor floor tile in the sheet's own floor colours
fa = np.array(inter.crop((536, 522, 604, 543))).reshape(-1, 3); mean = np.median(fa, axis=0)
rnd = random.Random(3); tile = Image.new('RGB', (96, 64)); td = ImageDraw.Draw(tile)
for ty in range(2):
    for tx in range(3):
        k = 1 + rnd.uniform(-.035, .035); td.rectangle((tx * 32, ty * 32, tx * 32 + 31, ty * 32 + 31), fill=tuple(int(v * k) for v in mean))
        td.line((tx * 32, ty * 32, tx * 32 + 31, ty * 32), fill=tuple(int(v * .86) for v in mean)); td.line((tx * 32, ty * 32, tx * 32, ty * 32 + 31), fill=tuple(int(v * .86) for v in mean))
        td.line((tx * 32 + 1, ty * 32 + 1, tx * 32 + 30, ty * 32 + 1), fill=tuple(min(255, int(v * 1.07)) for v in mean))
tile.save(os.path.join(OUT, 'floor.png'))

# --- exterior ---------------------------------------------------------------------------
ent = over.crop((512, 676, 1163, 864)).convert('RGBA'); e = np.array(ent)
e[:16, :160] = 0; e[:16, 482:] = 0  # lobby floor showing above the garden walls
ent = Image.fromarray(e, 'RGBA')
tl, tr = ent.crop((2, 0, 152, 188)), ent.crop((499, 0, 649, 188)); WING = 486
front = Image.new('RGBA', (651 + WING * 2, 188), (0, 0, 0, 0)); front.paste(ent, (WING, 0))
for side in (0, 1):
    seg = tl if side == 0 else tr
    for n in range(4):
        t = seg.transpose(Image.FLIP_LEFT_RIGHT) if n % 2 == 0 else seg
        front.paste(t, (WING + 2 - 150 * (n + 1) if side == 0 else WING + 649 + 150 * n, 0))
front.save(os.path.join(OUT, 'entrance.png'), optimize=True)
city = over.crop((470, 0, 1175, 138))
flip = city.transpose(Image.FLIP_LEFT_RIGHT)
SKYW, SKYH = 2400, 420
sky = Image.new('RGB', (SKYW, SKYH))
top = np.array(city)[:2].reshape(-1, 3).mean(0)
px = np.zeros((SKYH, SKYW, 3))
for yy in range(SKYH):
    k = min(1, yy / (SKYH - 138)); k = round(k * 24) / 24  # banded, like the sheet's own sky
    px[yy] = np.array((17, 12, 44)) * (1 - k) + top * k
sky = Image.fromarray(px.astype('uint8'))
sd = ImageDraw.Draw(sky); rnd = random.Random(7)
for _ in range(190):
    sx, sy = rnd.randrange(SKYW), rnd.randrange(SKYH - 150); c = rnd.choice([(150, 130, 210), (220, 205, 250), (110, 90, 170)])
    sd.rectangle((sx, sy, sx + 1, sy + 1), fill=c)
# Kingdom Centre appears once: the tower-free parts of the skyline are mirrored outwards.
yb, mid = SKYH - 138, 850
plain = city.crop((0, 0, 395, 138)); right = city.crop((485, 0, 705, 138))
xs = mid
sky.paste(city, (xs, yb)); x = xs; f = True
while x > 0:
    seg = plain.transpose(Image.FLIP_LEFT_RIGHT) if f else plain
    x -= seg.width; sky.paste(seg, (x, yb)); f = not f
x, f = xs + city.width, True
while x < SKYW:
    seg = right.transpose(Image.FLIP_LEFT_RIGHT) if f else right
    sky.paste(seg, (x, yb)); x += seg.width; f = not f
# Al Faisaliah Tower: tapering frame with the glowing sphere near its tip.
sd = ImageDraw.Draw(sky); fx, fb, ft = 560, SKYH, yb - 18
for yy in range(ft, fb, 2):
    k = (yy - ft) / (fb - ft); hw = int(2 + 21 * k ** .8)
    sd.rectangle((fx - hw, yy, fx + hw, yy + 1), fill=(44, 33, 84)); sd.rectangle((fx - hw, yy, fx - hw + 1, yy + 1), fill=(150, 108, 190))
    sd.rectangle((fx + hw - 1, yy, fx + hw, yy + 1), fill=(96, 68, 146))
    if yy > ft + 52 and yy % 8 < 3:
        for wx in range(fx - hw + 5, fx + hw - 5, 5): sd.rectangle((wx, yy, wx + 1, yy + 1), fill=(236, 178, 150) if rnd.random() < .6 else (92, 70, 140))
sd.ellipse((fx - 9, ft + 26, fx + 9, ft + 44), fill=(246, 196, 128), outline=(120, 74, 120)); sd.ellipse((fx - 5, ft + 29, fx + 1, ft + 35), fill=(255, 232, 190))
sd.rectangle((fx, ft - 18, fx + 1, ft), fill=(150, 108, 190))
sky.save(os.path.join(OUT, 'skyline.png'), optimize=True)

# palm from the exterior sheet, reused along the pavement
palm = cutout(inter, (1262, 724, 1314, 842)); palm.save(os.path.join(OUT, 'palm.png'))
sofa = cutout(inter, (822, 652, 946, 716)); sofa.save(os.path.join(OUT, 'sofa.png'))
cooler = cutout(inter, (1334, 724, 1372, 850)); cooler.save(os.path.join(OUT, 'cooler.png'))
coffee = cutout(inter, (926, 770, 988, 850)); coffee.save(os.path.join(OUT, 'coffee.png'))
plant = cutout(inter, (856, 766, 908, 850)); plant.save(os.path.join(OUT, 'plant.png'))
print('people', sheet.size, 'frames', len(meta))
