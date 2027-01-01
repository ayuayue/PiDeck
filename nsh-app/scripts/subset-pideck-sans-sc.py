#!/usr/bin/env python3
"""Subset Noto Sans SC (variable) into PiDeck's bundled static CJK weights.

Usage:
    python scripts/subset-pideck-sans-sc.py /path/to/NotoSansSC[wght].ttf

Source font (SIL OFL 1.1):
    https://github.com/google/fonts/tree/main/ofl/notosanssc
    (raw: ofl/notosanssc/NotoSansSC[wght].ttf)

Requires `fonttools` and `brotli` (`pip install fonttools brotli`).

Writes `assets/fonts/PiDeckSansSC-{Regular,Medium,SemiBold,Bold}.woff2` and
renames the family to "PiDeck Sans SC" (the upstream copyright reserves the
name "Source", which this subset does not use).
"""

from __future__ import annotations

import sys
from pathlib import Path

from fontTools import subset
from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont

FAMILY = "PiDeck Sans SC"
WEIGHTS = [(400, "Regular"), (500, "Medium"), (600, "SemiBold"), (700, "Bold")]

# Punctuation, symbols and units beyond GB2312 that show up in PiDeck UI copy.
EXTRA = (
    "·—–•…‘’“”′″〈〉《》「」『』【】〔〕、。，；：？！（）～￥％×÷±≈≠≤≥∞"
    "→←↑↓↔⇒⇔✓✔✕✖⚠⚡☑☐☒●○◐◑◆◇■□▲△▼▽★☆♠♣♥♦№°℃℉§¶†‡™©®〇々〆"
)


def gb2312_chars() -> set[str]:
    chars: set[str] = set()
    for hi in range(0xA1, 0xF8):
        for lo in range(0xA1, 0xFF):
            try:
                chars.add(bytes((hi, lo)).decode("gb2312"))
            except UnicodeDecodeError:
                continue
    return chars


def build_codepoints() -> list[int]:
    cps = {ord(c) for c in gb2312_chars()}
    cps.update(range(0x20, 0x7F))  # ASCII printable
    cps.update(range(0x3000, 0x3040))  # CJK symbols & punctuation
    cps.update(range(0xFF01, 0xFF5F))  # fullwidth forms
    cps.update(ord(c) for c in EXTRA)
    return sorted(cps)


def subset_variable(source: Path) -> TTFont:
    options = subset.Options()
    options.layout_features = ["*"]
    options.name_IDs = ["*"]
    options.name_legacy = True
    options.name_languages = ["*"]
    options.notdef_outline = True
    options.recommended_glyphs = True
    font = TTFont(source)
    subsetter = subset.Subsetter(options=options)
    subsetter.populate(unicodes=build_codepoints())
    subsetter.subset(font)
    return font


def rename(font: TTFont, style: str, weight: int) -> None:
    name = font["name"]
    full = f"{FAMILY} {style}"
    postscript = f"PiDeckSansSC-{style}"
    values = {
        1: FAMILY,
        2: style,
        3: f"{postscript};{weight}",
        4: full,
        6: postscript,
        16: FAMILY,
        17: style,
        21: FAMILY,
        22: style,
    }
    kept = []
    for rec in name.names:
        if rec.nameID in values and (rec.platformID, rec.platEncID, rec.langID) not in {(3, 1, 0x409), (1, 0, 0)}:
            continue
        kept.append(rec)
    name.names = kept
    for nid, value in values.items():
        name.setName(value, nid, 3, 1, 0x409)
        name.setName(value, nid, 1, 0, 0)

    os2 = font["OS/2"]
    os2.usWeightClass = weight
    if weight == 700:
        os2.fsSelection = (os2.fsSelection & ~0x40) | 0x20
    elif weight == 400:
        os2.fsSelection = (os2.fsSelection & ~0x20) | 0x40
    else:
        os2.fsSelection = os2.fsSelection & ~(0x20 | 0x40)
    head = font["head"]
    if weight == 700:
        head.macStyle |= 0x01
    else:
        head.macStyle &= ~0x01


def main() -> int:
    if len(sys.argv) != 2:
        print(__doc__)
        return 2
    source = Path(sys.argv[1]).expanduser()
    if not source.is_file():
        print(f"source font not found: {source}", file=sys.stderr)
        return 1

    out_dir = Path(__file__).resolve().parent.parent / "assets" / "fonts"
    out_dir.mkdir(parents=True, exist_ok=True)

    subset_font = subset_variable(source)
    tmp = out_dir / ".PiDeckSansSC-VF-subset.ttf"
    subset_font.save(tmp)
    try:
        for weight, style in WEIGHTS:
            font = TTFont(tmp)
            inst = instantiateVariableFont(font, {"wght": weight}, inplace=True, updateFontNames=False)
            rename(inst, style, weight)
            inst.flavor = "woff2"
            out = out_dir / f"PiDeckSansSC-{style}.woff2"
            inst.save(out)
            print(f"{out.name}: {out.stat().st_size / 1024:.0f} KB")
    finally:
        tmp.unlink(missing_ok=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
