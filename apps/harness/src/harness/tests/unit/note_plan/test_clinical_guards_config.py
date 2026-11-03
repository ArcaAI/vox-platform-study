"""The clinical guards' domain words and thresholds are configuration (``consultation.note.clinicalGuards``,
carried on the plan). With none, a guard reads nothing, keeps the text and raises no removal."""

from __future__ import annotations

from harness.services.note_plan.denial_polarity import denied_findings_out
from harness.services.note_plan.key_changes import _same, key_change_gaps
from harness.services.note_plan.models import ClinicalGuards, CoverageGap, NotePlanV1
from harness.services.note_plan.postpass import postprocess_note
from harness.services.note_plan.third_party import third_party_out
from harness.tests.unit.note_plan.clinical_guards_fixture import CLINICAL_GUARDS, guarded
from harness.tests.unit.note_plan.test_coverage_stated_vitals_task1066 import _key, _plan

COMPLAINT = "Presenting Complaints"
FAMILY = "Family History"
PLAN = "Plan of Care"
TITLES = [COMPLAINT, FAMILY, PLAN]


def _transcript(*lines: str) -> dict[str, str]:
    return {
        "key": "encounter_1",
        "role": "encounter_transcript",
        "label": "Encounter 1 transcript — the CURRENT visit",
        "content": "\n".join(
            f"[S{at} E1 Desk mic 00:{at:02d}] {line}" for at, line in enumerate(lines, start=1)
        ),
    }


def _words(**groups: dict[str, object]) -> ClinicalGuards:
    raw = CLINICAL_GUARDS.model_dump(by_alias=True)
    for group, values in groups.items():
        raw[group] = {**raw[group], **values}
    return ClinicalGuards.model_validate(raw)


class TestAbsentFailsSafe:
    def test_the_field_is_absent_on_a_plan_that_has_none(self) -> None:
        assert _plan([_transcript("Hello.")], TITLES).clinical_guards is None

    def test_no_third_party_removal(self) -> None:
        plan = _plan([_transcript("My neighbour has TB.", "I cannot write that.")], TITLES)
        sections = {_key(FAMILY): "Neighbour has TB."}
        gaps: list[CoverageGap] = []
        third_party_out(plan, sections, [_key(FAMILY)], gaps)
        assert sections[_key(FAMILY)] == "Neighbour has TB."
        assert gaps == []

    def test_no_denial_removal(self) -> None:
        plan = _plan([_transcript("Any fever?", "No fever.")], TITLES)
        sections = {_key(COMPLAINT): "She has fever [S2 E1]."}
        gaps: list[CoverageGap] = []
        denied_findings_out(plan, sections, [_key(COMPLAINT)], gaps)
        assert sections[_key(COMPLAINT)] == "She has fever [S2 E1]."
        assert gaps == []

    def test_the_whole_post_pass_keeps_both(self) -> None:
        plan = _plan([_transcript("My neighbour has TB.", "Any fever?", "No fever.")], TITLES)
        post = postprocess_note(
            plan,
            {_key(FAMILY): "Neighbour has TB.", _key(COMPLAINT): "She has fever."},
            [_key(FAMILY), _key(COMPLAINT)],
        )
        assert "TB" in post.sections[_key(FAMILY)]
        assert "fever" in post.sections[_key(COMPLAINT)]

    def test_a_key_change_is_still_raised_on_the_exact_word_only(self) -> None:
        line = "I am increasing elmisartan from 40 mg to 80 mg."
        note = {_key(PLAN): "Telmisartan 80 mg daily [S1 E1]."}
        bare = _plan([_transcript(line)], TITLES)
        assert key_change_gaps(bare, note, list(note))
        assert not key_change_gaps(guarded(bare), note, list(note))


class TestTheConfiguredWordsAreRead:
    def _denied(self, plan: NotePlanV1, text: str) -> tuple[str, list[CoverageGap]]:
        sections = {_key(COMPLAINT): text}
        gaps: list[CoverageGap] = []
        denied_findings_out(plan, sections, [_key(COMPLAINT)], gaps)
        return sections[_key(COMPLAINT)], gaps

    def test_a_tenants_non_relative_fires(self) -> None:
        plan = _plan([_transcript("How are you?")], TITLES).model_copy(
            update={"clinical_guards": _words(thirdParty={"nonRelatives": ["tenant"]})}
        )
        sections = {_key(FAMILY): "Tenant has tuberculosis."}
        third_party_out(plan, sections, [_key(FAMILY)], [])
        assert sections[_key(FAMILY)] == "Not discussed"

    def test_a_tenants_negation_word_fires(self) -> None:
        lines = [_transcript("Illa fever.")]
        default = guarded(_plan(lines, TITLES))
        assert self._denied(default, "She has fever.")[0] == "She has fever."
        words = _words(denial={"negationWords": ["illa"]})
        plan = _plan(lines, TITLES).model_copy(update={"clinical_guards": words})
        assert self._denied(plan, "She has fever.")[0] == "Not discussed"

    def test_the_answer_span_is_read(self) -> None:
        lines = [_transcript("Weight loss.", "Actually, I gained a little weight.")]
        wide = guarded(_plan(lines, TITLES))
        assert self._denied(wide, "Weight loss.")[0] == "Not discussed"
        narrow = _plan(lines, TITLES).model_copy(
            update={"clinical_guards": _words(denial={"answerSpanWords": 1})}
        )
        assert self._denied(narrow, "Weight loss.")[0] == "Weight loss."

    def test_the_same_name_ratio_is_the_argument(self) -> None:
        assert _same("telmisartan", "elmisartan", 0.84)
        assert not _same("telmisartan", "elmisartan", 0.99)
        assert not _same("telmisartan", "elmisartan", None)

    def test_the_wire_shape_parses(self) -> None:
        raw = _plan([_transcript("Hello.")], TITLES).model_dump(by_alias=True)
        raw["clinicalGuards"] = CLINICAL_GUARDS.model_dump(by_alias=True)
        assert NotePlanV1.model_validate(raw).clinical_guards == CLINICAL_GUARDS
