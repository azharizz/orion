from __future__ import annotations

import re
from collections.abc import Iterable, Sequence

from ..contracts.models import GapCandidate, GapProposal, RubricObservation, TeachBackResult

_RESULT_SCORES = {
    "present": 100,
    "partial": 50,
    "uncertain": 25,
    "missing": 0,
}


def score_teach_back(
    required_moves: Sequence[str],
    observations: Iterable[RubricObservation],
) -> TeachBackResult:
    """Score only the mission's required moves, conservatively and deterministically.

    Provider observations are untrusted evidence. Unknown criteria are ignored,
    missing criteria score zero, and conflicting duplicate observations keep the
    lower score so an agent cannot manufacture an accepted result.
    """

    moves: list[str] = []
    seen_moves: set[str] = set()
    for move in required_moves:
        clean_move = move.strip()
        key = _normalize(clean_move)
        if clean_move and key not in seen_moves:
            moves.append(clean_move)
            seen_moves.add(key)

    if not moves:
        return TeachBackResult(
            score_percent=0,
            status="uncertain",
            summary="No required moves were provided, so Orion cannot score this teach-back.",
            next_move="Provide a mission rubric before reviewing this teach-back.",
        )

    observed: dict[str, tuple[int, str]] = {}
    for observation in observations:
        criterion_key = _normalize(observation.criterion_id)
        if not criterion_key:
            continue
        result = observation.result if observation.result in _RESULT_SCORES else "uncertain"
        score = _RESULT_SCORES[result]
        previous = observed.get(criterion_key)
        if previous is None or score < previous[0]:
            observed[criterion_key] = (score, result)

    states = [observed.get(_normalize(move), (0, "missing"))[1] for move in moves]
    total = sum(_RESULT_SCORES[state] for state in states)
    score_percent = (total * 2 + len(states)) // (2 * len(states))
    present_count = states.count("present")

    if all(state == "present" for state in states):
        status = "accepted"
        next_move = None
    elif "missing" in states or "partial" in states:
        status = "needs_revision"
        next_move = _next_move(moves, states)
    else:
        status = "uncertain"
        next_move = _next_move(moves, states)

    return TeachBackResult(
        score_percent=score_percent,
        status=status,
        summary=f"{present_count} of {len(moves)} required moves are present ({score_percent}% rubric score).",
        next_move=next_move,
    )


def build_gap_candidates(
    required_moves: Sequence[str],
    observations: Iterable[RubricObservation],
    *,
    event_id: str,
    provider_gap: GapProposal | None = None,
) -> list[GapCandidate]:
    """Derive at most three review-only candidates from unresolved rubric moves.

    Provider output can improve the wording for a single unresolved move, but
    the candidate count, independence, IDs, and deduplication are owned by
    this deterministic policy. A complete rubric therefore always returns an
    empty list, even if an untrusted provider included a gap proposal.
    """

    moves = _unique_moves(required_moves)
    observed = _lowest_observations(observations)
    unresolved = [
        (move, observed.get(_normalize(move)))
        for move in moves
        if observed.get(_normalize(move), ("missing", "", ()))[0] != "present"
    ]
    if not unresolved:
        return []

    candidates: list[GapCandidate] = []
    seen: set[tuple[str, str]] = set()
    for move, observation in unresolved:
        state, explanation, evidence_ids = observation or ("missing", "", ())
        single_provider_gap = provider_gap if len(unresolved) == 1 else None
        gap_type = single_provider_gap.type if single_provider_gap else _gap_type_for(move)
        rationale = explanation.strip() or f"The required move '{move}' was not fully demonstrated."
        plain_language = (
            single_provider_gap.plain_language.strip()
            if single_provider_gap and single_provider_gap.plain_language.strip()
            else rationale
        )
        dedupe_key = (gap_type, _normalize(plain_language))
        if dedupe_key in seen:
            continue
        seen.add(dedupe_key)

        identifier = _identifier(move)
        candidate_id = f"hypothesis-{_identifier(event_id)}-{identifier}"
        candidates.append(
            GapCandidate(
                candidate_id=candidate_id,
                criterion_id=move,
                rationale=rationale,
                gap_id=f"gap-{_identifier(event_id)}-{identifier}",
                type=gap_type,  # type: ignore[arg-type]
                label=(
                    single_provider_gap.label.strip()
                    if single_provider_gap and single_provider_gap.label.strip()
                    else f"Review: {move}"
                ),
                plain_language=plain_language,
                confidence=(
                    single_provider_gap.confidence
                    if single_provider_gap
                    else _candidate_confidence(state)
                ),
                evidence_event_id=event_id,
                status="HYPOTHESIS",
            )
        )
        if len(candidates) == 3:
            break
    return candidates


def _normalize(value: str) -> str:
    return " ".join(value.strip().casefold().split())


def _unique_moves(required_moves: Sequence[str]) -> list[str]:
    result: list[str] = []
    seen: set[str] = set()
    for move in required_moves:
        clean_move = move.strip()
        key = _normalize(clean_move)
        if clean_move and key not in seen:
            result.append(clean_move)
            seen.add(key)
    return result


def _lowest_observations(
    observations: Iterable[RubricObservation],
) -> dict[str, tuple[str, str, tuple[str, ...]]]:
    result: dict[str, tuple[str, str, tuple[str, ...]]] = {}
    for observation in observations:
        key = _normalize(observation.criterion_id)
        if not key:
            continue
        state = observation.result if observation.result in _RESULT_SCORES else "uncertain"
        candidate = (state, observation.explanation, tuple(observation.evidence_ids))
        previous = result.get(key)
        if previous is None or _RESULT_SCORES[state] < _RESULT_SCORES[previous[0]]:
            result[key] = candidate
    return result


def _identifier(value: str) -> str:
    clean = re.sub(r"[^a-z0-9]+", "-", value.casefold()).strip("-")
    return clean[:80] or "move"


def _gap_type_for(move: str) -> str:
    value = _normalize(move)
    tokens = set(re.findall(r"[a-z0-9]+", value))
    if tokens.intersection({"evidence", "test", "measure", "proof"}):
        return "missing_evidence"
    if tokens.intersection({"example", "scenario", "transfer", "case"}):
        return "transfer_not_attempted"
    if tokens.intersection({"cause", "causal", "connect", "relationship"}):
        return "causal_link_not_explained"
    return "core_idea_unclear"


def _candidate_confidence(state: str) -> str:
    return {"missing": "high", "partial": "medium", "uncertain": "low"}.get(state, "low")


def _next_move(moves: Sequence[str], states: Sequence[str]) -> str | None:
    for move, state in zip(moves, states, strict=True):
        if state != "present":
            return move
    return None
