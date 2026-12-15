"""Test fixtures for the JS codec: the exact 128 px YCbCr targets of the kill test, plus reference numbers.

For every rig photo it writes test/fixtures/<name>.f64 (Y 128x128, Cb 32x32, Cr 32x32, float64 little-endian) and
test/fixtures/ref.json with the kill-test encoder's (test/ref/fic.py, copied from the kill test) fixed-point PSNR at
the full rung (every split) and the short rung (SHORT chars of payload). The kill test used the same crops and
resizing (run.py load_inputs/to_ycc), so its published numbers are checked against these too.
usage: python3 test/ref/fixtures.py [photos dir]   (default: the blockshot rig photos)"""
import os, sys, json
import numpy as np
from PIL import Image
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import fic

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, '..', 'fixtures')
PH = sys.argv[1] if len(sys.argv) > 1 else os.path.expanduser('~/.claude/orchestrator-state/blockshot/rig/photos/')
N = 128
import re
SHORT = int(re.search(r'SHORT_BUDGET = (\d+)', open(os.path.join(HERE, '..', '..', 'codec.js')).read()).group(1))

# the kill test's crops (run.py); every other rig photo gets a centre square crop
KILL = {'portrait3.jpg': (375, 735, 595, 955), 'statue.jpg': (680, 170, 1140, 630), 'dog.jpg': (250, 100, 1350, 1200),
        'food.jpg': (226, 0, 1693, 1467), 'lowlight-car.jpg': (342, 0, 1577, 1235)}
KILL_NAMES = {'portrait3.jpg': 'face_human(portrait3)', 'statue.jpg': 'face_statue', 'dog.jpg': 'face_dog',
              'food.jpg': 'HARD_market(food)', 'lowlight-car.jpg': 'lowlight_car'}


def to_ycc(im, n):
    y = np.asarray(im.resize((n, n), Image.LANCZOS).convert('YCbCr'), float)
    c = np.asarray(im.resize((n // 4, n // 4), Image.LANCZOS).convert('YCbCr'), float)
    return [y[..., 0], c[..., 1], c[..., 2]]


def psnr(a, b):
    m = np.mean((a - b) ** 2)
    return 99.0 if m == 0 else 10 * np.log10(255 ** 2 / m)


def main():
    os.makedirs(OUT, exist_ok=True)
    kill = json.load(open(os.path.expanduser('~/.claude/orchestrator-state/factory/proof/kill/becomeme/metrics_N128.json')))
    ref = {}
    for f in sorted(os.listdir(PH)):
        if not f.lower().endswith(('.jpg', '.png')):
            continue
        im = Image.open(os.path.join(PH, f))
        if im.mode in ('RGBA', 'LA', 'P'):
            im = im.convert('RGBA'); bg = Image.new('RGBA', im.size, (255, 255, 255, 255)); im = Image.alpha_composite(bg, im)
        im = im.convert('RGB')
        if f in KILL:
            im = im.crop(KILL[f])
        else:
            w, h = im.size; s = min(w, h); im = im.crop(((w - s) // 2, (h - s) // 2, (w - s) // 2 + s, (h - s) // 2 + s))
        tgt = to_ycc(im, N)
        name = f.rsplit('.', 1)[0]
        np.concatenate([a.ravel() for a in tgt]).astype('<f8').tofile(os.path.join(OUT, name + '.f64'))
        r = {}
        planes = order = None
        for rung, B in (('full', 10 ** 6), ('short', SHORT)):
            best, planes, order = fic.encode(tgt, B, planes, order)
            dec = fic.Decoder(best[0])
            x = [np.full_like(a, 128.0) for a in tgt]
            for _ in range(60): x = dec.step(x)
            r[rung] = {'chars': len(best[0]), 'psnr_Y': round(psnr(x[0], tgt[0]), 3)}
        if f in KILL_NAMES:
            r['kill_6KB'] = {'chars': kill[KILL_NAMES[f]]['budgets']['6144']['code_chars'], 'psnr_Y': kill[KILL_NAMES[f]]['budgets']['6144']['psnr_Y']}
        ref[name] = r
        print(name, r, flush=True)
    json.dump(ref, open(os.path.join(OUT, 'ref.json'), 'w'), indent=1)


main()
