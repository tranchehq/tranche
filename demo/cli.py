"""Command line for the converter."""

import sys

from demo.convert import celsius_to_fahrenheit, km_to_miles, kg_to_pounds, liters_to_gallons, meters_to_feet, grams_to_ounces
from demo.history import History

COMMANDS = {
    "celsius": celsius_to_fahrenheit,
    "km": km_to_miles,
    "kg": kg_to_pounds,
    "liters": liters_to_gallons,
    "meters": meters_to_feet,
    "grams": grams_to_ounces,
}


def main(args: list[str], history: History) -> int:
    if len(args) != 2 or args[0] not in COMMANDS:
        print("usage: convert <unit> <value>")
        return 1
    before = float(args[1])
    after = COMMANDS[args[0]](before)
    history.add(args[0], before, after)
    print(after)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:], History()))
