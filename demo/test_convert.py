import pytest

from demo.convert import celsius_to_fahrenheit, km_to_miles, kg_to_pounds, liters_to_gallons, meters_to_feet, grams_to_ounces


def test_celsius_to_fahrenheit_0():
    assert celsius_to_fahrenheit(0) == pytest.approx(32.0, abs=1e-5)


def test_celsius_to_fahrenheit_1():
    assert celsius_to_fahrenheit(1) == pytest.approx(33.8, abs=1e-5)


def test_celsius_to_fahrenheit_25():
    assert celsius_to_fahrenheit(25) == pytest.approx(77.0, abs=1e-5)


def test_celsius_to_fahrenheit_minus_3():
    assert celsius_to_fahrenheit(-3) == pytest.approx(26.6, abs=1e-5)


def test_celsius_to_fahrenheit_rejects_text():
    with pytest.raises(TypeError):
        celsius_to_fahrenheit("x")


def test_km_to_miles_0():
    assert km_to_miles(0) == pytest.approx(0.0, abs=1e-5)


def test_km_to_miles_1():
    assert km_to_miles(1) == pytest.approx(0.621371, abs=1e-5)


def test_km_to_miles_25():
    assert km_to_miles(25) == pytest.approx(15.534275000000001, abs=1e-5)


def test_km_to_miles_minus_3():
    assert km_to_miles(-3) == pytest.approx(-1.8641130000000001, abs=1e-5)


def test_km_to_miles_rejects_text():
    with pytest.raises(TypeError):
        km_to_miles("x")


def test_kg_to_pounds_0():
    assert kg_to_pounds(0) == pytest.approx(0.0, abs=1e-5)


def test_kg_to_pounds_1():
    assert kg_to_pounds(1) == pytest.approx(2.204623, abs=1e-5)


def test_kg_to_pounds_25():
    assert kg_to_pounds(25) == pytest.approx(55.11557500000001, abs=1e-5)


def test_kg_to_pounds_minus_3():
    assert kg_to_pounds(-3) == pytest.approx(-6.613869000000001, abs=1e-5)


def test_kg_to_pounds_rejects_text():
    with pytest.raises(TypeError):
        kg_to_pounds("x")


def test_liters_to_gallons_0():
    assert liters_to_gallons(0) == pytest.approx(0.0, abs=1e-5)


def test_liters_to_gallons_1():
    assert liters_to_gallons(1) == pytest.approx(0.264172, abs=1e-5)


def test_liters_to_gallons_25():
    assert liters_to_gallons(25) == pytest.approx(6.6043, abs=1e-5)


def test_liters_to_gallons_minus_3():
    assert liters_to_gallons(-3) == pytest.approx(-0.792516, abs=1e-5)


def test_liters_to_gallons_rejects_text():
    with pytest.raises(TypeError):
        liters_to_gallons("x")


def test_meters_to_feet_0():
    assert meters_to_feet(0) == pytest.approx(0.0, abs=1e-5)


def test_meters_to_feet_1():
    assert meters_to_feet(1) == pytest.approx(3.28084, abs=1e-5)


def test_meters_to_feet_25():
    assert meters_to_feet(25) == pytest.approx(82.021, abs=1e-5)


def test_meters_to_feet_minus_3():
    assert meters_to_feet(-3) == pytest.approx(-9.84252, abs=1e-5)


def test_meters_to_feet_rejects_text():
    with pytest.raises(TypeError):
        meters_to_feet("x")


def test_grams_to_ounces_0():
    assert grams_to_ounces(0) == pytest.approx(0.0, abs=1e-5)


def test_grams_to_ounces_1():
    assert grams_to_ounces(1) == pytest.approx(0.035274, abs=1e-5)


def test_grams_to_ounces_25():
    assert grams_to_ounces(25) == pytest.approx(0.88185, abs=1e-5)


def test_grams_to_ounces_minus_3():
    assert grams_to_ounces(-3) == pytest.approx(-0.105822, abs=1e-5)


def test_grams_to_ounces_rejects_text():
    with pytest.raises(TypeError):
        grams_to_ounces("x")
