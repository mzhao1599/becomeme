"""The home page demo's face: samples/statue.jpg (CC0) encoded at the short rung, written into demo.js (CODE).
usage: python3 tools/make_demo.py"""
import os, re, subprocess, tempfile
import numpy as np
from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
N = 128
im = Image.open(os.path.join(ROOT, 'samples/statue.jpg')).convert('RGB')
y = np.asarray(im.resize((N, N), Image.LANCZOS).convert('YCbCr'), float)
c = np.asarray(im.resize((N // 4, N // 4), Image.LANCZOS).convert('YCbCr'), float)
with tempfile.NamedTemporaryFile(suffix='.f64', delete=False) as f:
    np.concatenate([y[..., 0].ravel(), c[..., 1].ravel(), c[..., 2].ravel()]).astype('<f8').tofile(f)
js = ("import { readFileSync } from 'fs'; import { encode, SHORT_BUDGET, N } from '%s/codec.js';"
      "const b = readFileSync(process.argv[1]), a = new Float64Array(b.buffer, b.byteOffset, b.length / 8), C = N / 4;"
      "console.log(encode([a.slice(0, N * N), a.slice(N * N, N * N + C * C), a.slice(N * N + C * C)], [SHORT_BUDGET])[0]);") % ROOT
code = subprocess.run(['node', '--input-type=module', '-e', js, f.name], check=True, capture_output=True, text=True).stdout.strip()
os.unlink(f.name)
p = os.path.join(ROOT, 'demo.js')
s = open(p).read()
s, n = re.subn(r"const CODE = '[^']*';", f"const CODE = '{code}';", s)
assert n == 1
open(p, 'w').write(s)
print(len(code), 'chars')
