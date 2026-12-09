"""Génère les icônes d'IA Master (app, Android, web/PWA). Usage : python3 scripts/generate-icons.py"""
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parent.parent
INK = (22, 20, 15, 255)  # anthracite chaud de l'atelier
SIGNAL = (255, 90, 31, 255)  # vermillon
WHITE = (255, 255, 255, 255)
FONT = str(ROOT.parent.parent / "node_modules/@expo-google-fonts/space-grotesk/700Bold/SpaceGrotesk_700Bold.ttf")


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
    x, y = (size - w) / 2 - box[0], (size - h) / 2 - box[1] - h * 0.08
    d.text((x, y), "IA", font=font, fill=text_color)
    # Trait de crayon sous les lettres : la signature de l'atelier.
    bar_y = (size + h) / 2 + h * 0.04
    d.rectangle([(size - w) / 2, bar_y, (size + w) / 2, bar_y + max(1, h * 0.12)], fill=text_color)
    return img


images = ROOT / "assets" / "images"
public = ROOT / "public"
public.mkdir(exist_ok=True)

draw(1024, INK, SIGNAL, 0.42).save(images / "icon.png")
# Android adaptatif : le motif doit tenir dans la zone sûre (~66 % du centre).
draw(1024, None, SIGNAL, 0.30).save(images / "android-icon-foreground.png")
draw(1024, INK, WHITE, 0).save(images / "android-icon-background.png")
draw(1024, None, WHITE, 0.30).save(images / "android-icon-monochrome.png")
draw(512, None, SIGNAL, 0.42).save(images / "splash-icon.png")
draw(48, INK, SIGNAL, 0.42, rounded=True).save(images / "favicon.png")
draw(192, INK, SIGNAL, 0.42).save(public / "logo192.png")
draw(512, INK, SIGNAL, 0.42).save(public / "logo512.png")
print("Icônes générées.")
