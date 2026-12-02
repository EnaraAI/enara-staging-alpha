"""ENARA Arabic text-to-viseme engine (CPU, our own code): diacritised Fusha -> phonemes -> mouth shapes (ARKit-52).

    from visemes import text_to_arkit
    arkit, phonemes = text_to_arkit(text, alignment=[(ph, n_samples), ...], sample_rate=22050, fps=30)
"""
from .g2p import Ph, transcribe, to_string  # noqa: F401
from .shapes import ARKIT, IDX, curves  # noqa: F401
from .timing import align, nominal  # noqa: F401


def text_to_arkit(text, alignment=None, sample_rate=22050, fps=30, n_frames=None, total_s=None, pausal=False,
                  lead=0.04):
    phs = transcribe(text, pausal=pausal)
    if alignment:
        align(phs, alignment, sample_rate)
    else:
        nominal(phs, total=total_s)
    return curves(phs, fps=fps, n_frames=n_frames, lead=lead), phs
