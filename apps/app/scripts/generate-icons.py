"""Génère le logo d'IA Master et toutes ses icônes (app, Android, web/PWA). Usage : python3 scripts/generate-icons.py

Le logo, le « chef d'orchestre » : un point central qui pilote trois IA, reliées à lui par un trait.
Aucune dépendance : formes dessinées avec 4 × 4 échantillons par pixel de bord (bords lisses), PNG écrits avec zlib.
"""

import math
import struct
import zlib
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
INK = (22, 20, 15)  # anthracite chaud de l'atelier
SIGNAL = (255, 90, 31)  # vermillon
WHITE = (255, 255, 255)

# Géométrie, en multiples de la distance entre le centre et un point satellite.
CENTER_RADIUS = 0.44
DOT_RADIUS = 0.27
LINE_WIDTH = 0.16
SATELLITES = [(math.cos(math.radians(a)), math.sin(math.radians(a))) for a in (-90, 30, 150)]
# Le triangle pointe vers le haut : on le descend un peu pour qu'il paraisse centré.
DROP = 0.125
# Distance entre le milieu de l'image et le bord le plus éloigné du motif.
REACH = max(math.hypot(x, y + DROP) for x, y in SATELLITES) + DOT_RADIUS

CORNER = 0.22  # arrondi du carré anthracite, en fraction du côté
SAMPLES = 4


def geometry(size: int, reach: float):
    """Centre et unité (en pixels) d'un motif qui tient dans un cercle de rayon `reach` × `size`."""
    unit = reach * size / REACH
    return size / 2, size / 2 + DROP * unit, unit


def motif_distance(size: int, reach: float):
    """Distance signée (négative à l'intérieur) d'un point au motif."""
    cx, cy, unit = geometry(size, reach)
    ends = [(x * unit, y * unit) for x, y in SATELLITES]
    center, dot, half = CENTER_RADIUS * unit, DOT_RADIUS * unit, LINE_WIDTH * unit / 2

    def distance(px: float, py: float) -> float:
        x, y = px - cx, py - cy
        best = math.hypot(x, y) - center
        for ex, ey in ends:
            best = min(best, math.hypot(x - ex, y - ey) - dot)
            t = max(0.0, min(1.0, (x * ex + y * ey) / (unit * unit)))
            best = min(best, math.hypot(x - ex * t, y - ey * t) - half)
        return best

    return distance


def rounded_square_distance(size: int):
    half, radius = size / 2, size * CORNER

    def distance(px: float, py: float) -> float:
        qx, qy = abs(px - half) - (half - radius), abs(py - half) - (half - radius)
        return math.hypot(max(qx, 0.0), max(qy, 0.0)) + min(max(qx, qy), 0.0) - radius

    return distance


def coverage(size: int, distance) -> list:
    """Part de chaque pixel couverte par la forme (0 à 1), ligne par ligne."""
    steps = [(i + 0.5) / SAMPLES for i in range(SAMPLES)]
    result = []
    for y in range(size):
        row = [0.0] * size
        x = 0
        while x < size:
            d = distance(x + 0.5, y + 0.5)
            if abs(d) >= 0.75:
                # Loin d'un bord : les pixels voisins sont dans le même cas, inutile de les calculer.
                end = min(size, x + max(1, int(abs(d) - 0.75) + 1))
                if d < 0:
                    row[x:end] = [1.0] * (end - x)
                x = end
                continue
            inside = sum(distance(x + sx, y + sy) <= 0 for sy in steps for sx in steps)
            row[x] = inside / (SAMPLES * SAMPLES)
            x += 1
        result.append(row)
    return result


def write_png(path: Path, size: int, rows: list, alpha: bool) -> None:
    def chunk(kind: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))

    header = struct.pack(">IIBBBBB", size, size, 8, 6 if alpha else 2, 0, 0, 0)
    pixels = b"".join(b"\x00" + bytes(row) for row in rows)
    path.write_bytes(
        b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header) + chunk(b"IDAT", zlib.compress(pixels, 9)) + chunk(b"IEND", b"")
    )


def draw(path: Path, size: int, background=None, color=None, reach: float = 0, rounded: bool = False) -> None:
    """Écrit un PNG : fond facultatif (plein ou arrondi), puis motif facultatif."""
    empty = [[0.0] * size] * size
    full = [[1.0] * size] * size
    back = empty if not background else coverage(size, rounded_square_distance(size)) if rounded else full
    front = coverage(size, motif_distance(size, reach)) if color else empty
    # Un fond plein donne un PNG sans transparence (exigé par iOS pour l'icône de l'app).
    alpha = not background or rounded
    rows = []
    for back_row, front_row in zip(back, front):
        row = bytearray()
        for b, f in zip(back_row, front_row):
            under = b * (1 - f)
            a = f + under
            if a == 0:
                row += bytes(4 if alpha else 3)
                continue
            row += bytes(
                round(((color[i] * f if f else 0) + (background[i] * under if under else 0)) / a) for i in range(3)
            )
            if alpha:
                row.append(round(a * 255))
        rows.append(row)
    write_png(path, size, rows, alpha)


def write_svg(path: Path, size: int = 1024, reach: float = 0.37) -> None:
    cx, cy, unit = geometry(size, reach)
    ink, signal = ("#%02X%02X%02X" % c for c in (INK, SIGNAL))
    ends = [(cx + x * unit, cy + y * unit) for x, y in SATELLITES]
    lines = "".join(f"M{cx:.1f} {cy:.1f}L{x:.1f} {y:.1f}" for x, y in ends)
    dots = "".join(f'    <circle cx="{x:.1f}" cy="{y:.1f}" r="{DOT_RADIUS * unit:.1f}"/>\n' for x, y in ends)
    path.write_text(
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {size} {size}">\n'
        f"  <title>IA Master</title>\n"
        f'  <rect width="{size}" height="{size}" rx="{size * CORNER:.1f}" fill="{ink}"/>\n'
        f'  <path d="{lines}" stroke="{signal}" stroke-width="{LINE_WIDTH * unit:.1f}" stroke-linecap="round"/>\n'
        f'  <g fill="{signal}">\n'
        f'    <circle cx="{cx:.1f}" cy="{cy:.1f}" r="{CENTER_RADIUS * unit:.1f}"/>\n'
        f"{dots}"
        f"  </g>\n"
        f"</svg>\n",
        encoding="utf-8",
    )


def main() -> None:
    images = ROOT / "assets" / "images"
    icons = ROOT / "public" / "icons"
    icons.mkdir(parents=True, exist_ok=True)

    write_svg(images / "logo.svg")
    # `reach` : rayon du cercle occupé par le motif, en fraction du côté de l'image.
    draw(images / "icon.png", 1024, INK, SIGNAL, 0.38)
    draw(images / "favicon.png", 48, INK, SIGNAL, 0.41, rounded=True)
    # Android adaptatif : le motif tient dans la zone sûre (cercle de 66 % de diamètre au plus).
    draw(images / "android-icon-foreground.png", 1024, color=SIGNAL, reach=0.30)
    draw(images / "android-icon-background.png", 1024, background=INK)
    draw(images / "android-icon-monochrome.png", 1024, color=WHITE, reach=0.30)
    # Écran de démarrage et écran de chargement : motif seul, le fond vient de l'app.
    draw(images / "splash-icon.png", 512, color=SIGNAL, reach=0.46)
    # Web : changer ces noms force les navigateurs à oublier l'ancien logo.
    draw(icons / "ia-master-192.png", 192, INK, SIGNAL, 0.39, rounded=True)
    draw(icons / "ia-master-512.png", 512, INK, SIGNAL, 0.39, rounded=True)
    # Maskable : motif dans le cercle central de 80 % de diamètre, fond jusqu'aux bords.
    draw(icons / "ia-master-maskable-512.png", 512, INK, SIGNAL, 0.36)
    # iOS arrondit lui-même les coins et noircit la transparence : fond plein.
    draw(icons / "apple-touch-icon.png", 180, INK, SIGNAL, 0.39)
    print("Icônes générées.")


if __name__ == "__main__":
    main()
