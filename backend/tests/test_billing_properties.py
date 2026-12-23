"""Propriedades de billing.py com Hypothesis: valem para qualquer entrada válida."""

from datetime import date
from fractions import Fraction

import pytest
from hypothesis import given
from hypothesis import strategies as st

from nico.billing import (
    Card,
    installment_schedule,
    person_totals,
    split_by_shares,
    split_installments,
)

totals = st.integers(min_value=0, max_value=10_000_000)
installments = st.integers(min_value=1, max_value=48)
cards = st.builds(
    Card,
    closing_day=st.integers(min_value=1, max_value=31),
    due_day=st.integers(min_value=1, max_value=31),
)
purchase_dates = st.dates(min_value=date(2020, 1, 1), max_value=date(2035, 12, 31))
shares_maps = st.dictionaries(
    keys=st.sampled_from(["ana", "bia", "caio", "duda", "edu", "fabi"]),
    values=st.integers(min_value=1, max_value=10),
    min_size=1,
    max_size=6,
)


@given(total=totals, n=installments)
def test_split_installments_sums_to_total(total, n):
    parts = split_installments(total, n)
    assert len(parts) == n
    assert sum(parts) == total
    assert all(p >= 0 for p in parts)
    # só a primeira pode ser maior, e a diferença é menor que n
    assert all(p == parts[1] for p in parts[1:])
    assert 0 <= parts[0] - parts[-1] < n


@given(card=cards, purchase=purchase_dates, total=totals, n=installments)
def test_installment_schedule_sums_and_has_consecutive_competences(card, purchase, total, n):
    schedule = installment_schedule(card, purchase, total, n)
    assert sum(amount for _, amount in schedule) == total
    months = [inv.year * 12 + inv.month for inv, _ in schedule]
    assert len(set(months)) == n
    assert months == list(range(months[0], months[0] + n))


@given(card=cards, purchase=purchase_dates, total=totals, n=installments, data=st.data())
def test_schedule_from_any_installment_sums_and_is_consecutive(card, purchase, total, n, data):
    first = data.draw(st.integers(min_value=1, max_value=n))
    schedule = installment_schedule(card, purchase, total, n, first=first)
    assert sum(amount for _, amount in schedule) == total
    months = [inv.year * 12 + inv.month for inv, _ in schedule]
    assert months == list(range(months[0], months[0] + n - first + 1))


@given(amount=totals, shares=shares_maps)
def test_split_by_shares_sums_and_stays_within_one_cent_of_exact(amount, shares):
    result = split_by_shares(amount, shares)
    assert set(result) == set(shares)
    assert sum(result.values()) == amount
    total_weight = sum(shares.values())
    for person, cents in result.items():
        assert cents >= 0
        exact = Fraction(amount * shares[person], total_weight)
        # as sobras vão por ordem alfabética, não por maior resto: erro de até 1 centavo
        assert abs(cents - exact) <= 1


@given(items=st.lists(st.tuples(totals, shares_maps), max_size=10))
def test_person_totals_sum_equals_sum_of_items(items):
    assert sum(person_totals(items).values()) == sum(a for a, _ in items)


@pytest.mark.parametrize(("closing", "due"), [(True, 5), (5, True), (True, True)])
def test_card_rejects_bool_days(closing, due):
    with pytest.raises(ValueError):
        Card(closing, due)
