"""Explicit system libpq discovery for the Alpine PQ deployment runtime.

Enabled only by the private runtime's PYTHONPATH and PSYCOPG_IMPL=python.
Alpine's musl image lacks the discovery tools used by ctypes.find_library.
Keep the distribution's OpenSSL-linked libpq rather than falling back to a
bundled driver library. No changes to the normal Python import environment.
"""
import ctypes
import ctypes.util
import os
import sys

if sys.platform == 'linux' and os.environ.get('PSYCOPG_IMPL') == 'python':
    _original_find_library = ctypes.util.find_library
    _system_libpq = '/usr/lib/libpq.so.5'

    def _find_library(name):
        if name == 'pq':
            # A fixed system-owned path, not an operator-supplied library path.
            # Loading it also verifies that all shared dependencies resolve.
            ctypes.CDLL(_system_libpq)
            return _system_libpq
        return _original_find_library(name)

    ctypes.util.find_library = _find_library
