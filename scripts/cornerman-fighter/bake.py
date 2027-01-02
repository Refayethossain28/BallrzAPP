#!/usr/bin/env python3
"""
Bakes cornerman/fighter.bin: the 3D fighter's skinned meshes.

Source: MakeHuman's base mesh, shape targets and skin weights, which MakeHuman
releases under CC0, read from the npm package `makehuman-data` (0.0.2).
We blend an athletic heavyweight, sharpen the muscle relief, curl the hands
into fists, replace the face with a smooth mask, and cut trunks, gloves and
boots from the same body so they share its skinning.

Run:  npm pack makehuman-data@0.0.2 && tar xzf makehuman-data-0.0.2.tgz
      python3 scripts/cornerman-fighter/bake.py package cornerman/fighter.bin
Needs numpy only.
"""
import json, struct, sys
from pathlib import Path
import numpy as np

SRC, OUT = Path(sys.argv[1]), Path(sys.argv[2])
d = json.load(open(SRC / 'public/data/models/human_full_size.json'))
V = np.array(d['vertices'], float).reshape(-1, 3)
F = np.array(d['faces']).reshape(-1, 10)            # type, 4 corners, material, 4 uvs
quads, mat = F[:, 1:5], F[:, 5]
names = [m['DbgName'] for m in d['materials']]

# ---- shape
order = sorted(json.load(open(SRC / 'src/json/targets/target-list.json'))['targets'])
T = np.memmap(SRC / 'public/data/targets/targets.bin', '<i2', 'r').reshape(len(order), -1)
def target(name, w):
    hit = [i for i, n in enumerate(order) if n.endswith('/' + name + '.target')]
    assert len(hit) == 1, (name, len(hit))
    return w * 1e-3 * T[hit[0]].reshape(-1, 3)
MIX = {'universal-male-young-maxmuscle-averageweight': .8, 'universal-male-young-maxmuscle-minweight': .2,
       'african-male-young': .34, 'asian-male-young': .33, 'caucasian-male-young': .33,
       'male-young-maxmuscle-averageweight-idealproportions': .9, 'torso-vshape-more': .5,
       'torso-muscle-dorsi-more': .6, 'torso-muscle-pectoral-more': .45, 'stomach-tone-more': .9}
for side in 'lr':
    MIX.update({f'{side}-upperarm-muscle-more': .45, f'{side}-upperarm-shoulder-muscle-more': .5, f'{side}-lowerarm-muscle-more': .5,
                f'{side}-lowerleg-muscle-more': .45, f'{side}-upperleg-muscle-more': .35})
def find(n):
    return any(x.endswith('/' + n + '.target') for x in order)
for n, w in MIX.items():
    alt = n.replace('-more', '-incr')
    use = n if find(n) else alt if find(alt) else None
    if use is None: print('no target', n, [x for x in order if n.rsplit('-', 1)[0] in x][:4]); continue
    V = V + target(use, w)

def joint(n):
    f = quads[mat == names.index('joint-' + n)]
    return V[np.unique(f)].mean(0)
body = quads[mat == 0]
floor = V[np.unique(body)][:, 1].min()
S = 1.82 / (V[np.unique(body)][:, 1].max() - floor)
V = (V - [0, floor, 0]) * S

J = {n[6:]: joint(n[6:]) for n in names if n.startswith('joint-')}
# ---- skeleton: 21 bones, each with the joint it turns about
BONES = ['hips', 'spine', 'chest', 'neck', 'head']
HEADS = {'hips': J['pelvis'], 'spine': J['spine-3'], 'chest': J['spine-2'], 'neck': J['neck'], 'head': J['head']}
for s in 'LR':
    l = s.lower()
    for b, j in [('clav', 'clavicle'), ('arm', 'shoulder'), ('fore', 'elbow'), ('twist', 'elbow'), ('hand', 'hand'), ('thigh', 'upper-leg'), ('shin', 'knee'), ('foot', 'ankle'), ('toe', 'toe-2-1')]:
        BONES.append(b + s); HEADS[b + s] = J[f'{l}-{j}']
def owner(n):
    n = n.replace('____head', ''); s = n[-1] if n[-2:] in ('.L', '.R') else ''; b = n[:-2] if s else n
    if b in ('root', 'pelvis'): return 'hips'
    if b in ('spine05', 'spine04'): return 'spine' if b == 'spine04' else 'hips'
    if b == 'spine03': return 'spine'
    if b in ('spine02', 'spine01', 'breast'): return 'chest'
    if b.startswith('neck'): return 'neck'
    for k, o in [('clavicle', 'clav'), ('shoulder', 'clav'), ('upperarm', 'arm'), ('lowerarm01', 'fore'), ('lowerarm02', 'twist'), ('wrist', 'hand'), ('finger', 'hand'), ('metacarpal', 'hand'), ('upperleg', 'thigh'), ('lowerleg', 'shin'), ('foot', 'foot'), ('toe', 'toe')]:
        if b.startswith(k): return o + s
    return 'head'
own = [BONES.index(owner(b['name'])) for b in d['bones']]
si, sw = np.array(d['skinIndices']).reshape(-1, 4), np.array(d['skinWeights'], float).reshape(-1, 4)
W = np.zeros((len(V), len(BONES)))
for k in range(4): np.add.at(W, (np.arange(len(V)), np.array(own)[si[:, k]]), sw[:, k])
W /= np.maximum(W.sum(1, keepdims=True), 1e-9)

# ---- mesh helpers
def compact(q):
    ids = np.unique(q); m = np.full(q.max() + 1, -1); m[ids] = np.arange(len(ids)); return ids, m[q]
def smoother(q, n):
    e = np.concatenate([q[:, [i, (i + 1) % 4]] for i in range(4)]); e = np.unique(np.sort(e, 1), axis=0); e = np.concatenate([e, e[:, ::-1]])
    deg = np.maximum(np.bincount(e[:, 0], minlength=n), 1)[:, None]
    def run(x, it, lam=.5):
        for _ in range(it):
            a = np.zeros_like(x); np.add.at(a, e[:, 0], x[e[:, 1]]); x = x + lam * (a / deg - x)
        return x
    return run
def normals(p, t):
    n = np.cross(p[t[:, 1]] - p[t[:, 0]], p[t[:, 2]] - p[t[:, 0]]); out = np.zeros_like(p)
    for k in range(3): np.add.at(out, t[:, k], n)
    return out / np.maximum(np.linalg.norm(out, axis=1, keepdims=True), 1e-12)
def tris(q): return np.concatenate([q[:, [0, 1, 2]], q[:, [0, 2, 3]]])
def rot(axis, a):
    x, y, z = axis / np.linalg.norm(axis); K = np.array([[0, -z, y], [z, 0, -x], [-y, x, 0]]); return np.eye(3) + np.sin(a) * K + (1 - np.cos(a)) * K @ K

# ---- fists: curl every finger about the knuckle line, in the bind pose
raw = np.zeros((len(V), len(d['bones'])), np.float32)
for k in range(4): np.add.at(raw, (np.arange(len(V)), si[:, k]), sw[:, k])
bn = {b['name']: i for i, b in enumerate(d['bones'])}
for s in 'LR':
    l = s.lower(); f = lambda a, b: J[f'{l}-finger-{a}-{b}']
    line = f(5, 1) - f(2, 1); along = f(3, 1) - J[f'{l}-hand']; palm = np.cross(along, line); palm *= (1 if s == 'L' else -1) / np.linalg.norm(palm)
    # palm should point to the side the relaxed fingers already bend towards
    if np.dot(f(3, 4) - f(3, 1), palm) * 1.0 < np.dot(f(3, 4) - f(3, 1), -palm): palm = -palm
    P0 = V.copy(); out = np.zeros_like(V); tot = np.zeros(len(V))
    for a in range(1, 6):
        M, t = np.eye(3), np.zeros(3)
        bend = [(.35, .55, .6)][0] if a == 1 else (1.35, 1.75, 1.15)
        for k in range(1, 4):
            o = f(a, k); dirv = f(a, k + 1) - o
            ax = np.cross(dirv, palm) if a > 1 else np.cross(dirv, line * .9 + palm * .05)
            R = rot(ax, bend[k - 1]); M2 = M @ R; t = M @ o + t - M2 @ o; M = M2
            w = raw[:, bn[f'finger{a}-{k}.{s}']] + raw[:, bn[f'finger{a}-{k}.{s}____head']]
            out += w[:, None] * (P0 @ M.T + t); tot += w
    V = out + (1 - tot)[:, None] * P0
    J[l + '-palm'] = palm / np.linalg.norm(palm); J[l + '-knuckle'] = f(3, 1)

# ---- body, with sharper muscle relief
ids, q = compact(body)
p, w = V[ids], W[ids]; run = smoother(q, len(p))
head_w = w[:, BONES.index('head')]; hands = w[:, BONES.index('handL')] + w[:, BONES.index('handR')]; feet = sum(w[:, BONES.index(b)] for b in ('footL', 'footR', 'toeL', 'toeR'))
keep = np.clip(1 - head_w - hands - feet, 0, 1)[:, None]
soft = run(p, 14); p = p + .55 * keep * (p - soft)
t = tris(q)

def shell(points, tri, c, nu, nv, blur, grow, axis=np.array([0, 1., 0])):
    """Smooth star-shaped cover: the outermost surface seen from c, blurred. Poles lie on +-axis."""
    a = axis / np.linalg.norm(axis); b = np.cross(a, [0, 0, 1.]); b = b / np.linalg.norm(b); e = np.cross(b, a)
    th = (np.arange(nv + 1) / nv) * np.pi; ph = np.arange(nu) / nu * 2 * np.pi
    D = (np.cos(th)[:, None, None] * a + np.sin(th)[:, None, None] * (np.cos(ph)[None, :, None] * b + np.sin(ph)[None, :, None] * e)).reshape(-1, 3)
    A, B, C = (points[tri[:, i]] - c for i in range(3)); e1, e2 = B - A, C - A; r = np.zeros(len(D))
    for i, dv in enumerate(D):
        h = np.cross(dv, e2); det = (e1 * h).sum(1); ok = abs(det) > 1e-12; inv = np.where(ok, 1 / np.where(ok, det, 1), 0)
        u = -(A * h).sum(1) * inv; qv = np.cross(-A, e1); v = (qv * dv).sum(1) * inv; tt = (e2 * qv).sum(1) * inv
        good = ok & (u >= -1e-6) & (v >= -1e-6) & (u + v <= 1 + 1e-6) & (tt > 0); r[i] = tt[good].max() if good.any() else 0
    r = r.reshape(nv + 1, nu); r[r == 0] = np.median(r[r > 0])
    for _ in range(blur):
        up = np.vstack([np.roll(r[1], nu // 2), r[:-1]]); dn = np.vstack([r[1:], np.roll(r[-2], nu // 2)])
        r = .4 * r + .15 * (np.roll(r, 1, 1) + np.roll(r, -1, 1) + up + dn)
        r[0] = r[0].mean(); r[-1] = r[-1].mean()
    pos = c + D * (r + grow).reshape(-1, 1); i, j = np.meshgrid(np.arange(nv), np.arange(nu), indexing='ij'); j2 = (j + 1) % nu
    return pos, np.stack([i * nu + j, i * nu + j2, (i + 1) * nu + j2, (i + 1) * nu + j], -1).reshape(-1, 4)

meshes = {}
def emit(name, p, t, w, seam=None):
    n = normals(p, t); c = p[t].mean(1); vol = (np.einsum('ij,ij->i', p[t[:, 0]], np.cross(p[t[:, 1]], p[t[:, 2]]))).sum()
    if vol < 0: t = t[:, ::-1]; n = -n
    idx = np.argsort(-w, 1)[:, :4]; ww = np.take_along_axis(w, idx, 1); ww = ww / ww.sum(1, keepdims=True)
    wi = np.round(ww * 255).astype(int); wi[:, 0] += 255 - wi.sum(1)
    meshes[name] = dict(p=p, t=t, n=n, i=idx, w=wi, s=np.zeros((len(p), 4)) if seam is None else seam)
    print(name, len(p), 'verts', len(t), 'tris')

# ---- glowing seams: signed distance to a cutting plane, how far round the limb we are, a ring, and which limb
def seams(p, w):
    sd = np.full(len(p), .1); mask = np.zeros(len(p)); ring = np.full(len(p), .1); limb = np.zeros(len(p))
    part = w.argmax(1); z = np.array([0, 0, 1.])
    def along(a, b): return (p - a) @ ((b - a) / np.linalg.norm(b - a))
    for s, sg in (('L', 1), ('R', -1)):
        l = s.lower()
        for chain, segs in (('arm', [('arm', 'shoulder', 'elbow'), ('fore', 'elbow', 'hand'), ('twist', 'elbow', 'hand'), ('hand', 'elbow', 'hand')]), ('leg', [('thigh', 'upper-leg', 'knee'), ('shin', 'knee', 'ankle')])):
            for b, j0, j1 in segs:
                a, e = J[f'{l}-{j0}'], J[f'{l}-{j1}']; u = (e - a) / np.linalg.norm(e - a); nn = z - u * (z @ u); nn /= np.linalg.norm(nn); side = np.cross(u, nn); side *= np.sign(side[0] * sg or 1)
                m = part == BONES.index(b + s); r = (p - a) @ nn; o = (p - a) @ side; tl = along(a, e)
                sd[m] = r[m]; mask[m] = np.clip(o[m] / .02, -1, 1)
                if chain == 'arm': limb[m] = sg
                if b == 'hand': mask[m] = 0
                if b in ('twist', 'hand'): ring[m] = (np.linalg.norm(e - a) - .015 - tl)[m]
                if b == 'arm': mask[m] *= np.clip((tl[m] - .10) / .04, 0, 1)
                if b == 'shin': ring[m] = (np.linalg.norm(e - a) - .05 - tl)[m]
    ring[np.isin(part, [BONES.index(b + s) for b in ('foot', 'toe') for s in 'LR'])] = -.1
    m = np.isin(part, [BONES.index(b) for b in ('hips', 'spine', 'chest')]); hz = J['l-upper-leg'][2]; top = J['l-shoulder'][1] - .10
    sd[m] = (p[:, 2] - hz)[m]; mask[m] = (np.clip((abs(p[:, 0]) - .06) / .04, -1, 1) * (p[:, 1] < top))[m]
    return np.stack([sd, mask, ring, limb], 1)

headfaces = head_w[q].mean(1) > .5
bi, bq = compact(q[~headfaces]); emit('body', p[bi], tris(bq), w[bi], seams(p[bi], w[bi]))

hc = np.array([0, J['head'][1] + .085, p[head_w > .9][:, 2].mean() + .012])
hp, hq = shell(p, t[head_w[t].min(1) > .05], hc, 72, 54, 12, .004)
hw = np.zeros((len(hp), len(BONES))); hw[:, BONES.index('head')] = 1
k = np.clip((J['head'][1] + .01 - hp[:, 1]) / .05, 0, 1); hw[:, BONES.index('head')] -= k; hw[:, BONES.index('neck')] += k
hs = np.zeros((len(hp), 4)); y = hp[:, 1] - hc[1]
hs[:, 0] = hp[:, 0]; hs[:, 1] = np.clip((hp[:, 2] - hc[2]) / .03, -1, 1); hs[:, 2] = y - .012; hs[:, 3] = 0
emit('head', hp, tris(hq), hw, hs)

# ---- trunks: the hips and thighs again, pushed out and flared to the hem
hem, waist = J['l-knee'][1] + .13, J['pelvis'][1] + .085
m = (p[q][:, :, 1].min(1) > hem) & (p[q][:, :, 1].max(1) < waist) & ((hands + w[:, [BONES.index(b + s) for b in ('arm', 'fore', 'twist') for s in 'LR']].sum(1))[q].max(1) < .01)
ti, tq = compact(q[m]); tr = smoother(tq, len(ti)); tp = tr(p[ti], 10); tn = tr(normals(tp, tris(tq)), 6); tn[:, 1] *= .2; tn /= np.linalg.norm(tn, axis=1, keepdims=True)
drop = np.clip((waist - tp[:, 1]) / (waist - hem), 0, 1); tp = tp + tn * (.014 + .036 * drop ** 1.5)[:, None]
fold = np.sin(np.arctan2(tp[:, 2], tp[:, 0] - np.sign(tp[:, 0]) * .1) * 7 + np.sign(tp[:, 0])) * .006 * drop ** 2; tp += tn * fold[:, None]
ts = np.zeros((len(ti), 4)); ts[:, 0] = tp[:, 2] - J['l-upper-leg'][2]; ts[:, 1] = np.clip((abs(tp[:, 0]) - .09) / .03, -1, 1); ts[:, 2] = tp[:, 1] - waist + .02; ts[:, 3] = 0
tw = tr(w[ti], 2); emit('trunks', tp, tris(tq), tw, ts)

# ---- gloves, hand wraps and boots
parts, wraps = [], []
for s, sg in (('L', 1), ('R', -1)):
    l = s.lower(); hnd = BONES.index('hand' + s); wr = J[f'{l}-hand']; ax = J[f'{l}-knuckle'] - wr; ax /= np.linalg.norm(ax); palm = J[l + '-palm']
    c = wr + ax * .075 + palm * .016; tt = t[w[t, hnd].min(1) > .5]
    gp, gq = shell(p, tt, c, 40, 30, 10, .026, ax)
    rel = gp - c; gp = gp + ax * np.clip(rel @ ax, 0, 1)[:, None] * .22
    thumb = J[f'{l}-finger-1-2'] - c; thumb -= ax * (thumb @ ax); thumb /= np.linalg.norm(thumb); near = np.exp(-((np.linalg.norm(rel / np.linalg.norm(rel, axis=1, keepdims=True) - thumb, axis=1) / .55) ** 2)); gp += thumb * (near * .014)[:, None]
    gw = np.zeros((len(gp), len(BONES))); gw[:, hnd] = 1; gs = np.zeros((len(gp), 4)); gs[:, 2] = (gp - wr) @ ax - .02; gs[:, 1] = 1; gs[:, 3] = sg
    parts.append((gp, gq, gw, gs))
    wp, wq = shell(p, tt, c - ax * .012, 40, 34, 5, .005, ax); ww = np.zeros((len(wp), len(BONES))); ww[:, hnd] = 1; ws = np.zeros((len(wp), 4)); ws[:, 0] = (wp - wr) @ ax; ws[:, 1] = 1; ws[:, 2] = .1; ws[:, 3] = sg; wraps.append((wp, wq, ww, ws))
    # cuff: a tapered tube from the glove back over the wrist
    n, rows = 28, 6; b1 = np.cross(ax, palm); b1 /= np.linalg.norm(b1); b2 = np.cross(ax, b1); fa = J[f'{l}-elbow'] - wr; fa /= np.linalg.norm(fa)
    cp = np.array([wr + (ax * .035 if i == 0 else 0) + fa * (.0 if i == 0 else (i - 1) * .02) + (np.cos(a) * b1 + np.sin(a) * b2) * (.040 + .0018 * i + (.006 if i == rows - 1 else 0)) for i in range(rows) for a in np.arange(n) / n * 2 * np.pi])
    cq = np.array([[i * n + j, i * n + (j + 1) % n, (i + 1) * n + (j + 1) % n, (i + 1) * n + j] for i in range(rows - 1) for j in range(n)])
    # inner wall, so the open end has thickness
    cw = np.zeros((len(cp), len(BONES))); cw[:, hnd] = np.repeat(np.linspace(1, .25, rows), n); cw[:, BONES.index('twist' + s)] = 1 - cw[:, hnd]
    cs = np.zeros((len(cp), 4)); cs[:, 2] = (cp - wr) @ ax - .02; cs[:, 1] = 1; cs[:, 3] = sg; parts.append((cp, cq, cw, cs))
def join(parts):
    o = 0; P, Q, Ws, Ss = [], [], [], []
    for a, b, c, e in parts:
        n = normals(a, tris(b)); ctr = a.mean(0)
        if ((a - ctr) * n).sum() < 0: b = b[:, ::-1]
        P.append(a); Q.append(b + o); Ws.append(c); Ss.append(e); o += len(a)
    return np.vstack(P), np.vstack(Q), np.vstack(Ws), np.vstack(Ss)
gp, gq, gw, gs = join(parts); emit('gloves', gp, tris(gq), gw, gs)
gp, gq, gw, gs = join(wraps); emit('wraps', gp, tris(gq), gw, gs)

lo = (p[q][:, :, 1].max(1) < J['l-ankle'][1] + .15); ki, kq = compact(q[lo]); kr = smoother(kq, len(ki)); kp0 = p[ki]; kp = kr(kp0, 90); kn = kr(normals(kp, tris(kq)), 5); kn /= np.maximum(np.linalg.norm(kn, axis=1, keepdims=True), 1e-9)
kp = .08 * kp0 + .92 * kp + kn * (.016 + .014 * np.clip((.07 - kp0[:, 1]) / .05, 0, 1))[:, None]; kp[:, 1] = np.maximum(kp[:, 1], -.012)
ks = np.zeros((len(ki), 4)); ks[:, 2] = kp[:, 1] - .012; ks[:, 0] = np.abs(kp[:, 0]) - abs(J['l-ankle'][0]); ks[:, 1] = np.clip((kp[:, 2] - J['l-ankle'][2]) / .03, -1, 1)
emit('boots', kp, tris(kq), kr(w[ki], 2), ks)

# ---- write: u32 header length, JSON header, then tightly packed arrays
blob, head = b'', {'bones': BONES, 'heads': [[round(float(x), 5) for x in HEADS[b]] for b in BONES],
    'hem': round(float(hem), 4), 'waist': round(float(waist), 4), 'extra': {k: [round(float(x), 5) for x in J[k]] for k in ('l-palm', 'r-palm', 'l-knuckle', 'r-knuckle', 'l-toe-2-4', 'r-toe-2-4', 'head-2')}, 'meshes': {}}
def put(a, dt):
    global blob
    blob += b'\0' * (-len(blob) % 4); off = len(blob); blob += np.ascontiguousarray(a).astype(dt).tobytes(); return off
for n, m in meshes.items():
    s = m['s']; seam = np.stack([np.clip(s[:, 0] / .1, -1, 1), np.clip(s[:, 1], -1, 1), np.clip(s[:, 2] / .1, -1, 1), np.clip(s[:, 3], -1, 1)], 1)
    head['meshes'][n] = dict(v=len(m['p']), t=len(m['t']) * 3, pos=put(np.round(m['p'] * 15000), '<i2'), nrm=put(np.round(m['n'] * 127), 'i1'), idx=put(m['t'].ravel(), '<u2'),
        bone=put(m['i'], 'u1'), wgt=put(m['w'], 'u1'), seam=put(np.round(seam * 127), 'i1'))
h = json.dumps(head, separators=(',', ':')).encode(); h += b' ' * (-len(h) % 4)
OUT.write_bytes(struct.pack('<I', len(h)) + h + blob); print(OUT, OUT.stat().st_size)
