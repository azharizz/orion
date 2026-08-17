from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor

from orion_backend.application.service import OrionService
from orion_backend.config import Settings
from orion_backend.contracts.commands import ApproveLearningMapPayload, CommandRequest
from orion_backend.contracts.models import LearningGoalInput, Snapshot
from orion_backend.infrastructure.mock_repository import SnapshotConflict


def command(client, session_id: str, command_id: str, command_type: str, payload: dict, expected: int | None = None):
    body = {"commandId": command_id, "type": command_type, "payload": payload}
    if expected is not None:
        body["expectedSnapshotVersion"] = expected
    return client.post(f"/api/v1/sessions/{session_id}/commands", json=body)


def goal_payload() -> dict[str, str]:
    return {
        "displayName": "Quest learner",
        "topic": "Photosynthesis",
        "outcome": "explain energy conversion with evidence",
        "audience": "a curious beginner",
        "background": "The learner already knows plants need light.",
    }


def approved_map(client, session_id: str, payload: dict[str, str] | None = None) -> dict:
    initial = client.get(f"/api/v1/sessions/{session_id}/snapshot").json()
    proposed_response = command(
        client,
        session_id,
        "quest-test-propose",
        "propose-learning-map",
        payload or goal_payload(),
        initial["snapshotVersion"],
    )
    assert proposed_response.status_code == 200
    proposed = proposed_response.json()
    approved_response = command(
        client,
        session_id,
        "quest-test-approve",
        "approve-learning-map",
        {"proposalId": proposed["mapProposal"]["proposalId"], "nodes": proposed["learningMap"]["nodes"]},
        proposed["snapshotVersion"],
    )
    assert approved_response.status_code == 200
    return approved_response.json()


def test_goal_map_exposes_three_quests_and_selected_mission_is_recorded(client) -> None:
    session_id = "quest-selection-session"
    initial = client.get(f"/api/v1/sessions/{session_id}/snapshot").json()

    rejected_response = command(
        client,
        session_id,
        "select-before-approval",
        "select-quest",
        {"questId": "quest-photosynthesis-example"},
        initial["snapshotVersion"],
    )
    assert rejected_response.status_code == 200
    rejected = rejected_response.json()
    assert rejected["operation"]["label"] == "Approve a learning map first"

    proposed = command(
        client,
        session_id,
        "quest-propose",
        "propose-learning-map",
        goal_payload(),
        rejected["snapshotVersion"],
    ).json()
    quests = proposed["learningMap"]["quests"]
    assert len(quests) == 3
    assert [quest["label"] for quest in quests] == ["Explain the idea", "Make it concrete", "Test with evidence"]
    assert len({quest["questId"] for quest in quests}) == 3
    assert len({quest["mission"]["missionId"] for quest in quests}) == 3
    assert len({quest["description"] for quest in quests}) == 3
    assert len({quest["mission"]["title"] for quest in quests}) == 3
    assert len({quest["mission"]["prompt"] for quest in quests}) == 3
    assert len({quest["mission"]["scaffold"] for quest in quests}) == 3
    assert all(
        all(term in f'{quest["description"]} {quest["mission"]["title"]} {quest["mission"]["prompt"]} {quest["mission"]["scaffold"]}' for term in ["Photosynthesis", "energy conversion", "curious beginner"])
        for quest in quests
    )
    starter = proposed["learningMap"]["starterMission"]
    assert quests[0]["mission"]["missionId"] != starter["missionId"]
    assert quests[0]["mission"]["title"] != starter["title"]
    assert quests[0]["mission"]["prompt"] != starter["prompt"]
    assert quests[0]["mission"]["scaffold"] != starter["scaffold"]
    assert all(quest["mission"]["requiredMoves"] == quests[0]["mission"]["requiredMoves"] for quest in quests)

    approved = command(
        client,
        session_id,
        "quest-approve",
        "approve-learning-map",
        {"proposalId": proposed["mapProposal"]["proposalId"], "nodes": proposed["learningMap"]["nodes"]},
        proposed["snapshotVersion"],
    ).json()
    selected_quest = approved["learningMap"]["quests"][1]
    assert approved["activeQuestId"] == approved["learningMap"]["quests"][0]["questId"]

    foreign_response = command(
        client,
        session_id,
        "quest-select-foreign",
        "select-quest",
        {"questId": "quest-another-learner-example"},
        approved["snapshotVersion"],
    )
    assert foreign_response.status_code == 200
    foreign = foreign_response.json()
    assert foreign["operation"]["label"] == "Quest is not available"
    assert foreign["activeQuestId"] == approved["activeQuestId"]

    selected = command(
        client,
        session_id,
        "quest-select-example",
        "select-quest",
        {"questId": selected_quest["questId"]},
        foreign["snapshotVersion"],
    ).json()
    assert selected["activeQuestId"] == selected_quest["questId"]
    assert selected["currentMission"]["missionId"] == selected_quest["mission"]["missionId"]
    assert selected["currentMission"]["title"] != approved["currentMission"]["title"]

    attempted = command(
        client,
        session_id,
        "quest-attempt",
        "submit-attempt",
        {"responseText": "Photosynthesis uses light to make stored energy. For example, leaves capture light, and evidence would measure the conversion.", "confidence": 3},
        selected["snapshotVersion"],
    ).json()
    assert attempted["attempt"]["missionId"] == selected_quest["mission"]["missionId"]


def test_quest_selection_is_rejected_while_a_hypothesis_is_unresolved(client) -> None:
    session_id = "quest-mid-attempt-session"
    initial = client.get(f"/api/v1/sessions/{session_id}/snapshot").json()
    proposed = command(client, session_id, "mid-propose", "propose-learning-map", goal_payload(), initial["snapshotVersion"]).json()
    approved = command(
        client,
        session_id,
        "mid-approve",
        "approve-learning-map",
        {"proposalId": proposed["mapProposal"]["proposalId"], "nodes": proposed["learningMap"]["nodes"]},
        proposed["snapshotVersion"],
    ).json()
    attempted = command(
        client,
        session_id,
        "mid-attempt",
        "submit-attempt",
        {"responseText": "Photosynthesis is a process for plants.", "confidence": 2},
        approved["snapshotVersion"],
    ).json()
    assert attempted["memoryState"] == "hypothesis"

    blocked = command(
        client,
        session_id,
        "mid-select",
        "select-quest",
        {"questId": attempted["learningMap"]["quests"][2]["questId"]},
        attempted["snapshotVersion"],
    ).json()
    assert blocked["operation"]["label"] == "Finish the current teach-back first"
    assert blocked["operation"]["recoverable"] is True
    assert blocked["currentMission"]["missionId"] == attempted["currentMission"]["missionId"]


def test_selecting_each_quest_keeps_active_quest_and_mission_aligned(client) -> None:
    session_id = "quest-each-selection-session"
    approved = approved_map(client, session_id)
    expected_version = approved["snapshotVersion"]

    for index, quest in enumerate(approved["learningMap"]["quests"]):
        selected_response = command(
            client,
            session_id,
            f"select-each-{index}",
            "select-quest",
            {"questId": quest["questId"]},
            expected_version,
        )

        assert selected_response.status_code == 200
        selected = selected_response.json()
        assert selected["activeQuestId"] == quest["questId"]
        assert selected["currentMission"] == quest["mission"]
        expected_version = selected["snapshotVersion"]


def test_duplicate_same_quest_replays_and_distinct_stale_duplicate_conflicts(client) -> None:
    session_id = "quest-duplicate-selection-session"
    approved = approved_map(client, session_id)
    quest = approved["learningMap"]["quests"][1]

    first_response = command(
        client,
        session_id,
        "select-duplicate",
        "select-quest",
        {"questId": quest["questId"]},
        approved["snapshotVersion"],
    )
    assert first_response.status_code == 200
    first = first_response.json()

    replay_response = command(
        client,
        session_id,
        "select-duplicate",
        "select-quest",
        {"questId": quest["questId"]},
        approved["snapshotVersion"],
    )
    assert replay_response.status_code == 200
    assert replay_response.json() == first

    stale_duplicate = command(
        client,
        session_id,
        "select-duplicate-new-command",
        "select-quest",
        {"questId": quest["questId"]},
        approved["snapshotVersion"],
    )
    assert stale_duplicate.status_code == 409
    current = client.get(f"/api/v1/sessions/{session_id}/snapshot").json()
    assert current == first


def test_concurrent_stale_quest_selections_have_one_cas_winner() -> None:
    session_id = "quest-concurrent-selection-session"
    service = OrionService(settings=Settings(enable_mock_data=True))
    initial = service.get_snapshot(session_id)
    proposed = service.execute(
        session_id,
        CommandRequest(
            command_id="concurrent-propose",
            expected_snapshot_version=initial.snapshot_version,
            type="propose-learning-map",
            payload=goal_payload(),
        ),
    )
    assert proposed.map_proposal is not None
    approved = service.execute(
        session_id,
        CommandRequest(
            command_id="concurrent-approve",
            expected_snapshot_version=proposed.snapshot_version,
            type="approve-learning-map",
            payload={
                "proposalId": proposed.map_proposal.proposal_id,
                "nodes": proposed.learning_map.nodes,
            },
        ),
    )
    quests = approved.learning_map.quests
    assert len(quests) == 3

    def select(command_id: str, quest_id: str) -> tuple[str, Snapshot | SnapshotConflict]:
        try:
            return (
                "success",
                service.execute(
                    session_id,
                    CommandRequest(
                        command_id=command_id,
                        expected_snapshot_version=approved.snapshot_version,
                        type="select-quest",
                        payload={"questId": quest_id},
                    ),
                ),
            )
        except SnapshotConflict as error:
            return ("conflict", error)

    with ThreadPoolExecutor(max_workers=2) as executor:
        outcomes = list(
            executor.map(
                lambda item: select(*item),
                (("concurrent-select-first", quests[0].quest_id), ("concurrent-select-second", quests[1].quest_id)),
            )
        )

    successes = [result for state, result in outcomes if state == "success" and isinstance(result, Snapshot)]
    conflicts = [result for state, result in outcomes if state == "conflict"]
    assert len(successes) == 1
    assert len(conflicts) == 1
    winner = successes[0]
    assert winner.active_quest_id in {quest.quest_id for quest in quests}
    assert winner.current_mission.mission_id == next(
        quest.mission.mission_id for quest in quests if quest.quest_id == winner.active_quest_id
    )

    final = service.get_snapshot(session_id)
    assert final.snapshot_version == approved.snapshot_version + 1
    assert final.active_quest_id == winner.active_quest_id
    assert final.current_mission.mission_id == winner.current_mission.mission_id


def test_invalid_and_foreign_quest_ids_preserve_the_selected_pair(client) -> None:
    session_id = "quest-invalid-selection-session"
    approved = approved_map(client, session_id)
    current_quest = approved["learningMap"]["quests"][0]

    invalid_response = command(
        client,
        session_id,
        "select-invalid-quest",
        "select-quest",
        {"questId": "not-in-this-approved-map"},
        approved["snapshotVersion"],
    )
    assert invalid_response.status_code == 200
    invalid = invalid_response.json()
    assert invalid["operation"]["label"] == "Quest is not available"
    assert invalid["activeQuestId"] == current_quest["questId"]
    assert invalid["currentMission"] == current_quest["mission"]

    foreign = approved_map(
        client,
        "quest-foreign-source-session",
        {**goal_payload(), "topic": "Geology", "outcome": "explain the rock cycle with evidence"},
    )
    foreign_response = command(
        client,
        session_id,
        "select-foreign-quest",
        "select-quest",
        {"questId": foreign["learningMap"]["quests"][0]["questId"]},
        invalid["snapshotVersion"],
    )
    assert foreign_response.status_code == 200
    rejected = foreign_response.json()
    assert rejected["operation"]["label"] == "Quest is not available"
    assert rejected["activeQuestId"] == invalid["activeQuestId"]
    assert rejected["currentMission"] == invalid["currentMission"]


def test_legacy_snapshot_hydrates_quests_and_active_quest() -> None:
    service = OrionService(settings=Settings(enable_mock_data=True))
    initial = service.get_snapshot("legacy-quest-session")
    proposed = service._propose_map(initial, LearningGoalInput(**{
        "display_name": "Quest learner",
        "topic": "Photosynthesis",
        "outcome": "explain energy conversion with evidence",
        "audience": "a curious beginner",
        "background": "The learner already knows plants need light.",
    }))
    assert proposed.map_proposal is not None
    approved = service._approve_map(
        proposed,
        ApproveLearningMapPayload(
            proposal_id=proposed.map_proposal.proposal_id,
            nodes=proposed.map_proposal.map.nodes,
        ),
    )
    selected = approved.model_copy(
        update={
            "current_mission": approved.learning_map.quests[2].mission,
            "active_quest_id": approved.learning_map.quests[2].quest_id,
        },
        deep=True,
    )
    legacy = selected.model_dump(by_alias=True, exclude_none=True)
    del legacy["learningMap"]["quests"]
    del legacy["activeQuestId"]

    hydrated = Snapshot.model_validate(legacy)
    assert len(hydrated.learning_map.quests) == 3
    assert hydrated.active_quest_id == hydrated.learning_map.quests[2].quest_id
    assert hydrated.current_mission.mission_id == hydrated.learning_map.quests[2].mission.mission_id
    assert hydrated.learning_map.quests[0].mission.mission_id != hydrated.learning_map.starter_mission.mission_id
    assert hydrated.learning_map.quests[0].mission.title != hydrated.learning_map.starter_mission.title


def test_snapshot_hydration_replaces_stale_quest_copy_without_losing_selection() -> None:
    service = OrionService(settings=Settings(enable_mock_data=True))
    initial = service.get_snapshot("stale-quest-session")
    proposed = service._propose_map(initial, LearningGoalInput(**goal_payload()))
    assert proposed.map_proposal is not None
    approved = service._approve_map(
        proposed,
        ApproveLearningMapPayload(
            proposal_id=proposed.map_proposal.proposal_id,
            nodes=proposed.map_proposal.map.nodes,
        ),
    )
    stale = approved.model_dump(by_alias=True, exclude_none=True)
    starter = stale["learningMap"]["starterMission"]
    stale_first = stale["learningMap"]["quests"][0]
    stale_first["description"] = "Give the learner the original starting mission."
    stale_first["mission"].update({
        "missionId": starter["missionId"],
        "title": starter["title"],
        "prompt": starter["prompt"],
        "scaffold": starter["scaffold"],
    })

    hydrated = Snapshot.model_validate(stale)
    first = hydrated.learning_map.quests[0].mission
    assert hydrated.active_quest_id == hydrated.learning_map.quests[0].quest_id
    assert first.mission_id != hydrated.learning_map.starter_mission.mission_id
    assert first.title != hydrated.learning_map.starter_mission.title
    assert first.prompt != hydrated.learning_map.starter_mission.prompt
    assert first.scaffold != hydrated.learning_map.starter_mission.scaffold
