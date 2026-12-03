from collections import OrderedDict, deque
from math import ceil
from threading import Lock
from time import monotonic

from fastapi import HTTPException


class AttemptBudget:
    def __init__(self, attempts: int, seconds: int, *, capacity: int = 20_000):
        self.attempts = attempts
        self.seconds = seconds
        self.capacity = capacity
        self._windows: OrderedDict[str | int, deque[float]] = OrderedDict()
        self._lock = Lock()

    def check(self, key: str | int) -> None:
        with self._lock:
            now = monotonic()
            cutoff = now - self.seconds
            while self._windows and next(iter(self._windows.values()))[-1] <= cutoff:
                self._windows.popitem(last=False)

            window = self._windows.get(key)
            if window is not None:
                while window and window[0] <= cutoff:
                    window.popleft()
                if len(window) < self.attempts:
                    window.append(now)
                    self._windows.move_to_end(key)
                    return
                retry_at = window[0] + self.seconds
            elif len(self._windows) < self.capacity:
                self._windows[key] = deque([now])
                return
            else:
                retry_at = next(iter(self._windows.values()))[-1] + self.seconds

        raise HTTPException(
            status_code=429,
            detail="Too many attempts. Try again later.",
            headers={"Retry-After": str(max(1, ceil(retry_at - now)))},
        )
