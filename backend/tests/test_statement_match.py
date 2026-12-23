import time
from datetime import date, timedelta
from uuid import UUID

from hypothesis import given, settings
from hypothesis import strategies as st

from nico.statement import StatementLine
from nico.statement_match import InvoiceEntry, match_lines

DAY = date(2026, 12, 10)


def line(amount=1000, day=DAY, description="Loja", number=1, total=1):
    return StatementLine(day, description, amount, number, total)


def entry(n=1, amount=1000, day=DAY, description="Loja", number=1, total=1):
    return InvoiceEntry(UUID(int=n), description, day, amount, number, total)


def pairs(result):
    return [(m.line.description, m.entry.purchase_id.int, m.exact) for m in result.matched]


def test_two_equal_purchases_on_the_same_day():
    result = match_lines([line(), line()], [entry(1), entry(2)])
    assert sorted(p[1] for p in pairs(result)) == [1, 2]
    assert result.missing == result.extra == []


def test_one_in_the_bank_two_in_nico():
    result = match_lines([line()], [entry(1), entry(2)])
    assert len(result.matched) == 1
    assert len(result.extra) == 1


def test_three_days_apart_matches_four_does_not():
    assert match_lines([line()], [entry(day=DAY - timedelta(3))]).matched
    result = match_lines([line()], [entry(day=DAY - timedelta(4))])
    assert result.matched == []
    assert result.missing == [line()]
    assert result.extra == [entry(day=DAY - timedelta(4))]


def test_closest_date_wins_over_description():
    result = match_lines(
        [line(description="Padaria")],
        [entry(1, day=DAY - timedelta(1), description="Padaria"), entry(2, description="Outra")],
    )
    assert pairs(result) == [("Padaria", 2, True)]


def test_description_breaks_the_tie_ignoring_accents_and_case():
    result = match_lines(
        [line(description="PADARIA SAO JOSE"), line(description="Farmácia")],
        [entry(1, description="farmacia"), entry(2, description="Padaria São José")],
    )
    assert pairs(result) == [("Farmácia", 1, True), ("PADARIA SAO JOSE", 2, True)]


def test_description_never_prevents_a_pair():
    assert match_lines([line(description="abc")], [entry(description="xyz")]).matched


def test_daily_purchases_shifted_by_a_day_all_match():
    lines = [line(day=DAY + timedelta(i + 1)) for i in range(10)]
    entries = [entry(i, day=DAY + timedelta(i)) for i in range(10)]
    result = match_lines(lines, entries)
    assert len(result.matched) == 10
    assert all(abs((m.line.date - m.entry.purchase_date).days) <= 3 for m in result.matched)


def test_installment_ignores_the_date():
    old = date(2026, 3, 2)
    result = match_lines([line(number=3, total=10, day=old)], [entry(number=3, total=10)])
    assert [m.exact for m in result.matched] == [True]


def test_installment_needs_same_number_and_total():
    for other in (entry(number=4, total=10), entry(number=3, total=12), entry()):
        assert match_lines([line(number=3, total=10)], [other]).matched == []
    assert match_lines([line()], [entry(number=1, total=2)]).matched == []


def test_installment_with_a_few_cents_of_difference():
    result = match_lines([line(1009, number=3, total=10)], [entry(number=3, total=10)])
    assert [m.exact for m in result.matched] == [False]
    assert match_lines([line(1010, number=3, total=10)], [entry(number=3, total=10)]).matched == []


def test_equal_amounts_come_before_cent_differences():
    result = match_lines(
        [line(1001, number=2, total=5, description="a"), line(number=2, total=5, description="b")],
        [entry(number=2, total=5, description="a")],
    )
    assert pairs(result) == [("b", 1, True)]


def test_single_purchase_with_a_cent_of_difference_does_not_match():
    assert match_lines([line(1001)], [entry()]).matched == []


amounts = st.sampled_from([1000, 1001, 1002])
days = st.integers(0, 8).map(lambda n: DAY + timedelta(n))
names = st.sampled_from(["Padaria", "Mercado", "Posto"])
plans = st.sampled_from([(1, 1), (2, 3), (3, 3)])
lines_st = st.lists(st.tuples(amounts, days, names, plans), max_size=8)


@settings(max_examples=200, deadline=None)
@given(lines_st, lines_st, st.randoms(use_true_random=False))
def test_order_of_input_does_not_matter(bank, nico, rng):
    lines = [line(a, d, n, *p) for a, d, n, p in bank]
    entries = [entry(i, a, d, n, *p) for i, (a, d, n, p) in enumerate(nico)]
    expected = match_lines(lines, entries)
    assert len(expected.matched) + len(expected.missing) == len(lines)
    assert len(expected.matched) + len(expected.extra) == len(entries)
    assert len({m.entry.purchase_id for m in expected.matched}) == len(expected.matched)
    rng.shuffle(lines)
    rng.shuffle(entries)
    assert match_lines(lines, entries) == expected


def test_two_thousand_lines_in_a_few_seconds():
    different = [line(1000 + i % 50, DAY + timedelta(i % 28), f"Loja {i}") for i in range(2000)]
    identical = [line()] * 2000
    for lines in (different, identical):
        entries = [entry(i, x.amount_cents, x.date, x.description) for i, x in enumerate(lines)]
        start = time.perf_counter()
        assert len(match_lines(lines, entries).matched) == 2000
        assert time.perf_counter() - start < 10
    half = [entry(i) for i in range(1000)]
    start = time.perf_counter()
    assert len(match_lines(identical, half).matched) == 1000
    assert time.perf_counter() - start < 10
