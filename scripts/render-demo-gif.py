#!/usr/bin/env python3
"""Render docs/demo.gif from real program output.

Nothing on screen is typed in by hand: the first scene is the live output of
scripts/recovery-demo.mjs, the second is the correctness table printed by
scripts/benchmark.mjs, and the closing card is read from the committed
results.json files.

Usage (from the repo root, after npm run build; needs Pillow and ffmpeg):
  python3 scripts/render-demo-gif.py [--log BENCH_OUTPUT.txt]

Without --log it runs scripts/benchmark.mjs itself, which takes a minute or two.
"""
import json, os, shutil, subprocess, sys, tempfile, unicodedata
from PIL import Image, ImageDraw, ImageFont

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
BENCH = os.path.join(ROOT, "docs", "benchmarks", "2026-12-21-stream-stress")
OUT = os.path.join(ROOT, "docs", "demo.gif")

def run(cmd):
    return subprocess.run(cmd, cwd=ROOT, capture_output=True, text=True, check=True).stdout

args = sys.argv[1:]
if "--log" in args:
    bench_out = open(args[args.index("--log") + 1], encoding="utf-8").read()
else:
    bench_out = run(["node", "--expose-gc", "scripts/benchmark.mjs"])
demo_out = run(["node", "scripts/recovery-demo.mjs"])
after = json.load(open(os.path.join(BENCH, "results.json")))
before = json.load(open(os.path.join(BENCH, "results-0.4.1.json")))

W, H, FS, LH = 1200, 640, 17, 27
font = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf", FS)
fontb = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSansMono-Bold.ttf", FS)
cjk = ImageFont.truetype("/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc", FS, index=0)
CW = font.getlength("M")
BG, FG, DIM = (13, 17, 23), (201, 209, 217), (125, 133, 144)
RED, GRN, BLU, YEL, BAR = (255, 123, 114), (63, 185, 80), (121, 192, 255), (210, 153, 34), (22, 27, 34)

def wide(ch):
    return unicodedata.east_asian_width(ch) in ("W", "F")

def text(dr, x, y, s, fill, f=font):
    for ch in s:
        if wide(ch):
            dr.text((x, y), ch, font=cjk, fill=fill); x += CW * 2
        else:
            dr.text((x, y), ch, font=f, fill=fill); x += CW
    return x

def width(s):
    return sum(2 if wide(c) else 1 for c in s)

def chrome(title):
    im = Image.new("RGB", (W, H), BG); dr = ImageDraw.Draw(im)
    dr.rectangle([0, 0, W, 38], fill=BAR)
    for i, c in enumerate([(255, 95, 86), (255, 189, 46), (39, 201, 63)]):
        dr.ellipse([16 + i * 24, 12, 30 + i * 24, 26], fill=c)
    text(dr, W / 2 - CW * len(title) / 2, 9, title, DIM)
    return im, dr

def colored(dr, y, line):
    x = 30
    if line.startswith("$ "):
        x = text(dr, x, y, "$ ", GRN, fontb); text(dr, x, y, line[2:], FG); return
    cols = [(0, 46), (46, 54), (54, 62), (62, 84), (84, None)]
    if len(line) > 90 and line[46:54].strip().replace(",", "").isdigit():
        for k, (a, b) in enumerate(cols):
            seg = line[a:b]
            fill = FG if k < 2 else (GRN if seg.strip() == "0" else RED)
            text(dr, x + CW * a, y, seg, fill, fontb if k == 2 else font)
        return
    if line.startswith("case") or line.startswith("Failures"):
        text(dr, x, y, line, DIM); return
    stripped = line.lstrip()
    if stripped.startswith(("naive", "sovereign")):
        lead = len(line) - len(stripped)
        name = line[:32]
        verdict = line[32:38]
        rest = line[38:]
        x = text(dr, x, y, name, FG, fontb)
        x = text(dr, x, y, verdict, GRN if verdict.strip() == "ok" else RED, fontb)
        text(dr, x, y, rest, FG); return
    text(dr, x, y, line, DIM if line.startswith("stream:") else FG)

def frame(lines, title, cursor=None):
    im, dr = chrome(title)
    y = 54
    for l in lines:
        colored(dr, y, l[:112]); y += LH
    if cursor is not None:
        cx = 30 + CW * cursor[0]; cy = 54 + LH * cursor[1] + 2
        dr.rectangle([cx, cy, cx + CW * 0.9, cy + LH - 4], fill=FG)
    return im

def card(n, lines, title):
    im, dr = chrome(title)
    y = 100
    for k, (kind, s) in enumerate(lines):
        if k >= n: break
        fill = {"t": FG, "d": DIM, "r": RED, "g": GRN, "b": BLU, "": FG}[kind]
        text(dr, 60, y, s, fill, fontb if kind in ("t", "r", "g", "b") else font); y += LH + 9
    return im

tmp = tempfile.mkdtemp()
frames = os.path.join(tmp, "frames"); os.makedirs(frames)
FPS, idx = 10, 0
def emit(im, secs):
    global idx
    for _ in range(max(1, int(round(secs * FPS)))):
        im.save(os.path.join(frames, "f%05d.png" % idx)); idx += 1

def scene(cmd, out, title, window, hold, per_line=0.18):
    full = "$ " + cmd
    emit(frame([""], title, (0, 0)), 0.4)
    for k in range(0, len(full) + 1, 3):
        emit(frame([full[:k]], title, (k, 0)), 0.05)
    emit(frame([full], title, (len(full), 0)), 0.4)
    shown = [full, ""]
    for l in out:
        shown.append(l.rstrip())
        emit(frame(shown[-window:], title), per_line if l.strip() else 0.05)
    emit(frame(shown[-window:], title), hold)

demo_lines = [l for l in demo_out.split("\n")]
while demo_lines and not demo_lines[-1].strip(): demo_lines.pop()
scene("node scripts/recovery-demo.mjs", demo_lines, "sovereign-llm-stream-parsers  ~/stream-stress", 21, 3.8, 0.5)

bench_lines = bench_out.split("\n")
start = next(i for i, l in enumerate(bench_lines) if l.startswith("Failures by"))
stop = next(i for i, l in enumerate(bench_lines) if l.startswith("Throughput"))
table = [l for l in bench_lines[start:stop] if l.strip()]
scene("npm run bench", table, "sovereign-llm-stream-parsers  ~/stream-stress", 21, 4.5, 0.2)

def case(res, cid):
    return next(c for c in res["cases"] if c["id"] == cid)
cr_b, cr_a = case(before, "framing-cr"), case(after, "framing-cr")
split = case(after, "every-split")
lib_runs = sum(c["total"] for c in after["cases"])
lib_fail = sum(c["tally"]["lib"]["fail"] for c in after["cases"])
mem = after["memory"]
final = [
    ("t", "Stream stress run: %s runs through the parsers" % format(lib_runs, ",")),
    ("d", "1-byte and random chunks, split emoji and CJK, CRLF and CR, cut streams, garbled events"),
    ("", ""),
    ("g", "%d library failures in %s runs" % (lib_fail, format(lib_runs, ","))),
    ("r", "naive per-chunk split: %s of %s every-split runs fail" % (format(split["tally"]["naiveChunk"]["fail"], ","), format(split["total"], ","))),
    ("r", "naive buffered split: %d of %d CRLF runs fail" % (case(after, "framing-crlf")["tally"]["naiveBuffered"]["fail"], case(after, "framing-crlf")["total"])),
    ("b", "bug found and fixed: lone CR framing, %d of %d runs failed, now %d" % (cr_b["tally"]["lib"]["fail"], cr_b["total"], cr_a["tally"]["lib"]["fail"])),
    ("", ""),
    ("d", "%s MB streamed, heap held at %s to %s MB" % (format(mem["totalMB"], ","), mem["heapMinMB"], mem["heapMaxMB"])),
    ("b", "github.com/ShatteredSovereign/sovereign-llm-stream-parsers"),
]
for n in range(1, len(final) + 1):
    emit(card(n, final, "sovereign-llm-stream-parsers  results"), 0.5)
emit(card(len(final), final, "sovereign-llm-stream-parsers  results"), 4.0)

pal = os.path.join(tmp, "pal.png")
inp = os.path.join(frames, "f%05d.png")
subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-framerate", str(FPS), "-i", inp, "-vf", "scale=960:-1:flags=lanczos,palettegen=stats_mode=diff", pal], check=True)
subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-framerate", str(FPS), "-i", inp, "-i", pal, "-lavfi", "scale=960:-1:flags=lanczos[x];[x][1:v]paletteuse=dither=bayer:bayer_scale=3", OUT], check=True)
shutil.rmtree(tmp)
print("wrote", OUT, os.path.getsize(OUT), "bytes,", idx, "frames")
