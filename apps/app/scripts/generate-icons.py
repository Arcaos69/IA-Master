"""Génère le logo d'IA Master et toutes ses icônes (app, Android, web/PWA). Usage : python3 scripts/generate-icons.py

Le logo : un M crème et, posé dans son creux, un point vermillon, la baguette du chef d'orchestre.
Le même dessin est repris dans src/app/+html.tsx (écran d'ouverture du web) : les garder identiques.
Aucune dépendance : formes dessinées avec 4 × 4 échantillons par pixel de bord (bords lisses), PNG écrits avec zlib.
"""

import math
import struct
import zlib
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
INK = (22, 20, 15)  # anthracite chaud de l'atelier
CREAM = (244, 239, 228)
SIGNAL = (255, 90, 31)  # vermillon
WHITE = (255, 255, 255)

# Géométrie dans un repère de 512 × 512, origine en haut à gauche.
GRID = 512
M_POINTS = [
    (122, 382), (122, 148), (256, 276), (390, 148), (390, 382),
    (328, 382), (328, 276.7), (256, 345.4), (184, 276.7), (184, 382),
]
M_ROUND = 8  # le polygone est élargi d'autant, avec des coins ronds
DOT_CENTER = (256, 164)
DOT_RADIUS = 44
REACH = 196  # le motif tient dans ce rayon autour du centre
CORNER = 116  # arrondi du carré anthracite
SAMPLES = 4


def placer(size: int, zoom: float):
    """Passage d'un pixel de l'image au repère ; `zoom` agrandit le motif autour du centre."""
    scale = size * zoom / GRID

    def repere(px: float, py: float):
        return (px - size / 2) / scale + GRID / 2, (py - size / 2) / scale + GRID / 2

    return repere, scale


def m_distance(size: int, zoom: float):
    """Distance signée (négative à l'intérieur), en pixels, d'un point au M."""
    repere, scale = placer(size, zoom)
    edges = list(zip(M_POINTS, M_POINTS[1:] + M_POINTS[:1]))

    def distance(px: float, py: float) -> float:
        x, y = repere(px, py)
        best, inside = math.inf, False
        for (ax, ay), (bx, by) in edges:
            dx, dy = bx - ax, by - ay
            t = max(0.0, min(1.0, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy)))
            best = min(best, math.hypot(x - ax - dx * t, y - ay - dy * t))
            if (ay > y) != (by > y) and x < ax + (y - ay) * dx / dy:
                inside = not inside
        return ((-best if inside else best) - M_ROUND) * scale

    return distance


def dot_distance(size: int, zoom: float):
    repere, scale = placer(size, zoom)

    def distance(px: float, py: float) -> float:
        x, y = repere(px, py)
        return (math.hypot(x - DOT_CENTER[0], y - DOT_CENTER[1]) - DOT_RADIUS) * scale

    return distance


def rounded_square_distance(size: int):
    half, radius = size / 2, size * CORNER / GRID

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


def draw(path: Path, size: int, background=None, m=None, dot=None, zoom: float = 1, rounded: bool = False) -> None:
    """Écrit un PNG : fond facultatif (plein ou arrondi), puis le M et le point, chacun facultatif."""
    layers = []
    if background:
        full = [[1.0] * size] * size
        layers.append((coverage(size, rounded_square_distance(size)) if rounded else full, background))
    if m:
        layers.append((coverage(size, m_distance(size, zoom)), m))
    if dot:
        layers.append((coverage(size, dot_distance(size, zoom)), dot))
    # Un fond plein donne un PNG sans transparence (exigé par iOS pour l'icône de l'app).
    alpha = not background or rounded
    rows = []
    for y in range(size):
        row = bytearray()
        for x in range(size):
            a, mix = 0.0, (0.0, 0.0, 0.0)  # couleur multipliée par son opacité
            for cover, color in layers:
                f = cover[y][x]
                if f:
                    mix = tuple(color[i] * f + mix[i] * (1 - f) for i in range(3))
                    a = f + a * (1 - f)
            row += bytes(round(c / a) for c in mix) if a else bytes(3)
            if alpha:
                row.append(round(a * 255))
        rows.append(row)
    write_png(path, size, rows, alpha)


def write_svg(path: Path) -> None:
    ink, cream, signal = ("#%02X%02X%02X" % c for c in (INK, CREAM, SIGNAL))
    points = " ".join(f"{x:g},{y:g}" for x, y in M_POINTS)
    path.write_text(
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{GRID}" height="{GRID}" viewBox="0 0 {GRID} {GRID}">\n'
        f"  <title>IA Master</title>\n"
        f'  <rect width="{GRID}" height="{GRID}" rx="{CORNER}" fill="{ink}"/>\n'
        f'  <polygon points="{points}" fill="{cream}" stroke="{cream}" '
        f'stroke-width="{2 * M_ROUND}" stroke-linejoin="round"/>\n'
        f'  <circle cx="{DOT_CENTER[0]}" cy="{DOT_CENTER[1]}" r="{DOT_RADIUS}" fill="{signal}"/>\n'
        f"</svg>\n",
        encoding="utf-8",
    )


def main() -> None:
    images = ROOT / "assets" / "images"
    icons = ROOT / "public" / "icons"
    icons.mkdir(parents=True, exist_ok=True)
    colors = {"m": CREAM, "dot": SIGNAL}

    write_svg(images / "logo.svg")
    draw(images / "icon.png", 1024, INK, **colors)
    # Favicon : motif agrandi de 15 % pour rester lisible à 16 px.
    draw(images / "favicon.png", 48, INK, **colors, zoom=1.15, rounded=True)
    # Android adaptatif : le motif tient dans la zone sûre (cercle de rayon 0,30 × le côté).
    safe = 0.30 * GRID / REACH
    draw(images / "android-icon-foreground.png", 1024, **colors, zoom=safe)
    draw(images / "android-icon-background.png", 1024, background=INK)
    draw(images / "android-icon-monochrome.png", 1024, m=WHITE, dot=WHITE, zoom=safe)
    # Écran d'ouverture : le motif seul (natif), puis le M et le point séparés pour l'animation. Même cadrage.
    draw(images / "splash-icon.png", 1024, **colors)
    draw(images / "splash-m.png", 1024, m=CREAM)
    draw(images / "splash-point.png", 1024, dot=SIGNAL)
    # Web : changer ces noms force les navigateurs à oublier l'ancien logo.
    draw(icons / "ia-master-m-192.png", 192, INK, **colors, rounded=True)
    draw(icons / "ia-master-m-512.png", 512, INK, **colors, rounded=True)
    # Maskable : le motif (rayon 0,38 × le côté) tient dans le cercle de rayon 0,40, fond jusqu'aux bords.
    draw(icons / "ia-master-m-maskable-512.png", 512, INK, **colors)
    # iOS arrondit lui-même les coins et noircit la transparence : fond plein.
    draw(icons / "ia-master-m-apple-touch.png", 180, INK, **colors)
    print("Icônes générées.")


if __name__ == "__main__":
    main()
