"""Generates docs/assets/baton-flow.svg: a looping CSS animation of one card's cycle.

The SVG is the README's illustration. Edit this script rather than the SVG, then regenerate it,
next to this script:

    python3 docs/assets/baton-flow.py
"""
from pathlib import Path

T = 20.0  # loop length, seconds
FADE = 0.3
css, body = [], []
counter = [0]


def pct(t):
    return f"{max(0.0, min(100.0, t / T * 100)):.3f}%"


def anim_name():
    counter[0] += 1
    return f"a{counter[0]}"


def windows_keyframes(spans, prop="opacity", on="1", off="0"):
    """Keyframes visible during each (start, end) span, with short fades."""
    frames = [f"0%{{{prop}:{off}}}"]
    for start, end in spans:
        frames.append(f"{pct(start)}{{{prop}:{off}}}")
        frames.append(f"{pct(start + FADE)}{{{prop}:{on}}}")
        if end < T:
            frames.append(f"{pct(end)}{{{prop}:{on}}}")
            frames.append(f"{pct(end + FADE)}{{{prop}:{off}}}")
        else:
            frames.append(f"100%{{{prop}:{on}}}")
    if spans[-1][1] < T:
        frames.append(f"100%{{{prop}:{off}}}")
    return frames


def animated(spans):
    """A class name that shows its element during the given spans."""
    name = anim_name()
    css.append(f"@keyframes {name}{{{''.join(windows_keyframes(spans))}}}")
    css.append(f".{name}{{opacity:0;animation:{name} {T}s linear infinite}}")
    return name


def moving(stops):
    """A class moving its element through (time, x, y) stops."""
    name = anim_name()
    frames = "".join(f"{pct(t)}{{transform:translate({x}px,{y}px)}}" for t, x, y in stops)
    css.append(f"@keyframes {name}{{{frames}}}")
    css.append(f".{name}{{animation:{name} {T}s ease-in-out infinite}}")
    return name


def esc(text):
    return text.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")


def text(x, y, content, cls="", anchor="start", extra=""):
    a = f' text-anchor="{anchor}"' if anchor != "start" else ""
    c = f' class="{cls}"' if cls else ""
    return f'<text x="{x}" y="{y}"{a}{c}{extra}>{esc(content)}</text>'


# ---------- layout ----------
W, H = 960, 560
COLUMNS = [("Ready", "waiting"), ("Next", "trigger"), ("In progress", "claim"),
           ("In review", "success"), ("Blocked", "failure"), ("Done", "")]
COL_X = [32 + i * 150 for i in range(6)]
COL_Y, COL_H, COL_W = 58, 198, 140


def col_card_x(i):
    return COL_X[i] + 6


def card(title, chip, third, third_cls="muted", extra_third=None):
    """A 128x64 card at the origin; returns its parts."""
    parts = ['<rect width="128" height="64" rx="6" class="card"/>',
             text(10, 19, title, "card-title")]
    if chip == "label":
        parts.append('<rect x="10" y="27" width="86" height="14" rx="7" class="chip"/>')
        parts.append(text(53, 37.5, "ready-for-agent", "chip-text", "middle"))
    else:
        parts.append('<rect x="10" y="27" width="86" height="14" rx="7" class="chip-none"/>')
        parts.append(text(53, 37.5, "no agent label", "chip-none-text", "middle"))
    if third is not None:
        parts.append(text(10, 55, third, third_cls))
    if extra_third is not None:
        parts.append(extra_third)
    return parts


def group(transform, parts, cls=""):
    c = f' class="{cls}"' if cls else ""
    t = f' transform="{transform}"' if transform else ""
    return f"<g{c}{t}>{''.join(parts)}</g>"


# Background and board
body.append(f'<rect width="{W}" height="{H}" rx="12" class="bg"/>')
body.append('<rect x="16" y="16" width="928" height="252" rx="10" class="panel"/>')
body.append(text(32, 42, "Board", "h1") + text(80, 42, "GitHub Projects v2 or Linear", "muted"))
body.append(text(928, 42, "columns = Status field · label = delegated · Driver = owner", "muted", "end"))
for (name, hint), x in zip(COLUMNS, COL_X):
    body.append(f'<rect x="{x}" y="{COL_Y}" width="{COL_W}" height="{COL_H}" rx="8" class="column"/>')
    body.append(text(x + 10, 78, name, "col-title"))
    if hint:
        body.append(text(x + COL_W - 10, 78, hint, "hint", "end"))

# Static cards
body.append(group(f"translate({col_card_x(0)},180)", card("#43 Dark mode", "label", "Driver: —")))
body.append(group(f"translate({col_card_x(4)},104)", card("#40 Migrate DB", "label", "agent reported blocked", "bad")))
body.append(group(f"translate({col_card_x(5)},104)", card("#37 Login page", "label", "PR #51 merged", "good")))

# Card B: in Next without the label, ignored at the first tick
ignored = animated([(4.6, T)])
body.append(group(f"translate({col_card_x(1)},180)",
                  card("#41 Fix typo", "none", None,
                       extra_third=text(10, 55, "ignored: not delegated", f"warn {ignored}"))))

# Comment bubbles on card A
bubble1 = animated([(7.0, 16.2)])
bubble2 = animated([(17.0, T)])


def bubble(x, line1, line2, cls):
    return group(f"translate({x},176)", [
        '<path d="M20 0 L26 -6 L32 0 Z" class="bubble"/>',
        '<rect width="128" height="40" rx="6" class="bubble"/>',
        '<path d="M20.5 0.5 L26 -5 L31.5 0.5" class="bubble-fill"/>',
        text(8, 16, line1, "mono-s"),
        text(8, 31, line2, "mono-s muted"),
    ], cls)


body.append(bubble(col_card_x(2), "[agent:builder]", "Run started · 42/1", bubble1))
body.append(bubble(col_card_x(3), "[agent:builder]", "done · PR #57", bubble2))

# Card A: the one that travels
y_a = 104
move_a = moving([(0, col_card_x(0), y_a), (2.0, col_card_x(0), y_a), (3.5, col_card_x(1), y_a),
                 (6.0, col_card_x(1), y_a), (7.0, col_card_x(2), y_a), (16.0, col_card_x(2), y_a),
                 (17.0, col_card_x(3), y_a), (T, col_card_x(3), y_a)])
driver_none = anim_name()
css.append(f"@keyframes {driver_none}{{0%{{opacity:1}}{pct(7)}{{opacity:1}}{pct(7.3)}{{opacity:0}}100%{{opacity:0}}}}")
css.append(f".{driver_none}{{animation:{driver_none} {T}s linear infinite}}")
driver_set = animated([(7.0, T)])
running_ring = animated([(7.0, 16.0)])
body.append(group("", [
    f'<rect x="-3" y="-3" width="134" height="70" rx="8" class="ring {running_ring}"/>',
    *card("#42 Export to CSV", "label", None),
    text(10, 55, "Driver: —", f"muted small {driver_none}"),
    text(10, 55, "Driver: sonnet@claude", f"accent small {driver_set}"),
], move_a))

# The human's pointer dragging card A
cursor = anim_name()
cx0, cx1, cy = 110, 260, 140
css.append(f"@keyframes {cursor}{{0%{{opacity:0;transform:translate({cx0}px,{cy + 14}px)}}"
           f"{pct(1.5)}{{opacity:0;transform:translate({cx0}px,{cy + 14}px)}}"
           f"{pct(1.8)}{{opacity:1;transform:translate({cx0}px,{cy + 14}px)}}"
           f"{pct(2.0)}{{opacity:1;transform:translate({cx0}px,{cy}px)}}"
           f"{pct(3.5)}{{opacity:1;transform:translate({cx1}px,{cy}px)}}"
           f"{pct(3.9)}{{opacity:1;transform:translate({cx1}px,{cy}px)}}"
           f"{pct(4.2)}{{opacity:0;transform:translate({cx1}px,{cy}px)}}"
           f"100%{{opacity:0;transform:translate({cx1}px,{cy}px)}}}}")
css.append(f".{cursor}{{animation:{cursor} {T}s ease-in-out infinite}}")
body.append(group("", ['<path d="M0 0 L0 17 L4.5 13 L7.5 20 L10 19 L7 12 L13 12 Z" class="pointer"/>',
                       text(15, 26, "human", "pointer-label")], cursor))

# ---------- bottom boxes ----------
BY, BH = 316, 180
SX, SW = 16, 290     # sandbox
DX, DW = 346, 268    # dispatcher
RX, RW = 654, 290    # repository
body.append(f'<rect x="{SX}" y="{BY}" width="{SW}" height="{BH}" rx="10" class="sandbox"/>')
body.append(f'<rect x="{DX}" y="{BY}" width="{DW}" height="{BH}" rx="10" class="panel strong"/>')
body.append(f'<rect x="{RX}" y="{BY}" width="{RW}" height="{BH}" rx="10" class="panel"/>')

# Arrows
def arrow(x1, y1, x2, y2, spans, label=None, lx=None, ly=None, anchor="middle"):
    body.append(f'<line x1="{x1}" y1="{y1}" x2="{x2}" y2="{y2}" class="arrow" marker-end="url(#head)"/>')
    active = animated(spans)
    body.append(f'<line x1="{x1}" y1="{y1}" x2="{x2}" y2="{y2}" class="arrow-on {active}" marker-end="url(#head-on)"/>')
    if label:
        body.append(text(lx, ly, label, "arrow-label", anchor))


arrow(440, 272, 440, 310, [(4.0, 5.2), (15.8, 16.6)], "listCards()", 432, 296, "end")
arrow(520, 312, 520, 274, [(6.0, 7.2), (16.4, 17.6)], "moveCard() · comment()", 528, 296, "start")
arrow(DX - 4, 380, SX + SW + 6, 380, [(7.0, 8.2)], "run", (SX + SW + DX) / 2, 372)
arrow(SX + SW + 4, 440, DX - 6, 440, [(13.0, 14.2)], "result", (SX + SW + DX) / 2, 432)
arrow(DX + DW + 4, 410, RX - 6, 410, [(14.5, 15.7)], "publish", (DX + DW + RX) / 2, 402)

# Dispatcher
body.append(text(DX + 16, BY + 24, "Dispatcher", "h1"))
body.append(text(DX + 16, BY + 40, "on the host · a tick every 30 s", "muted"))
pulse = anim_name()
pulse_frames = ["0%{transform:scale(1);opacity:0}"]
for t in (4.0, 6.0, 16.0):
    pulse_frames += [f"{pct(t - 0.01)}{{transform:scale(1);opacity:0}}", f"{pct(t)}{{transform:scale(1);opacity:.9}}",
                     f"{pct(t + 0.8)}{{transform:scale(2.6);opacity:0}}"]
pulse_frames.append("100%{transform:scale(1);opacity:0}")
css.append(f"@keyframes {pulse}{{{''.join(pulse_frames)}}}")
css.append(f".{pulse}{{transform-box:fill-box;transform-origin:center;animation:{pulse} {T}s linear infinite}}")
body.append(f'<circle cx="{DX + DW - 22}" cy="{BY + 22}" r="5" class="tick"/>')
body.append(f'<circle cx="{DX + DW - 22}" cy="{BY + 22}" r="5" class="tick-pulse {pulse}"/>')
body.append(text(DX + DW - 32, BY + 26, "tick", "hint", "end"))
body.append(text(DX + 16, BY + 62, "rule builder", "mono-s strong-text"))
body.append(text(DX + 16, BY + 76, "Next → In progress → In review | Blocked", "mono-s muted"))
body.append(text(DX + 16, BY + 98, "slots", "mono-s"))
slot_on = animated([(6.5, 16.6)])
body.append(f'<rect x="{DX + 56}" y="{BY + 88}" width="13" height="13" rx="3" class="slot"/>')
body.append(f'<rect x="{DX + 56}" y="{BY + 88}" width="13" height="13" rx="3" class="slot-on {slot_on}"/>')
body.append(f'<rect x="{DX + 74}" y="{BY + 88}" width="13" height="13" rx="3" class="slot"/>')
body.append(text(DX + 96, BY + 98, "MAX_CONCURRENT=2", "mono-s muted"))
log = [(4.0, "tick: 2 cards in Next", ""), (4.6, "#41 ignored: not delegated", "warn"),
       (6.0, "#42 claimed → run 42/1", "accent"), (16.0, "#42 done → In review", "good")]
for i, (t, line, cls) in enumerate(log):
    body.append(text(DX + 16, BY + 122 + i * 15, line, f"mono-s {cls} {animated([(t, T)])}"))

# Sandbox
body.append(text(SX + 16, BY + 24, "Sandcastle sandbox", "h1"))
body.append(text(SX + 16, BY + 40, "Seatbelt locally · E2B in the cloud", "muted"))
body.append(f'<g transform="translate({SX + 16},{BY + 52})"><rect x="0" y="4" width="9" height="7" rx="1.5" class="lock"/>'
            '<path d="M2 4 V2.5 a2.5 2.5 0 0 1 5 0 V4" class="lock-shackle"/></g>')
body.append(text(SX + 30, BY + 62, "no board token · no GitHub token", "mono-s muted"))
idle = anim_name()
css.append(f"@keyframes {idle}{{0%{{opacity:1}}{pct(7)}{{opacity:1}}{pct(7.3)}{{opacity:0}}100%{{opacity:0}}}}")
css.append(f".{idle}{{animation:{idle} {T}s linear infinite}}")
body.append(text(SX + SW / 2, BY + 116, "idle", f"hint {idle}", "middle"))
body.append(text(SX + 16, BY + 84, "builder · claude · branch agent/42", f"mono-s strong-text {animated([(7.2, T)])}"))
agent_lines = [(8.6, "> /implement #42"), (9.6, "edit src/export/csv.ts"),
               (10.6, "npm test: 48 passed"), (11.6, "git commit -m \"CSV export\"")]
for i, (t, line) in enumerate(agent_lines):
    body.append(text(SX + 16, BY + 102 + i * 15, line, f"mono-s {animated([(t, T)])}"))
result = animated([(13.0, T)])
body.append(group("", [f'<rect x="{SX + 12}" y="{BY + 150}" width="{SW - 24}" height="20" rx="5" class="result"/>',
                       text(SX + 20, BY + 164, '{ status: "done", summary: "…" }', "mono-s good")], result))

# Repository
body.append(text(RX + 16, BY + 24, "GitHub repository", "h1"))
body.append(text(RX + 16, BY + 40, "origin · the host pushes, never the agent", "muted"))
body.append(text(RX + 16, BY + 64, "$ git push origin agent/42", f"mono-s {animated([(14.6, T)])}"))
pr = animated([(15.2, T)])
body.append(group("", [f'<rect x="{RX + 14}" y="{BY + 78}" width="{RW - 28}" height="84" rx="8" class="pr"/>',
                       f'<circle cx="{RX + 32}" cy="{BY + 98}" r="6" class="pr-dot"/>',
                       text(RX + 46, BY + 102, "Pull request #57", "pr-title"),
                       text(RX + 28, BY + 124, "Export to CSV", "body"),
                       text(RX + 28, BY + 142, "agent/42 → main · Part of #42", "mono-s muted"),
                       text(RX + 28, BY + 156, "never “Closes”: humans close the card", "hint")], pr))

# Captions
captions = [
    (0.0, 2.0, "A board: columns are the Status field, a label marks the cards delegated to agents"),
    (2.0, 4.0, "1 · A human moves a delegated card to Next, the trigger state"),
    (4.0, 6.0, "2 · Each tick, the dispatcher reads the board; a card it cannot take is ignored, with the reason"),
    (6.0, 8.5, "3 · It claims the card: In progress, Driver set, “Run started” comment, one slot taken"),
    (8.5, 13.0, "4 · The agent works in a sandbox, on its own branch, with no board or GitHub token"),
    (13.0, 14.5, "5 · All it returns is { status, summary }"),
    (14.5, 16.0, "6 · The host pushes the branch and opens the pull request"),
    (16.0, 19.6, "7 · The dispatcher comments on the card and moves it to In review; the slot is free again"),
]
body.append('<rect x="16" y="508" width="928" height="38" rx="8" class="caption-bg"/>')
for index, (start, end, line) in enumerate(captions):
    name = anim_name()
    if index == 0:  # on screen when the loop starts
        frames = f"0%{{opacity:1}}{pct(end)}{{opacity:1}}{pct(end + FADE)}{{opacity:0}}100%{{opacity:0}}"
    else:
        frames = "".join(windows_keyframes([(start, end)]))
    css.append(f"@keyframes {name}{{{frames}}}")
    css.append(f".{name}{{animation:{name} {T}s linear infinite}}")
    body.append(text(480, 532, line, f"caption {name}", "middle"))
progress = anim_name()
css.append(f"@keyframes {progress}{{0%{{transform:scaleX(0)}}100%{{transform:scaleX(1)}}}}")
css.append(f".{progress}{{transform-box:fill-box;transform-origin:left;animation:{progress} {T}s linear infinite}}")
body.append(f'<rect x="24" y="542" width="912" height="2" rx="1" class="progress {progress}"/>')

# Fade between loops
veil = anim_name()
css.append(f"@keyframes {veil}{{0%{{opacity:1}}{pct(0.4)}{{opacity:0}}{pct(T - 0.4)}{{opacity:0}}100%{{opacity:1}}}}")
css.append(f".{veil}{{pointer-events:none;animation:{veil} {T}s linear infinite}}")
body.append(f'<rect width="{W}" height="{H}" rx="12" class="bg {veil}"/>')

STYLE = """
text{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Helvetica,Arial,sans-serif;font-size:11px;fill:#1f2328}
.mono-s,.chip-text,.chip-none-text{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
.bg{fill:#ffffff}
.panel{fill:#ffffff;stroke:#d0d7de;stroke-width:1}
.strong{stroke:#0969da;stroke-width:1.5}
.sandbox{fill:#fbfbfc;stroke:#8c959f;stroke-width:1.2;stroke-dasharray:5 4}
.column{fill:#f6f8fa;stroke:#eaeef2}
.card{fill:#ffffff;stroke:#d0d7de}
.ring{fill:none;stroke:#0969da;stroke-width:2}
.h1{font-size:14px;font-weight:600}
.col-title{font-size:12px;font-weight:600}
.card-title{font-size:12px;font-weight:600}
.body{font-size:12px}
.muted{fill:#57606a;font-size:10.5px}
.hint{fill:#8c959f;font-size:9.5px}
.mono-s{font-size:10px}
.strong-text{font-weight:700}
.chip{fill:#ddf4ff;stroke:#54aeff;stroke-width:.8}
.chip-text{fill:#0969da;font-size:9px}
.chip-none{fill:none;stroke:#afb8c1;stroke-dasharray:3 2}
.chip-none-text{fill:#8c959f;font-size:9px}
.accent{fill:#0969da}
.small{font-size:10px}
.good{fill:#1a7f37}
.bad{fill:#cf222e;font-size:10px}
.warn{fill:#bc4c00;font-size:10px}
.bubble{fill:#fff8c5;stroke:#d4a72c;stroke-width:.8}
.bubble-fill{fill:#fff8c5;stroke:none}
.pointer{fill:#1f2328;stroke:#ffffff;stroke-width:1.2}
.pointer-label{font-size:10px;font-weight:600;fill:#1f2328}
.arrow{stroke:#d0d7de;stroke-width:1.6}
.arrow-on{stroke:#0969da;stroke-width:2.4}
.arrow-label{fill:#57606a;font-size:10px}
.tick{fill:#0969da}
.tick-pulse{fill:none;stroke:#0969da;stroke-width:1.5}
.slot{fill:#ffffff;stroke:#8c959f}
.slot-on{fill:#0969da;stroke:#0969da}
.lock{fill:#57606a}
.lock-shackle{fill:none;stroke:#57606a;stroke-width:1.3}
.result{fill:#dafbe1;stroke:#4ac26b;stroke-width:.8}
.pr{fill:#fbefff;stroke:#c297ff;stroke-width:1}
.pr-dot{fill:#8250df}
.pr-title{font-size:13px;font-weight:600;fill:#8250df}
.caption-bg{fill:#f6f8fa}
.caption{font-size:13px;font-weight:500}
.progress{fill:#0969da;opacity:.5}
"""

defs = ('<defs>'
        '<marker id="head" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">'
        '<path d="M0 0 L10 5 L0 10 Z" fill="#d0d7de"/></marker>'
        '<marker id="head-on" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse">'
        '<path d="M0 0 L10 5 L0 10 Z" fill="#0969da"/></marker>'
        '</defs>')

svg = (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {W} {H}" width="{W}" height="{H}" role="img" '
       f'aria-labelledby="title desc">'
       '<title id="title">How baton moves a card</title>'
       '<desc id="desc">A human moves a delegated card to Next. On its next tick the dispatcher reads the board, '
       'ignores a card without the agent label, claims the delegated card into In progress and starts a builder agent '
       'in a sandbox that holds no board or GitHub token. The agent commits on its own branch and reports its status '
       'and summary. The host pushes the branch, opens the pull request, comments on the card and moves it to In review.</desc>'
       f'<style>{STYLE}{"".join(css)}</style>{defs}{"".join(body)}</svg>\n')
output = Path(__file__).with_suffix(".svg")
output.write_text(svg)
print(f"{output}: {len(svg)} bytes")
