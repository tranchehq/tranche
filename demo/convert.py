"""Unit conversions."""

def celsius_to_fahrenheit(value: float) -> float:
    """Convert celsius to fahrenheit."""
    if not isinstance(value, (int, float)):
        raise TypeError("value must be a number")
    result = value * 9 / 5 + 32
    return round(result, 6)


def km_to_miles(value: float) -> float:
    """Convert km to miles."""
    if not isinstance(value, (int, float)):
        raise TypeError("value must be a number")
    result = value * 0.6213712
    return round(result, 6)


def kg_to_pounds(value: float) -> float:
    """Convert kg to pounds."""
    if not isinstance(value, (int, float)):
        raise TypeError("value must be a number")
    result = value * 2.204623
    return round(result, 6)


def liters_to_gallons(value: float) -> float:
    """Convert liters to gallons."""
    if not isinstance(value, (int, float)):
        raise TypeError("value must be a number")
    result = value * 0.264172
    return round(result, 6)


def meters_to_feet(value: float) -> float:
    """Convert meters to feet."""
    if not isinstance(value, (int, float)):
        raise TypeError("value must be a number")
    result = value * 3.28084
    return round(result, 6)


def grams_to_ounces(value: float) -> float:
    """Convert grams to ounces."""
    if not isinstance(value, (int, float)):
        raise TypeError("value must be a number")
    result = value * 0.035274
    return round(result, 6)

