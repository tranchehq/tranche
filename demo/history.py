"""Remembers past conversions."""

from dataclasses import dataclass, field


@dataclass
class History:
    """A list of conversions, newest last."""

    limit: int = 100
    items: list[tuple[str, float, float]] = field(default_factory=list)

    def add(self, name: str, before: float, after: float) -> None:
        self.items.append((name, before, after))
        if len(self.items) > self.limit:
            self.items.pop(0)

    def last(self) -> tuple[str, float, float] | None:
        return self.items[-1] if self.items else None

    def clear(self) -> None:
        self.items = []

