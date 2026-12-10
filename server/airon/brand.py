"""Identidade visual do A.RION: o robozinho "Rion".

Cabeça creme arredondada com antena, viseira escura e olhos ciano que brilham, sobre um quadrado grafite.
É o mesmo personagem que aparece animado no app (mobile/src/components/Robot.tsx).

    python -m airon.brand            gera os ícones do app do celular (mobile/assets) e uma prévia
"""
from __future__ import annotations

import io
from pathlib import Path

CREAM = (243, 238, 228)
CREAM_SHADE = (216, 208, 194)
VISOR = (17, 24, 23)
GLOW = (94, 242, 208)
TILE_TOP = (54, 50, 45)
TILE_BOTTOM = (22, 21, 19)


def _gradient(size: int, top: tuple, bottom: tuple):
    from PIL import Image

    image = Image.new("RGB", (1, size))
    for y in range(size):
        t = y / max(size - 1, 1)
        image.putpixel((0, y), tuple(int(a + (b - a) * t) for a, b in zip(top, bottom)))
    return image.resize((size, size))


def _robot(big: int, scale: float, mono: bool = False):
    """A cabeça do robô numa camada transparente de big x big (scale = tamanho relativo ao quadro)."""
    from PIL import Image, ImageDraw, ImageFilter

    layer = Image.new("RGBA", (big, big), (0, 0, 0, 0))
    glow = Image.new("RGBA", (big, big), (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)
    g = ImageDraw.Draw(glow)

    def P(x: float, y: float) -> tuple[float, float]:  # coordenadas 0..1 centradas, com escala
        return (big * (0.5 + (x - 0.5) * scale), big * (0.5 + (y - 0.5) * scale))

    def box(cx: float, cy: float, w: float, h: float) -> tuple[float, float, float, float]:
        x0, y0 = P(cx - w / 2, cy - h / 2)
        x1, y1 = P(cx + w / 2, cy + h / 2)
        return (x0, y0, x1, y1)

    def r(v: float) -> int:
        return int(big * v * scale)

    white = (255, 255, 255, 255)
    head = white if mono else CREAM + (255,)
    shade = white if mono else CREAM_SHADE + (255,)
    # orelhas e antena
    for side in (-1, 1):
        d.rounded_rectangle(box(0.5 + side * 0.315, 0.575, 0.075, 0.18), radius=r(0.03), fill=shade)
    d.rounded_rectangle(box(0.5, 0.27, 0.028, 0.13), radius=r(0.014), fill=shade)
    bulb = box(0.5, 0.195, 0.1, 0.1)
    # cabeça (com uma faixa mais escura embaixo, para dar volume)
    d.rounded_rectangle(box(0.5, 0.585, 0.6, 0.47), radius=r(0.16), fill=shade)
    d.rounded_rectangle(box(0.5, 0.57, 0.6, 0.44), radius=r(0.155), fill=head)
    if mono:  # silhueta branca com os olhos vazados
        from PIL import ImageChops

        d.ellipse(bulb, fill=white)
        cut = Image.new("L", (big, big), 0)
        c = ImageDraw.Draw(cut)
        for side in (-1, 1):
            c.rounded_rectangle(box(0.5 + side * 0.1, 0.55, 0.078, 0.125), radius=r(0.039), fill=255)
        layer.putalpha(ImageChops.subtract(layer.getchannel("A"), cut))
        return layer
    # viseira, olhos, sorriso e a luz da antena (com brilho)
    d.rounded_rectangle(box(0.5, 0.565, 0.47, 0.28), radius=r(0.1), fill=VISOR + (255,))
    eyes = [box(0.5 + side * 0.1, 0.55, 0.078, 0.125) for side in (-1, 1)]
    for e in eyes:
        g.rounded_rectangle(e, radius=r(0.039), fill=GLOW + (230,))
    g.ellipse(bulb, fill=GLOW + (230,))
    glow = glow.filter(ImageFilter.GaussianBlur(big * 0.028 * scale))
    out = Image.alpha_composite(glow, layer)
    d = ImageDraw.Draw(out)
    for e in eyes:
        d.rounded_rectangle(e, radius=r(0.039), fill=GLOW + (255,))
        # reflexo
        x0, y0, x1, y1 = e
        w = x1 - x0
        d.ellipse((x0 + w * 0.22, y0 + w * 0.25, x0 + w * 0.5, y0 + w * 0.55), fill=(230, 255, 248, 210))
    d.arc(box(0.5, 0.6, 0.12, 0.07), start=20, end=160, fill=GLOW + (255,), width=max(1, r(0.016)))
    d.ellipse(bulb, fill=GLOW + (255,))
    bx0, by0, bx1, by1 = bulb
    bw = bx1 - bx0
    d.ellipse((bx0 + bw * 0.25, by0 + bw * 0.2, bx0 + bw * 0.5, by0 + bw * 0.45), fill=(230, 255, 248, 220))
    return out


def draw_icon(size: int, variant: str = "any") -> bytes:
    """variant: any (quadrado arredondado), maskable (preenche tudo, robô na área segura), foreground /
    background / monochrome (ícone adaptativo do Android)."""
    from PIL import Image, ImageDraw

    scale = 4
    big = size * scale
    if variant == "background":
        image = _gradient(big, TILE_TOP, TILE_BOTTOM).convert("RGBA")
    elif variant == "foreground":
        image = _robot(big, 0.62)
    elif variant == "monochrome":
        image = _robot(big, 0.62, mono=True)
    elif variant == "maskable":
        image = _gradient(big, TILE_TOP, TILE_BOTTOM).convert("RGBA")
        image = Image.alpha_composite(image, _robot(big, 0.74))
    else:
        tile = _gradient(big, TILE_TOP, TILE_BOTTOM).convert("RGBA")
        mask = Image.new("L", (big, big), 0)
        pad = int(big * 0.04)
        ImageDraw.Draw(mask).rounded_rectangle((pad, pad, big - pad, big - pad), radius=int(big * 0.235), fill=255)
        image = Image.new("RGBA", (big, big), (0, 0, 0, 0))
        image.paste(tile, (0, 0), mask)
        image = Image.alpha_composite(image, _robot(big, 0.9))
    out = io.BytesIO()
    image.resize((size, size), Image.LANCZOS).save(out, format="PNG")
    return out.getvalue()


def export_mobile_assets(assets: Path) -> list[Path]:
    files = {
        "icon.png": (1024, "any"),
        "favicon.png": (48, "any"),
        "android-icon-foreground.png": (432, "foreground"),
        "android-icon-background.png": (432, "background"),
        "android-icon-monochrome.png": (432, "monochrome"),
        "splash-icon.png": (512, "any"),
    }
    written = []
    for name, (size, variant) in files.items():
        path = assets / name
        if name == "splash-icon.png" and not path.exists():
            continue
        path.write_bytes(draw_icon(size, variant))
        written.append(path)
    return written


if __name__ == "__main__":
    import sys

    root = Path(__file__).resolve().parents[2]
    for p in export_mobile_assets(root / "mobile" / "assets"):
        print("gerado", p)
    if len(sys.argv) > 1:
        Path(sys.argv[1]).write_bytes(draw_icon(512, "any"))
        print("prévia", sys.argv[1])
