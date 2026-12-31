"""Hairlines of the two high-poly anchors, traced from their scans.

Shared by the painted hairline (finalize_highpoly_textures.py) and the 3D front
hair (build_highpoly_accessories.py), so mesh roots and paint always meet.
Heights are metres in the face-local frame of project_highpoly_heads.py.

front  distance from the midline -> height, over the forehead
side   height at the ear, height at the temple, and the depth (z) of the temple
"""

HAIRLINES = {
    # Widow's peak, receding corners, short sideburns
    "undertaker": {
        "front": ([0, .010, .024, .040, .055, .070], [1.738, 1.745, 1.752, 1.742, 1.728, 1.705]),
        "side": (1.634, 1.722, .058),
    },
    "jeff_hardy": {
        "front": ([0, .030, .048, .060, .072], [1.733, 1.736, 1.737, 1.726, 1.700]),
        "side": (1.640, 1.712, .052),
    },
}
