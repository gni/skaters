"""Accent-insensitive search normalization for the SQLite compatibility path.

Keep the common Latin accent behavior aligned with the PostgreSQL migration.
Preserve non-Latin combining marks rather than removing them indiscriminately.
"""

import re
from unicodedata import normalize

_LATIN_ACCENTS = re.compile(r'([A-Za-z])[\u0300-\u036f]+')


def normalize_search_text(value: str) -> str:
    return _LATIN_ACCENTS.sub(r'\1', normalize('NFD', value)).lower().strip()
