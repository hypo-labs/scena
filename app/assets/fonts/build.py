"""Cuts the app's fonts from the variable fonts of the web app, so both draw the same letters.

GPUI picks a font by family, weight and style, and cannot set the axes of a variable font. Each
weight is therefore its own file, and Fraunces is cut twice: for titles and, with the optical size
of large type, for the one large line on the start screen. SOFT and WONK are those of
`web/src/theme.css`.

    pip install fonttools brotli
    python3 app/assets/fonts/build.py        # from the repository root
"""
from pathlib import Path

from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont

HERE = Path(__file__).parent
WEB = HERE.parents[2] / "web" / "src" / "assets"
SOFT = {"SOFT": 85, "WONK": 1}
STYLES = {400: "Regular", 500: "Medium", 600: "SemiBold", 700: "Bold"}

# (source, file, family, weight class, italic, axes)
CUTS = [
    *[("instrument-sans", f"instrument-sans-{w}", "Instrument Sans", w, False, {"wght": w})
      for w in (400, 500, 600, 700)],
    # The web sets titles at 550 and strong ones at 650.
    ("fraunces", "fraunces-500", "Fraunces", 500, False, {"opsz": 20, "wght": 550, **SOFT}),
    ("fraunces", "fraunces-600", "Fraunces", 600, False, {"opsz": 20, "wght": 650, **SOFT}),
    ("fraunces", "fraunces-display-500", "Fraunces Display", 500, False,
     {"opsz": 40, "wght": 550, **SOFT}),
    ("fraunces", "fraunces-display-600", "Fraunces Display", 600, False,
     {"opsz": 40, "wght": 650, **SOFT}),
    ("fraunces-italic", "fraunces-display-500-italic", "Fraunces Display", 500, True,
     {"opsz": 40, "wght": 550}),
]


def cut(source, file, family, weight, italic, axes):
    font = TTFont(WEB / f"{source}.woff2")
    font = instantiateVariableFont(font, axes, inplace=True)
    style = STYLES[weight] + (" Italic" if italic else "")
    postscript = f"{family}-{style}".replace(" ", "")
    names = {1: family, 2: style, 3: postscript, 4: f"{family} {style}", 6: postscript,
             16: family, 17: style}
    table = font["name"]
    table.names = [n for n in table.names if n.nameID not in (*names, 21, 22, 25)]
    for name_id, text in names.items():
        table.setName(text, name_id, 3, 1, 0x409)
        table.setName(text, name_id, 1, 0, 0)
    font["OS/2"].usWeightClass = weight
    # Bit 0 italic, bit 5 bold, bit 6 regular.
    font["OS/2"].fsSelection = (1 if italic else 0) | (0 if italic else 64)
    font["head"].macStyle = 2 if italic else 0
    if "STAT" in font:
        del font["STAT"]
    font.flavor = None
    font.save(HERE / f"{file}.ttf")
    print(f"{file}.ttf")


for one in CUTS:
    cut(*one)
