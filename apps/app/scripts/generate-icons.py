"""Génère les icônes d'IA Master (app, Android, web/PWA). Usage : python3 scripts/generate-icons.py"""
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parent.parent
BLUE = (60, 135, 247, 255)
WHITE = (255, 255, 255, 255)
FONT = "/usr/share/fonts/opentype/inter/Inter-Bold.otf"


def draw(size: int, background, text_color, scale: float, rounded: bool = False) -> Image.Image:
    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    if background:
        if rounded:
            d.rounded_rectangle([0, 0, size - 1, size - 1], radius=int(size * 0.22), fill=background)
        else:
            d.rectangle([0, 0, size, size], fill=background)
    if scale <= 0:
        return img
    font = ImageFont.truetype(FONT, int(size * scale))
    box = d.textbbox((0, 0), "IA", font=font)
    w, h = box[2] - box[0], box[3] - box[1]
    d.text(((size - w) / 2 - box[0], (size - h) / 2 - box[1]), "IA", font=font, fill=text_color)
    return img


images = ROOT / "assets" / "images"
public = ROOT / "public"
public.mkdir(exist_ok=True)

draw(1024, BLUE, WHITE, 0.42).save(images / "icon.png")
# Android adaptatif : le motif doit tenir dans la zone sûre (~66 % du centre).
draw(1024, None, WHITE, 0.30).save(images / "android-icon-foreground.png")
draw(1024, BLUE, WHITE, 0).save(images / "android-icon-background.png")
draw(1024, None, WHITE, 0.30).save(images / "android-icon-monochrome.png")
draw(512, None, WHITE, 0.42).save(images / "splash-icon.png")
draw(48, BLUE, WHITE, 0.42, rounded=True).save(images / "favicon.png")
draw(192, BLUE, WHITE, 0.42).save(public / "logo192.png")
draw(512, BLUE, WHITE, 0.42).save(public / "logo512.png")
print("Icônes générées.")
