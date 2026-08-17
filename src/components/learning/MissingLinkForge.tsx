import { Check, CircleAlert, Link2, Sparkles } from "lucide-react";
import { useState, type FormEvent } from "react";
import type { Attempt, EvidenceItem, GapConnection, GapDecisionInput, GapRecord } from "../../domain/types";
import { ProcessingButton } from "../ui/ProcessingButton";
import "./missingLinkForge.css";

const MAX_OBJECTS = 5;
const CUSTOM_RELATIONSHIP = "custom";

const relationshipOptions = [
  { value: "explains why both outcomes changed", label: "explains why both outcomes changed" },
  { value: "affects both outcomes", label: "affects both outcomes" },
  { value: "suggests a link but does not prove a cause", label: "suggests a link but does not prove a cause" },
  { value: CUSTOM_RELATIONSHIP, label: "I want to write the relationship" },
] as const;

export interface MissingLinkForgeProps {
  attempt: Attempt;
  gap?: GapRecord;
  disabled?: boolean;
  onSubmit: (input: GapDecisionInput) => unknown;
}

interface ForgeState {
  key: string;
  mode: "edit" | "saved";
  savedConnection?: GapConnection;
  selectedEvidenceIds: string[];
  relationshipChoice: string;
  customRelationship: string;
  explanation: string;
  attemptedSubmit: boolean;
  pending: boolean;
  error?: string;
}

function evidenceIcon(item: EvidenceItem) {
  if (item.kind === "strength") return <Check aria-hidden="true" size={15} />;
  if (item.kind === "missing_move") return <CircleAlert aria-hidden="true" size={15} />;
  return <Sparkles aria-hidden="true" size={15} />;
}

function initialConnection(gap?: GapRecord): GapConnection | undefined {
  return gap?.connection;
}

function connectionKey(connection?: GapConnection) {
  return JSON.stringify(connection ?? null);
}

function stateKey(attemptId: string, connection?: GapConnection) {
  return `${attemptId}:${connectionKey(connection)}`;
}

function relationshipDraft(connection?: GapConnection) {
  const storedRelationship = connection?.relationship ?? relationshipOptions[0].value;
  const isPreset = relationshipOptions.some((option) => option.value === storedRelationship);
  return {
    relationshipChoice: isPreset ? storedRelationship : CUSTOM_RELATIONSHIP,
    customRelationship: isPreset ? "" : storedRelationship,
  };
}

function createForgeState(attemptId: string, connection?: GapConnection): ForgeState {
  const relationship = relationshipDraft(connection);
  return {
    key: stateKey(attemptId, connection),
    mode: connection ? "saved" : "edit",
    savedConnection: connection,
    selectedEvidenceIds: connection?.evidenceIds ?? [],
    relationshipChoice: relationship.relationshipChoice,
    customRelationship: relationship.customRelationship,
    explanation: connection?.explanation ?? "",
    attemptedSubmit: false,
    pending: false,
  };
}

export function MissingLinkForge({ attempt, gap, disabled = false, onSubmit }: MissingLinkForgeProps) {
  const evidence = attempt.evidence.slice(0, MAX_OBJECTS);
  const stored = initialConnection(gap);
  const [state, setState] = useState(() => createForgeState(attempt.eventId, stored));

  // Reset presentation state when the parent moves to a different attempt or persisted connection.
  // This keeps the component compatible with the project lifecycle rule without changing the route contract.
  const currentStateKey = stateKey(attempt.eventId, stored);
  if (state.key !== currentStateKey) {
    setState(createForgeState(attempt.eventId, stored));
  }

  const relationship = state.relationshipChoice === CUSTOM_RELATIONSHIP ? state.customRelationship.trim() : state.relationshipChoice;
  const selectedEvidence = evidence.filter((item) => state.selectedEvidenceIds.includes(item.id));
  const hasEnoughEvidence = state.selectedEvidenceIds.length > 0;
  const hasRelationship = relationship.length > 0;
  const hasExplanation = state.explanation.trim().length >= 12;
  const canSubmit = hasEnoughEvidence && hasRelationship && hasExplanation;

  function toggleEvidence(id: string) {
    setState((current) => ({
      ...current,
      selectedEvidenceIds: current.selectedEvidenceIds.includes(id)
        ? current.selectedEvidenceIds.filter((item) => item !== id)
        : [...current.selectedEvidenceIds, id],
    }));
  }

  function editHypothesis() {
    if (disabled || state.pending || !state.savedConnection) return;
    const draft = relationshipDraft(state.savedConnection);
    setState((current) => ({
      ...current,
      mode: "edit",
      selectedEvidenceIds: current.savedConnection?.evidenceIds ?? [],
      relationshipChoice: draft.relationshipChoice,
      customRelationship: draft.customRelationship,
      explanation: current.savedConnection?.explanation ?? "",
      attemptedSubmit: false,
      error: undefined,
    }));
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setState((current) => ({ ...current, attemptedSubmit: true }));
    if (disabled || state.pending || !canSubmit) return;
    const connection: GapConnection = {
      evidenceIds: state.selectedEvidenceIds,
      relationship,
      explanation: state.explanation.trim(),
    };
    setState((current) => ({ ...current, pending: true, error: undefined }));
    try {
      await onSubmit({
        decision: "defer",
        connection,
      });
      setState((current) => ({
        ...current,
        mode: "saved",
        savedConnection: connection,
        pending: false,
        attemptedSubmit: false,
        error: undefined,
      }));
    } catch {
      setState((current) => ({
        ...current,
        pending: false,
        error: "Hypothesis could not be saved. Check the connection and try again.",
      }));
    }
  }

  if (state.mode === "saved" && state.savedConnection) {
    const savedEvidence = evidence.filter((item) => state.savedConnection?.evidenceIds.includes(item.id));
    return (
      <section aria-labelledby="missing-link-saved-title" className="missing-link-forge missing-link-forge--saved">
        <div className="missing-link-forge__heading">
          <div>
            <span className="section-kicker">Missing-Link Forge</span>
            <h2 id="missing-link-saved-title">Saved hypothesis</h2>
          </div>
          <span className="missing-link-forge__saved-mark"><Check aria-hidden="true" size={15} /> Ready to review</span>
        </div>
        <p aria-live="polite" className="missing-link-forge__saved-notice" role="status">Hypothesis saved — editable, not yet used for retrieval.</p>
        <dl className="missing-link-forge__saved-details">
          <div>
            <dt>Selected evidence</dt>
            <dd>
              <ul className="missing-link-forge__saved-evidence">
                {savedEvidence.map((item) => <li key={item.id}>{item.label}</li>)}
              </ul>
            </dd>
          </div>
          <div>
            <dt>Relationship</dt>
            <dd>{state.savedConnection.relationship}</dd>
          </div>
          <div>
            <dt>Explanation</dt>
            <dd>{state.savedConnection.explanation}</dd>
          </div>
        </dl>
        <div className="missing-link-forge__actions">
          <button aria-label="Edit hypothesis" className="button button--outline" disabled={disabled || state.pending} onClick={editHypothesis} type="button">Edit hypothesis <Link2 aria-hidden="true" size={15} /></button>
          <span>Only selected evidence is shown here. Edit to review the full evidence set.</span>
        </div>
      </section>
    );
  }

  return (
    <form aria-busy={state.pending} aria-describedby="missing-link-forge-help" className="missing-link-forge" onSubmit={submit}>
      <div className="missing-link-forge__heading">
        <div>
          <span className="section-kicker">Missing-Link Forge</span>
          <h2>Build the connection</h2>
        </div>
        <span className="missing-link-forge__count">{evidence.length} evidence objects</span>
      </div>
      <p className="missing-link-forge__intro" id="missing-link-forge-help">Choose the evidence that belongs together, name the relationship, and explain it briefly. Saving keeps this editable hypothesis; it does not activate memory.</p>

      <fieldset aria-describedby={state.attemptedSubmit && !hasEnoughEvidence ? "missing-link-evidence-error" : undefined} className="missing-link-forge__fieldset" disabled={disabled || state.pending}>
        <legend>1. Which evidence belongs in this connection?</legend>
        <div className="missing-link-forge__objects">
          {evidence.map((item) => {
            const selected = state.selectedEvidenceIds.includes(item.id);
            return (
              <label className={`missing-link-forge__object${selected ? " is-selected" : ""}`} key={item.id}>
                <input aria-describedby={`${item.id}-forge-detail`} checked={selected} onChange={() => toggleEvidence(item.id)} type="checkbox" />
                <span className="missing-link-forge__object-icon">{evidenceIcon(item)}</span>
                <span className="missing-link-forge__object-copy">
                  <strong>{item.label}</strong>
                  <small id={`${item.id}-forge-detail`}>{item.kind.replace("_", " ")} · {item.present ? "present" : "still open"}</small>
                  {item.quote ? <em>“{item.quote}”</em> : null}
                </span>
              </label>
            );
          })}
        </div>
      </fieldset>
      {state.attemptedSubmit && !hasEnoughEvidence ? <p className="missing-link-forge__error" id="missing-link-evidence-error" role="alert">Select at least one evidence object.</p> : null}

      <div className="missing-link-forge__field">
        <label htmlFor="missing-link-relationship">2. What is the relationship?</label>
        <select aria-describedby="missing-link-relationship-help" aria-invalid={state.attemptedSubmit && !hasRelationship} className="missing-link-forge__select" disabled={disabled || state.pending} id="missing-link-relationship" onChange={(event) => setState((current) => ({ ...current, relationshipChoice: event.target.value }))} value={state.relationshipChoice}>
          {relationshipOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
        </select>
        <span className="missing-link-forge__help" id="missing-link-relationship-help">Use plain language. You can write your own relationship when the choices do not fit.</span>
        {state.relationshipChoice === CUSTOM_RELATIONSHIP ? <input aria-label="Write a relationship" disabled={disabled || state.pending} onChange={(event) => setState((current) => ({ ...current, customRelationship: event.target.value }))} placeholder="for example, changes both outcomes" value={state.customRelationship} /> : null}
      </div>
      {state.attemptedSubmit && !hasRelationship ? <p className="missing-link-forge__error" role="alert">Name the relationship before saving.</p> : null}

      <div className="missing-link-forge__field">
        <label htmlFor="missing-link-explanation">3. Explain the connection</label>
        <textarea aria-describedby="missing-link-explanation-help" aria-invalid={state.attemptedSubmit && !hasExplanation} disabled={disabled || state.pending} id="missing-link-explanation" minLength={12} onChange={(event) => setState((current) => ({ ...current, explanation: event.target.value }))} placeholder="Explain how the selected evidence connects. A short hypothesis is enough." required rows={3} value={state.explanation} />
        <span className="missing-link-forge__help" id="missing-link-explanation-help">This explanation is saved as your wording, not treated as proof.</span>
      </div>
      {state.attemptedSubmit && !hasExplanation ? <p className="missing-link-forge__error" role="alert">Add at least one complete thought about the connection.</p> : null}

      {selectedEvidence.length > 0 && hasRelationship ? <div className="missing-link-forge__preview" aria-live="polite"><Link2 aria-hidden="true" size={16} /><p><strong>Hypothesis:</strong> {selectedEvidence.map((item) => item.label).join(" + ")} <span>{relationship}</span>{state.explanation.trim() ? ` — ${state.explanation.trim()}` : ""}</p></div> : null}
      <div className="missing-link-forge__actions">
        <ProcessingButton busy={state.pending} busyLabel={state.savedConnection ? "Updating hypothesis…" : "Saving hypothesis…"} className="button--signal" disabled={disabled} icon={<Link2 size={15} />} statusText={state.pending ? "Orion is saving your selected connection." : undefined} type="submit">{state.savedConnection ? "Update hypothesis" : "Save as hypothesis"}</ProcessingButton>
        <span>{state.pending ? "The selected connection is being saved." : "No points, failure state, or retrieval change is created here."}</span>
      </div>
      {state.error ? <p aria-live="assertive" className="missing-link-forge__error" role="alert">{state.error}</p> : null}
    </form>
  );
}
