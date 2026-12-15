"""becomeme kill-test: fractal (IFS / PIFS) image codec that fits a share link.

Form: r ~= s * T_iso(pool2(domain)) + o, |s| <= 0.8  (plain affine form, so the map
is a sup-norm contraction with factor <= 0.8: mean-pool, isometry and clip are all
non-expansive). Stored o is o' = o + s*128 (narrower range).
Y at N x N (quadtree 16/8/4), Cb/Cr at N/4 (quadtree 8/4), all three iterated.
Payload = bitpacked, deflated if smaller, base64url. Budget = length of that string.
"""
import numpy as np, zlib, base64, heapq, time

SMAX = 0.8
S_BITS = 5
O_BITS = 7
ISO_BITS = 3
S_LEVELS = np.linspace(-SMAX, SMAX, 2 ** S_BITS - 1)  # 31 uniform levels incl. exact 0
S_STEP = 2 * SMAX / (2 ** S_BITS - 2)
S_ZERO = (2 ** S_BITS - 2) // 2
OP_LO, OP_HI = -SMAX * 128, 255 + SMAX * 128  # o' = o + s*128 range


def qo(op):
    step = (OP_HI - OP_LO) / (2 ** O_BITS - 1)
    q = np.clip(np.round((op - OP_LO) / step), 0, 2 ** O_BITS - 1)
    return q.astype(np.int64), q * step + OP_LO


def pool2(a):
    return 0.25 * (a[0::2, 0::2] + a[1::2, 0::2] + a[0::2, 1::2] + a[1::2, 1::2])


def iso_blocks(B):
    """B: (..., R, R) -> (8, ..., R, R) the 8 isometries."""
    out = []
    for k in range(4):
        r = np.rot90(B, k, axes=(-2, -1))
        out.append(r)
        out.append(np.flip(r, axis=-1))
    return np.stack(out)


def level_geom(N, R, dstep):
    nd = (N - 2 * R) // dstep + 1
    return nd * nd, nd


def search_level(img, R, dstep):
    """Best quantized (s,o',dom,iso,err) for every RxR range block of img."""
    N = img.shape[0]
    P = pool2(img)
    ndom, nd = level_geom(N, R, dstep)
    # domains in pooled coords: top-left (y*dstep/2, x*dstep/2), size R
    h = dstep // 2
    D = np.stack([P[y * h:y * h + R, x * h:x * h + R] for y in range(nd) for x in range(nd)])  # ndom,R,R
    Di = iso_blocks(D)  # 8,ndom,R,R
    Dv = Di.transpose(1, 0, 2, 3).reshape(ndom * 8, R * R)  # cand index = dom*8+iso
    nr = N // R
    Rv = img.reshape(nr, R, nr, R).transpose(0, 2, 1, 3).reshape(nr * nr, R * R)
    n = R * R
    sd = Dv.sum(1); sdd = (Dv ** 2).sum(1)
    sr = Rv.sum(1); srr = (Rv ** 2).sum(1)
    if len(Rv) > 512:
        parts = [_best(Rv[i:i + 512], Dv, sd, sdd, n) for i in range(0, len(Rv), 512)]
        res = {k: np.concatenate([p[k] for p in parts]) for k in parts[0]}
        res['ndom'] = ndom
        return res
    res = _best(Rv, Dv, sd, sdd, n); res['ndom'] = ndom
    return res


def _best(Rv, Dv, sd, sdd, n):
    sr = Rv.sum(1); srr = (Rv ** 2).sum(1)
    srd = Rv @ Dv.T  # nr2 x ncand
    den = n * sdd - sd ** 2
    with np.errstate(divide='ignore', invalid='ignore'):
        s = np.where(den[None] > 1e-9, (n * srd - sr[:, None] * sd[None]) / den[None], 0.0)
    s = np.clip(s, -SMAX, SMAX)
    si = np.round((s + SMAX) / S_STEP).astype(np.int64)
    sq = S_LEVELS[si]
    o = (sr[:, None] - sq * sd[None]) / n
    oi, oq_p = qo(o + sq * 128)
    oq = oq_p - sq * 128
    E = srr[:, None] + sq ** 2 * sdd[None] + n * oq ** 2 - 2 * sq * srd - 2 * oq * sr[:, None] + 2 * sq * oq * sd[None]
    # s=0 option (no domain bits): o = mean r
    oi0, oq0 = qo(sr / n)
    E0 = srr + n * oq0 ** 2 - 2 * oq0 * sr
    b = E.argmin(1)
    ar = np.arange(len(b))
    res = dict(s=si[ar, b], o=oi[ar, b], dom=b // 8, iso=b % 8, err=np.maximum(E[ar, b], 0))
    # rate tweak: prefer flat block if nearly as good
    use0 = E0 <= res['err'] * 1.05 + 1e-6
    res['s'] = np.where(use0, S_ZERO, res['s'])
    res['o'] = np.where(use0, oi0, res['o'])
    res['dom'] = np.where(use0, 0, res['dom']); res['iso'] = np.where(use0, 0, res['iso'])
    res['err'] = np.where(use0, np.maximum(E0, 0), res['err'])
    return res


class Plane:
    def __init__(self, img, sizes, dsteps, weight):
        self.N = img.shape[0]; self.sizes = sizes; self.dsteps = dsteps; self.w = weight
        self.lv = [search_level(img, R, ds) for R, ds in zip(sizes, dsteps)]
        self.dbits = [int(np.ceil(np.log2(l['ndom']))) for l in self.lv]

    def leaf_bits(self, L, i):
        s = self.lv[L]['s'][i]
        return S_BITS + O_BITS + (0 if s == S_ZERO else self.dbits[L] + ISO_BITS)

    def children(self, L, i):
        nr = self.N // self.sizes[L]; y, x = divmod(i, nr); nc = nr * 2
        return [(2 * y + a) * nc + 2 * x + b for a in (0, 1) for b in (0, 1)]


def split_order(planes):
    """Greedy: split the leaf with the best weighted error drop per extra bit. Returns list of (plane, L, i)."""
    heap = []
    def push(p, L, i):
        if L + 1 >= len(planes[p].sizes):
            return
        P = planes[p]; ch = P.children(L, i)
        de = P.lv[L]['err'][i] - sum(P.lv[L + 1]['err'][c] for c in ch)
        db = sum(P.leaf_bits(L + 1, c) for c in ch) + 4 - P.leaf_bits(L, i)  # +4 flags for children (approx)
        heapq.heappush(heap, (-P.w * de / max(db, 1), p, L, i))
    for p, P in enumerate(planes):
        for i in range((P.N // P.sizes[0]) ** 2):
            push(p, 0, i)
    order = []
    while heap:
        _, p, L, i = heapq.heappop(heap)
        order.append((p, L, i))
        for c in planes[p].children(L, i):
            push(p, L + 1, c)
    return order


class BW:
    def __init__(self): self.bits = []
    def put(self, v, n):
        for k in range(n - 1, -1, -1): self.bits.append((int(v) >> k) & 1)
    def bytes(self):
        b = self.bits + [0] * (-len(self.bits) % 8)
        return np.packbits(np.array(b, np.uint8)).tobytes()


class BR:
    def __init__(self, data): self.b = np.unpackbits(np.frombuffer(data, np.uint8)); self.p = 0
    def get(self, n):
        v = 0
        for _ in range(n): v = (v << 1) | int(self.b[self.p]); self.p += 1
        return v


def serialize(planes, splits, N):
    bw = BW()
    bw.put(N // 16, 6)
    for p, P in enumerate(planes):
        def rec(L, i):
            if L + 1 < len(P.sizes):
                sp = (p, L, i) in splits
                bw.put(sp, 1)
                if sp:
                    for c in P.children(L, i): rec(L + 1, c)
                    return
            l = P.lv[L]
            bw.put(l['s'][i], S_BITS); bw.put(l['o'][i], O_BITS)
            if l['s'][i] != S_ZERO:
                bw.put(l['dom'][i], P.dbits[L]); bw.put(l['iso'][i], ISO_BITS)
        for i in range((P.N // P.sizes[0]) ** 2): rec(0, i)
    raw = bw.bytes()
    z = zlib.compress(raw, 9)
    payload = (b'\x01' + z) if len(z) < len(raw) else (b'\x00' + raw)
    return base64.urlsafe_b64encode(payload).rstrip(b'=').decode(), len(raw), len(z)


# geometry shared by encoder and decoder
def plane_specs(N):
    if N <= 128:
        return [(N, [16, 8, 4], [8, 8, 4]), (N // 4, [8, 4], [8, 4]), (N // 4, [8, 4], [8, 4])]
    return [(N, [16, 8, 4], [16, 8, 8]), (N // 4, [8, 4], [8, 4]), (N // 4, [8, 4], [8, 4])]


def parse(code):
    data = base64.urlsafe_b64decode(code + '=' * (-len(code) % 4))
    body = zlib.decompress(data[1:]) if data[0] == 1 else data[1:]
    br = BR(body)
    N = br.get(6) * 16
    out = []
    for (PN, sizes, dsteps) in plane_specs(N):
        dbits = [int(np.ceil(np.log2(level_geom(PN, R, ds)[0]))) for R, ds in zip(sizes, dsteps)]
        leaves = []  # (y, x, R, dstep, s, o, dom, iso)
        def rec(L, y, x):
            R = sizes[L]
            if L + 1 < len(sizes) and br.get(1):
                h = R // 2
                for a in (0, 1):
                    for b in (0, 1): rec(L + 1, y + a * h, x + b * h)
                return
            si = br.get(S_BITS); oi = br.get(O_BITS)
            dom = iso = 0
            if si != S_ZERO: dom = br.get(dbits[L]); iso = br.get(ISO_BITS)
            leaves.append((y, x, R, dsteps[L], si, oi, dom, iso))
        n0 = PN // sizes[0]
        for i in range(n0 * n0): rec(0, (i // n0) * sizes[0], (i % n0) * sizes[0])
        out.append((PN, leaves))
    return N, out


def build_maps(PN, leaves, scale=1):
    """Per-pixel source index into pool2(img) plus s,o maps. scale>1 decodes at higher res."""
    M = PN * scale; Pm = M // 2
    idx = np.zeros((M, M), np.int64); S = np.zeros((M, M)); O = np.zeros((M, M))
    step = (OP_HI - OP_LO) / (2 ** O_BITS - 1)
    for (y, x, R, ds, si, oi, dom, iso) in leaves:
        s = S_LEVELS[si]; o = oi * step + OP_LO - s * 128
        Rs = R * scale
        nd = (PN - 2 * R) // ds + 1
        dy, dx = divmod(dom, nd)
        py, px = dy * ds // 2 * scale, dx * ds // 2 * scale
        G = (py + np.arange(Rs))[:, None] * Pm + (px + np.arange(Rs))[None, :]
        G = iso_blocks(G)[iso]
        ys, xs = y * scale, x * scale
        idx[ys:ys + Rs, xs:xs + Rs] = G; S[ys:ys + Rs, xs:xs + Rs] = s; O[ys:ys + Rs, xs:xs + Rs] = o
    return idx, S, O


class Decoder:
    def __init__(self, code, scale=1):
        self.N, planes = parse(code)
        self.maps = [build_maps(PN, lv, scale) for PN, lv in planes]
        self.sizes = [PN * scale for PN, _ in planes]

    def step(self, ycc):
        out = []
        for (idx, S, O), a in zip(self.maps, ycc):
            out.append(np.clip(S * pool2(a).ravel()[idx] + O, 0, 255))
        return out


def encode(ycc, budget, planes=None, order=None):
    """ycc: [Y (N,N), Cb (N/4), Cr (N/4)] float. Returns code string <= budget chars."""
    N = ycc[0].shape[0]
    if planes is None:
        specs = plane_specs(N)
        W = [1.0, 0.5 * 16, 0.5 * 16]  # chroma pixel covers 16 luma px; half perceptual weight
        planes = [Plane(a, sz, ds, w) for a, (_, sz, ds), w in zip(ycc, specs, W)]
        order = split_order(planes)
    lo, hi = 0, len(order)
    best = None
    while lo <= hi:
        k = (lo + hi) // 2
        code, rawn, zn = serialize(planes, set(order[:k]), N)
        if len(code) <= budget:
            best = (code, k, rawn, zn); lo = k + 1
        else:
            hi = k - 1
    return best, planes, order
