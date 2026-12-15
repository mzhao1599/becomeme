"""og.png (1200x630): a real morph strip, trulli house -> statue face, from the real codec (tools/og_frames.mjs).
usage: python3 tools/make_og.py   (writes og.png in the repo root)"""
import json, os, subprocess, sys, tempfile
import numpy as np
from PIL import Image, ImageDraw, ImageFont

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
N = 128


def ycc(path):
    im = Image.open(path).convert('RGB')
    y = np.asarray(im.resize((N, N), Image.LANCZOS).convert('YCbCr'), float)
    c = np.asarray(im.resize((N // 4, N // 4), Image.LANCZOS).convert('YCbCr'), float)
    return np.concatenate([y[..., 0].ravel(), c[..., 1].ravel(), c[..., 2].ravel()]).astype('<f8')


def font(size, bold=False):
    for f in ['/System/Library/Fonts/Supplemental/Arial Bold.ttf' if bold else '/System/Library/Fonts/Supplemental/Arial.ttf',
              '/System/Library/Fonts/Helvetica.ttc']:
        if os.path.exists(f):
            return ImageFont.truetype(f, size)
    return ImageFont.load_default(size=size)


with tempfile.TemporaryDirectory() as d:
    ycc(os.path.join(ROOT, 'samples/statue.jpg')).tofile(os.path.join(d, 'target.f64'))
    ycc(os.path.join(ROOT, 'samples/trulli.jpg')).tofile(os.path.join(d, 'start.f64'))
    subprocess.run(['node', os.path.join(ROOT, 'tools/og_frames.mjs'), d], check=True)
    meta = json.load(open(os.path.join(d, 'frames.json')))
    raw = np.fromfile(os.path.join(d, 'frames.bin'), np.uint8)
S = meta['size']
frames = [Image.fromarray(f.reshape(S, S, 4)[..., :3]) for f in raw.reshape(len(meta['steps']), -1)]

W, H, BG = 1200, 630, (20, 16, 31)
im = Image.new('RGB', (W, H), BG)
g = ImageDraw.Draw(im)
g.text((60, 48), 'Someone turned themselves into a link', font=font(54, True), fill='white')
g.text((60, 118), 'Drop in any photo and watch it become them.', font=font(32), fill=(207, 200, 232))
tile, gap, top = 200, 30, 210
x0 = (W - (5 * tile + 4 * gap)) // 2
labels = ['your photo'] + [f'step {s}' for s in meta['steps'][1:-1]] + ['the face']
for k, (f, lab) in enumerate(zip(frames, labels)):
    x = x0 + k * (tile + gap)
    t = f.resize((tile, tile), Image.LANCZOS)
    m = Image.new('L', (tile, tile), 0); ImageDraw.Draw(m).rounded_rectangle((0, 0, tile - 1, tile - 1), 18, fill=255)
    im.paste(t, (x, top), m)
    w = g.textlength(lab, font=font(24, True))
    g.text((x + (tile - w) / 2, top + tile + 14), lab, font=font(24, True), fill=(255, 207, 74))
    if k < 4:
        g.text((x + tile + 4, top + tile / 2 - 18), '›', font=font(36, True), fill=(160, 150, 200))
url, f = 'maxzhao.us/becomeme', font(34, True)
w = g.textlength(url, font=f)
g.rounded_rectangle(((W - w) / 2 - 30, 520, (W + w) / 2 + 30, 584), 32, fill=(255, 207, 74))
g.text(((W - w) / 2, 532), url, font=f, fill=(27, 19, 0))
im.save(os.path.join(ROOT, 'og.png'), optimize=True)
print('og.png', im.size, 'code chars', meta['chars'])
