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

def glyph_shield(d):
    polyline(d, [(0.30, 0.20), (0.70, 0.20), (0.70, 0.50), (0.62, 0.66), (0.50, 0.80),
                 (0.38, 0.66), (0.30, 0.50)], closed=True)


def glyph_plane(d):
    polyline(d, [(0.15, 0.50), (0.85, 0.15), (0.60, 0.85), (0.45, 0.55)], closed=True)
    line(d, [(0.45, 0.55), (0.85, 0.15)])


def glyph_gauge(d):
    w = int(S * STROKE)
    d.arc((0.18 * S, 0.22 * S, 0.82 * S, 0.86 * S), 180, 360, fill=WHITE, width=w)
    line(d, [(0.50, 0.58), (0.68, 0.36)])
    circle(d, 0.50, 0.58, 0.055)


def glyph_hourglass(d):
    polyline(d, [(0.30, 0.22), (0.70, 0.22), (0.50, 0.50), (0.70, 0.78), (0.30, 0.78),
                 (0.50, 0.50)], closed=True)
    line(d, [(0.24, 0.16), (0.76, 0.16)])
    line(d, [(0.24, 0.84), (0.76, 0.84)])


def glyph_flag(d):
    # A report flag: the pole, and a pennant hanging off its top.
    line(d, [(0.32, 0.18), (0.32, 0.82)])
    polyline(d, [(0.32, 0.22), (0.72, 0.34), (0.32, 0.50)])


def glyph_spark(d):
    # A four-point spark — the AI review.
    line(d, [(0.50, 0.18), (0.50, 0.82)])
    line(d, [(0.18, 0.50), (0.82, 0.50)])
    polyline(d, [(0.50, 0.30), (0.70, 0.50), (0.50, 0.70), (0.30, 0.50)], closed=True)


def glyph_clip(d):
    # A clipboard — the audit trail.
    polyline(d, [(0.28, 0.26), (0.28, 0.84), (0.72, 0.84), (0.72, 0.26)])
    polyline(d, [(0.40, 0.26), (0.40, 0.16), (0.60, 0.16), (0.60, 0.26)])
    line(d, [(0.38, 0.46), (0.62, 0.46)])
    line(d, [(0.38, 0.60), (0.62, 0.60)])
    line(d, [(0.38, 0.72), (0.54, 0.72)])


def glyph_stack(d):
    # Three stacked bars — the mass report count.
    line(d, [(0.24, 0.34), (0.76, 0.34)])
    line(d, [(0.24, 0.50), (0.76, 0.50)])
    line(d, [(0.24, 0.66), (0.76, 0.66)])


def glyph_dot(d):
    # A filled dot — the confidence band.
    circle(d, 0.50, 0.50, 0.26)


def glyph_hammer(d):
    # A gavel — punish.
    polyline(d, [(0.30, 0.30), (0.62, 0.18), (0.72, 0.40), (0.40, 0.52)], closed=True)
    line(d, [(0.52, 0.46), (0.30, 0.78)])


def glyph_alert(d):
    # A warning triangle — warn.
    polyline(d, [(0.50, 0.18), (0.84, 0.78), (0.16, 0.78)], closed=True)
    line(d, [(0.50, 0.40), (0.50, 0.60)])
    circle(d, 0.50, 0.69, 0.02)


def glyph_cross(d):
    # A cross — ignore.
    line(d, [(0.28, 0.28), (0.72, 0.72)])
    line(d, [(0.72, 0.28), (0.28, 0.72)])


def glyph_bubble(d):
    # A speech bubble — the report reason.
    polyline(d, [(0.22, 0.26), (0.78, 0.26), (0.78, 0.64), (0.46, 0.64), (0.34, 0.80), (0.34, 0.64), (0.22, 0.64)], closed=True)


def glyph_check(d):
    line(d, [(0.26, 0.52), (0.43, 0.69), (0.74, 0.32)])


def glyph_dash(d):
    line(d, [(0.27, 0.50), (0.73, 0.50)])


def glyph_plus(d):
    line(d, [(0.50, 0.24), (0.50, 0.76)])
    line(d, [(0.24, 0.50), (0.76, 0.50)])


def glyph_trash(d):
    line(d, [(0.24, 0.30), (0.76, 0.30)])
    line(d, [(0.42, 0.22), (0.58, 0.22)])
    line(d, [(0.42, 0.22), (0.42, 0.30)])
    line(d, [(0.58, 0.22), (0.58, 0.30)])
    polyline(d, [(0.31, 0.30), (0.35, 0.80), (0.65, 0.80), (0.69, 0.30)])
    line(d, [(0.44, 0.42), (0.45, 0.70)])
    line(d, [(0.56, 0.42), (0.55, 0.70)])


def glyph_chevron_left(d):
    line(d, [(0.60, 0.26), (0.36, 0.50), (0.60, 0.74)])


def glyph_chevron_right(d):
    line(d, [(0.40, 0.26), (0.64, 0.50), (0.40, 0.74)])


def glyph_home(d):
    line(d, [(0.18, 0.50), (0.50, 0.20), (0.82, 0.50)])
    polyline(d, [(0.30, 0.46), (0.30, 0.80), (0.70, 0.80), (0.70, 0.46)])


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
    'nyla_ai':        ((0x8b, 0x5c, 0xf6), (0x5b, 0x21, 0xb6), glyph_spark),
    'nyla_audit':     ((0x60, 0x7d, 0x8b), (0x37, 0x47, 0x4f), glyph_clip),
    'nyla_mass':      ((0xff, 0x6b, 0x6b), (0xc2, 0x2a, 0x2a), glyph_stack),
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
