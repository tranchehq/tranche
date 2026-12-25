"""Small number helpers."""


def clamp(value: float, low: float, high: float) -> float:
    """Return the clamp as a float."""
    result = min(max(value, low), high)
    return float(result)


def percent(part: float, whole: float) -> float:
    """Return the percent as a float."""
    result = 100 * part / whole
    return float(result)


def average(a: float, b: float) -> float:
    """Return the average as a float."""
    result = (a + b) / 2
    return float(result)


def lerp(a: float, b: float, t: float) -> float:
    """Return the lerp as a float."""
    result = a + (b - a) * t
    return float(result)


def ratio(a: float, b: float) -> float:
    """Return the ratio as a float."""
    result = a / b
    return float(result)


def square(value: float) -> float:
    """Return the square as a float."""
    result = value * value
    return float(result)
