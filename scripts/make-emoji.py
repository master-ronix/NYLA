#!/usr/bin/env python3
"""Generate NYLA's emoji set — white line glyphs and coloured badges, 256x256 RGBA.

Matches the design language of BARD's emoji: a monochrome line glyph for a control, and a
rounded-square coloured badge carrying a white line glyph for an identity/axis row.
"""
import os
from PIL import Image, ImageDraw

S = 1024          # supersampled canvas
OUT = 256
STROKE = 0.085    # fraction of the canvas
WHITE = (255, 255, 255, 255)


def blank():
    return Image.new('RGBA', (S, S), (0, 0, 0, 0))


def cap(draw, x, y, r):
    draw.ellipse((x - r, y - r, x + r, y + r), fill=WHITE)


def line(draw, pts, width=STROKE):
    w = int(S * width)
    p = [(x * S, y * S) for x, y in pts]
    draw.line(p, fill=WHITE, width=w, joint='curve')
    r = w / 2
    cap(draw, *p[0], r)
    cap(draw, *p[-1], r)


def polyline(draw, pts, width=STROKE, closed=False):
    line(draw, list(pts) + ([pts[0]] if closed else []), width)


def circle(draw, cx, cy, r, width=None):
    if width is None:
        draw.ellipse(((cx - r) * S, (cy - r) * S, (cx + r) * S, (cy + r) * S), fill=WHITE)
    else:
        w = int(S * width)
        draw.ellipse(((cx - r) * S, (cy - r) * S, (cx + r) * S, (cy + r) * S), outline=WHITE, width=w)


# ---------------------------------------------------------------- glyphs
#
# 2026-12-29 — the set is redrawn on one grid: a 0.18-0.82 optical box, one stroke weight (0.08),
# round caps and joins, and one meaning per icon. Every glyph is a stroke drawing, never a filled
# blob, so the set reads as one family at 20 px and at 128 px alike.

BOX_LO, BOX_HI = 0.18, 0.82


def glyph_shield(d):
    """Quarantine role — a shield: the member is held, not banned."""
    polyline(d, [(0.50, 0.14), (0.80, 0.24), (0.80, 0.50), (0.72, 0.68), (0.50, 0.86),
                 (0.28, 0.68), (0.20, 0.50), (0.20, 0.24)], closed=True)


def glyph_plane(d):
    """Log webhook — a paper plane: NYLA posts the log out to the webhook."""
    polyline(d, [(0.14, 0.52), (0.86, 0.16), (0.58, 0.86), (0.46, 0.56)], closed=True)
    line(d, [(0.46, 0.56), (0.86, 0.16)])


def glyph_gauge(d):
    """Threshold — a gauge: the heat band a member crosses."""
    w = int(S * STROKE)
    d.arc((0.16 * S, 0.22 * S, 0.84 * S, 0.90 * S), 180, 360, fill=WHITE, width=w)
    line(d, [(0.50, 0.62), (0.68, 0.38)])
    circle(d, 0.50, 0.62, 0.055)


def glyph_hourglass(d):
    """Cooldown — an hourglass: heat decays with time."""
    line(d, [(0.26, 0.16), (0.74, 0.16)])
    line(d, [(0.26, 0.84), (0.74, 0.84)])
    polyline(d, [(0.32, 0.16), (0.68, 0.16), (0.52, 0.50), (0.68, 0.84), (0.32, 0.84),
                 (0.48, 0.50)], closed=True)


def glyph_flag(d):
    """Review channel — a flag: where a report is raised for a moderator."""
    line(d, [(0.30, 0.14), (0.30, 0.86)])
    polyline(d, [(0.30, 0.20), (0.76, 0.34), (0.30, 0.48)], closed=True)


def glyph_document(d):
    """Context — a document: the messages read around the report."""
    polyline(d, [(0.28, 0.14), (0.60, 0.14), (0.74, 0.30), (0.74, 0.86), (0.28, 0.86)], closed=True)
    line(d, [(0.60, 0.14), (0.60, 0.30), (0.74, 0.30)])
    line(d, [(0.38, 0.46), (0.64, 0.46)])
    line(d, [(0.38, 0.60), (0.64, 0.60)])
    line(d, [(0.38, 0.74), (0.54, 0.74)])


def glyph_clip(d):
    """Audit channel — a clipboard: the record of what a moderator did."""
    polyline(d, [(0.26, 0.26), (0.26, 0.86), (0.74, 0.86), (0.74, 0.26)], closed=False)
    polyline(d, [(0.38, 0.26), (0.38, 0.14), (0.62, 0.14), (0.62, 0.26)], closed=False)
    line(d, [(0.36, 0.48), (0.64, 0.48)])
    line(d, [(0.36, 0.62), (0.64, 0.62)])
    line(d, [(0.36, 0.74), (0.54, 0.74)])


def glyph_bars(d):
    """Mass report — three rising bars: how many members reported one message."""
    line(d, [(0.30, 0.80), (0.30, 0.56)])
    line(d, [(0.50, 0.80), (0.50, 0.40)])
    line(d, [(0.70, 0.80), (0.70, 0.24)])


def glyph_dot(d):
    """Confidence band — one filled dot, in the band's colour."""
    circle(d, 0.50, 0.50, 0.28)


def glyph_hammer(d):
    """Punish — a gavel: the moderator's decision."""
    line(d, [(0.52, 0.24), (0.76, 0.48)], 0.17)
    line(d, [(0.62, 0.54), (0.30, 0.84)], 0.09)
    line(d, [(0.24, 0.86), (0.52, 0.86)], 0.09)


def glyph_alert(d):
    """Warn — a warning triangle."""
    polyline(d, [(0.50, 0.16), (0.86, 0.80), (0.14, 0.80)], closed=True)
    line(d, [(0.50, 0.38), (0.50, 0.58)])
    circle(d, 0.50, 0.69, 0.028)


def glyph_cross(d):
    """Ignore — a cross: no action taken."""
    line(d, [(0.26, 0.26), (0.74, 0.74)])
    line(d, [(0.74, 0.26), (0.26, 0.74)])


def glyph_bubble(d):
    """The report reason — a speech bubble with the member's words."""
    polyline(d, [(0.20, 0.22), (0.80, 0.22), (0.80, 0.66), (0.44, 0.66), (0.28, 0.84),
                 (0.28, 0.66), (0.20, 0.66)], closed=True)
    line(d, [(0.32, 0.38), (0.68, 0.38)])
    line(d, [(0.32, 0.52), (0.56, 0.52)])


def glyph_check(d):
    """On — a tick."""
    line(d, [(0.24, 0.52), (0.42, 0.70), (0.76, 0.30)])


def glyph_dash(d):
    """Off — a dash."""
    line(d, [(0.28, 0.50), (0.72, 0.50)])


def glyph_plus(d):
    """Add — a plus."""
    line(d, [(0.50, 0.22), (0.50, 0.78)])
    line(d, [(0.22, 0.50), (0.78, 0.50)])


def glyph_trash(d):
    """Delete — a bin."""
    line(d, [(0.22, 0.30), (0.78, 0.30)])
    polyline(d, [(0.40, 0.30), (0.40, 0.18), (0.60, 0.18), (0.60, 0.30)], closed=False)
    polyline(d, [(0.30, 0.30), (0.36, 0.84), (0.64, 0.84), (0.70, 0.30)], closed=False)
    line(d, [(0.44, 0.44), (0.45, 0.70)])
    line(d, [(0.56, 0.44), (0.55, 0.70)])


def glyph_chevron_left(d):
    line(d, [(0.60, 0.24), (0.36, 0.50), (0.60, 0.76)])


def glyph_chevron_right(d):
    line(d, [(0.40, 0.24), (0.64, 0.50), (0.40, 0.76)])


def glyph_home(d):
    """Home — a house."""
    line(d, [(0.16, 0.50), (0.50, 0.18), (0.84, 0.50)])
    polyline(d, [(0.28, 0.44), (0.28, 0.82), (0.72, 0.82), (0.72, 0.44)], closed=False)


# ---------------------------------------------------------------- composition

def badge(top, bottom):
    """A rounded square with a vertical gradient, inset so Discord's circle crop keeps it whole."""
    img = Image.new('RGBA', (S, S), (0, 0, 0, 0))
    grad = Image.new('RGBA', (S, S))
    gd = ImageDraw.Draw(grad)
    for y in range(S):
        t = y / (S - 1)
        gd.line([(0, y), (S, y)], fill=(
            int(top[0] + (bottom[0] - top[0]) * t),
            int(top[1] + (bottom[1] - top[1]) * t),
            int(top[2] + (bottom[2] - top[2]) * t),
            255,
        ))
    mask = Image.new('L', (S, S), 0)
    md = ImageDraw.Draw(mask)
    inset = int(S * 0.045)
    md.rounded_rectangle((inset, inset, S - inset, S - inset), radius=int(S * 0.24), fill=255)
    img.paste(grad, (0, 0), mask)
    # A 1 px inner rim, white at 12%: the badge reads as a finished tile at small sizes.
    rim = Image.new('RGBA', (S, S), (0, 0, 0, 0))
    rd = ImageDraw.Draw(rim)
    rd.rounded_rectangle(
        (inset, inset, S - inset, S - inset),
        radius=int(S * 0.24),
        outline=(255, 255, 255, 30),
        width=max(2, int(S * 0.012)),
    )
    img.alpha_composite(rim)
    return img


def finish(img, name, outdir):
    out = img.resize((OUT, OUT), Image.LANCZOS)
    out.save(os.path.join(outdir, f'{name}.png'), 'PNG', optimize=True)
    return out


BADGES = {
    'nyla_role':      ((0xf0, 0x30, 0x7a), (0xa8, 0x00, 0x50), glyph_shield),
    'nyla_webhook':   ((0x4a, 0x8d, 0xff), (0x1d, 0x4e, 0xd8), glyph_plane),
    'nyla_threshold': ((0xff, 0xb0, 0x2e), (0xe0, 0x7a, 0x00), glyph_gauge),
    'nyla_cooldown':  ((0x2c, 0xc4, 0xc0), (0x0b, 0x8a, 0x8a), glyph_hourglass),
    'nyla_review':    ((0xed, 0x42, 0x45), (0xa8, 0x1f, 0x22), glyph_flag),
    'nyla_ai':        ((0x8b, 0x5c, 0xf6), (0x5b, 0x21, 0xb6), glyph_document),
    'nyla_audit':     ((0x60, 0x7d, 0x8b), (0x37, 0x47, 0x4f), glyph_clip),
    'nyla_mass':      ((0xff, 0x6b, 0x6b), (0xc2, 0x2a, 0x2a), glyph_bars),
    'nyla_conf_red':    ((0xed, 0x42, 0x45), (0xa8, 0x1f, 0x22), glyph_dot),
    'nyla_conf_orange': ((0xff, 0x9a, 0x2e), (0xd0, 0x66, 0x00), glyph_dot),
    'nyla_conf_yellow': ((0xf5, 0xd0, 0x3f), (0xc9, 0x9a, 0x00), glyph_dot),
    'nyla_conf_green':  ((0x3f, 0xd0, 0x6a), (0x1e, 0x8a, 0x3e), glyph_dot),
    'nyla_punish':      ((0xd0, 0x2b, 0x3a), (0x8c, 0x14, 0x24), glyph_hammer),
    'nyla_warn':        ((0xf0, 0xa2, 0x1e), (0xb3, 0x6a, 0x00), glyph_alert),
    'nyla_ignore':      ((0x6b, 0x7c, 0x93), (0x3a, 0x47, 0x5a), glyph_cross),
    'nyla_reason':      ((0x8b, 0x5c, 0xf6), (0x5b, 0x21, 0xb6), glyph_bubble),
}

MONO = {
    'nyla_toggle_on':  glyph_check,
    'nyla_toggle_off': glyph_dash,
    'nyla_add':        glyph_plus,
    'nyla_delete':     glyph_trash,
    'nyla_prev':       glyph_chevron_left,
    'nyla_next':       glyph_chevron_right,
    'nyla_home':       glyph_home,
}


BADGE_GLYPH_SCALE = 0.80


def scaled_glyph(glyph, scale):
    """Draw the glyph on its own canvas and scale it about the centre, so a badge keeps a margin."""
    layer = blank()
    glyph(ImageDraw.Draw(layer))
    inner = int(S * scale)
    small = layer.resize((inner, inner), Image.LANCZOS)
    out = blank()
    off = (S - inner) // 2
    out.alpha_composite(small, (off, off))
    return out


def main(outdir):
    os.makedirs(outdir, exist_ok=True)
    made = []
    for name, (top, bottom, glyph) in BADGES.items():
        img = badge(top, bottom)
        img.alpha_composite(scaled_glyph(glyph, BADGE_GLYPH_SCALE))
        made.append(finish(img, name, outdir))
    for name, glyph in MONO.items():
        img = blank()
        d = ImageDraw.Draw(img)
        glyph(d)
        made.append(finish(img, name, outdir))
    print(f'{len(made)} icons written to {outdir}')


if __name__ == '__main__':
    import sys
    main(sys.argv[1] if len(sys.argv) > 1 else 'assets/emoji')
