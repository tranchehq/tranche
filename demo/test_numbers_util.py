from demo.numbers_util import average, clamp, lerp, percent, ratio, square


def test_clamp_1():
    assert clamp(5, 0, 3) == 3


def test_clamp_2():
    assert clamp(-1, 0, 3) == 0


def test_clamp_3():
    assert clamp(2, 0, 3) == 2


def test_percent_1():
    assert percent(1, 4) == 25


def test_percent_2():
    assert percent(0, 4) == 0


def test_average_1():
    assert average(2, 4) == 3


def test_average_2():
    assert average(-2, 2) == 0


def test_lerp_1():
    assert lerp(0, 10, 0.5) == 5


def test_lerp_2():
    assert lerp(0, 10, 0) == 0


def test_ratio_1():
    assert ratio(6, 3) == 2


def test_ratio_2():
    assert ratio(1, 2) == 0.5


def test_square_1():
    assert square(3) == 9


def test_square_2():
    assert square(-3) == 9
