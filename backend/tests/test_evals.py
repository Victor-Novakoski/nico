from datetime import date
from pathlib import Path

import pytest

from nico import evals
from nico.ai.base import ProviderUnavailable
from nico.ai.schema import ExtractedItem, Extraction
from nico.eval_cases import EvalCase, EvalMethod, EvalPerson, ExpectedDraft
from nico.evals import PredictedDraft, compare, format_report, summarize

TODAY = date(2026, 11, 25)
SECRET_TEXT = "zzgasto-inventado-xyzzy 77 na loja plugh"


def make_case(case_id="k1", text=SECRET_TEXT, n=1) -> EvalCase:
    return EvalCase(
        id=case_id,
        text=text,
        today=TODAY,
        methods=[EvalMethod(id="azul", aliases=["azul"], type="credito")],
        people=[EvalPerson(id="fulana", names=["Fulana"])],
        expected=[
            ExpectedDraft(
                description="mercado",
                amount_cents=1000 * (i + 1),
                method_id="azul",
                purchase_date=TODAY,
                installments=1,
                person_id=None,
            )
            for i in range(n)
        ],
    )


def good(i=0, **over) -> PredictedDraft:
    base = dict(
        description="compras no mercado",
        amount_cents=1000 * (i + 1),
        method_id="azul",
        purchase_date=TODAY,
        installments=1,
        person_id=None,
    )
    base.update(over)
    return PredictedDraft(**base)


def test_compare_all_right():
    r = compare(make_case(), [good()])
    assert r.exact and r.failed_fields == [] and not r.count_mismatch
    assert all(r.correct[f] == r.total[f] == 1 for f in evals.FIELDS)


def test_compare_one_field_wrong():
    r = compare(make_case(), [good(amount_cents=999)])
    assert r.failed_fields == ["amount_cents"]
    assert not r.exact
    assert r.correct["amount_cents"] == 0 and r.correct["method_id"] == 1


def test_wrong_description_does_not_break_exact():
    r = compare(make_case(), [good(description="outra coisa")])
    assert r.failed_fields == ["description"]
    assert r.exact


def test_compare_wrong_count_and_empty():
    r = compare(make_case(n=2), [good()])
    assert r.count_mismatch and not r.exact
    assert r.total["amount_cents"] == 2 and r.correct["amount_cents"] == 1
    extra = compare(make_case(), [good(), good(1)])
    assert extra.count_mismatch and not extra.exact
    empty = compare(make_case(), [])
    assert empty.correct["amount_cents"] == 0 and empty.total["amount_cents"] == 1
    assert set(empty.failed_fields) == set(evals.FIELDS)


def test_compare_swapped_order_gets_all_fields_right():
    r = compare(make_case(n=2), [good(1), good(0)])
    assert r.exact and r.failed_fields == []
    assert all(r.correct[f] == r.total[f] == 2 for f in evals.FIELDS)


def test_compare_extra_draft_keeps_fields_but_breaks_exact():
    r = compare(make_case(n=2), [good(5), good(1), good(0)])
    assert r.count_mismatch and not r.exact
    assert r.failed_fields == []
    assert all(r.correct[f] == r.total[f] == 2 for f in evals.FIELDS)


def test_percentile_nearest_rank():
    times = [float(i) for i in range(1, 21)]  # 1..20
    assert evals.percentile(times, 95) == 19.0
    assert evals.percentile(times, 50) == 10.0
    assert evals.percentile(list(reversed(times)), 100) == 20.0
    assert evals.percentile([3.0], 95) == 3.0
    assert evals.percentile([], 95) == 0.0


def test_summarize_p50_p95_and_failure_types():
    results = [compare(make_case(str(i)), [good()], seconds=float(i + 1)) for i in range(20)]
    results[0].failure = "ValidationError"
    results[1].failure = "ProviderUnavailable"
    results[2].failure = "ProviderUnavailable"
    report = summarize(results)
    assert report.p95_seconds == 19.0 and report.p50_seconds == 10.0
    assert report.failure_types == {"ProviderUnavailable": 2, "ValidationError": 1}
    text = format_report(report, show_text=False)
    assert "Falhas por tipo: ProviderUnavailable: 2, ValidationError: 1" in text
    assert "p95 19000.0 ms" in text


def test_confidence_interval_all_correct_is_100():
    report = summarize([compare(make_case(str(i)), [good()]) for i in range(10)])
    assert report.intervals["exact"] == (1.0, 1.0)
    assert all(report.intervals[f] == (1.0, 1.0) for f in evals.FIELDS)
    assert "IC95% [100.0%, 100.0%]" in format_report(report, show_text=False)


def test_confidence_interval_is_deterministic_and_brackets_estimate():
    results = [
        compare(make_case(str(i)), [good(amount_cents=1 if i % 2 else 1000)]) for i in range(10)
    ]
    first = summarize(results).intervals["amount_cents"]
    assert first == summarize(results).intervals["amount_cents"]
    assert first[0] < 0.5 < first[1]


def test_fuzzy_description():
    assert evals._description_ok("pão", "Pao de queijo")
    assert evals._description_ok("mercado do bairro", "Mercado")
    assert not evals._description_ok("mercado", "farmácia")
    assert not evals._description_ok("mercado", None)
    assert evals._description_ok(None, "qualquer")


def test_summarize_percentages():
    results = [compare(make_case("a"), [good()]), compare(make_case("b"), [good(amount_cents=1)])]
    results[1].seconds = 0.2
    report = summarize(results)
    assert (report.correct["amount_cents"], report.total["amount_cents"]) == (1, 2)
    assert report.exact == 1 and report.cases == 2
    assert report.mean_seconds == pytest.approx(0.1)
    assert [r.case_id for r in report.failing] == ["b"]
    text = format_report(report, show_text=False)
    assert "amount_cents: 50.0% (1/2)" in text
    assert "method_id: 100.0% (2/2)" in text


def test_format_report_hides_text_unless_asked():
    results = [compare(make_case(), [good(amount_cents=1)], failure="ProviderUnavailable")]
    report = summarize(results)
    hidden = format_report(report, show_text=False)
    assert "zzgasto" not in hidden and "mercado" not in hidden
    assert "k1" in hidden and "amount_cents" in hidden and "ProviderUnavailable" in hidden
    assert SECRET_TEXT in format_report(report, show_text=True)


def test_rules_end_to_end_on_examples(capsys):
    assert evals.main(["--set", "examples", "--provider", "rules"]) == 0
    out = capsys.readouterr().out
    for name in evals.FIELDS:
        assert f"  {name}: " in out
    assert "Tempo por caso" in out
    line = next(ln for ln in out.splitlines() if ln.startswith("  amount_cents:"))
    assert not line.startswith("  amount_cents: 0.0%")


def test_limit(capsys):
    evals.main(["--set", "examples", "--limit", "3"])
    assert "3 casos" in capsys.readouterr().out


class FakeProvider:
    def __init__(self):
        self.calls = 0

    def extract(self, text, context):
        self.calls += 1
        if self.calls == 1:
            raise ProviderUnavailable("mensagem com texto secreto")
        return Extraction(items=[ExtractedItem(description="x", amount_text="10")])


def test_ai_provider_path_records_exception_type_only(monkeypatch, capsys):
    monkeypatch.setattr(evals, "provider_registry", lambda: {"groq": FakeProvider})
    evals.main(["--set", "examples", "--provider", "groq", "--limit", "2"])
    out = capsys.readouterr().out
    assert "falha=ProviderUnavailable" in out
    assert "texto secreto" not in out
    assert "Falhas (erro do provedor ou frase não entendida): 1" in out


def test_real_set_missing_file_exits_cleanly(monkeypatch, tmp_path: Path):
    monkeypatch.setattr(evals, "REPO_ROOT", tmp_path)
    with pytest.raises(SystemExit) as exc:
        evals.main(["--set", "real"])
    assert exc.value.code not in (0, None)
    assert str(tmp_path) not in str(exc.value.code)
    assert "evals/real/frases.jsonl" in str(exc.value.code)


def test_real_set_hides_text_even_when_failing(monkeypatch, tmp_path: Path, capsys):
    (tmp_path / "evals/real").mkdir(parents=True)
    src = Path(evals.__file__).parents[3] / "evals/examples/frases.jsonl"
    first = src.read_text(encoding="utf-8").splitlines()[0]
    (tmp_path / "evals/real/frases.jsonl").write_text(first + "\n", encoding="utf-8")
    monkeypatch.setattr(evals, "REPO_ROOT", tmp_path)
    monkeypatch.setattr(evals, "provider_registry", lambda: {"groq": FakeProvider})
    evals.main(["--set", "real", "--provider", "groq"])
    out = capsys.readouterr().out
    assert "Mercado Bom Preço" not in out and "frase:" not in out
    assert "c01" in out
    assert "IC95%" in out and "p95" in out and "Falhas por tipo: ProviderUnavailable: 1" in out


def test_min_exact_passes_at_the_base(capsys):
    assert evals.main(["--set", "examples", "--provider", "rules", "--min-exact", "21"]) == 0
    assert "Abaixo da nota mínima" not in capsys.readouterr().out


def test_min_exact_above_the_base_fails_and_says_which(capsys):
    assert evals.main(["--set", "examples", "--provider", "rules", "--min-exact", "22"]) == 1
    assert "Abaixo da nota mínima: exact 21 < 22" in capsys.readouterr().out


def test_min_field_above_the_base_fails(capsys):
    args = ["--set", "examples", "--provider", "rules", "--min-field", "amount_cents=25"]
    assert evals.main(args) == 1
    assert "Abaixo da nota mínima: amount_cents 24 < 25" in capsys.readouterr().out


def test_min_field_at_the_base_passes():
    args = ["--set", "examples", "--provider", "rules"]
    args += ["--min-field", "amount_cents=24", "--min-field", "person_id=21"]
    assert evals.main(args) == 0


def test_min_field_rejects_unknown_field():
    with pytest.raises(SystemExit):
        evals.main(["--set", "examples", "--provider", "rules", "--min-field", "nope=3"])


def test_min_field_rejects_non_integer():
    with pytest.raises(SystemExit):
        evals.main(["--set", "examples", "--provider", "rules", "--min-field", "amount_cents=x"])
