import { CircleAlert, CircleCheck, Sparkles } from "lucide-react";
import type { TeachBackResult as TeachBackResultData } from "../../domain/types";
import "./teachBackResult.css";

export interface TeachBackResultProps {
  evaluationResult: TeachBackResultData;
  learnerConfidence: number;
  agentProposalConfidence: number;
}

const statusCopy: Record<TeachBackResultData["status"], { label: string; title: string; Icon: typeof CircleCheck }> = {
  accepted: { label: "Accepted", title: "Your required moves are present.", Icon: CircleCheck },
  needs_revision: { label: "Needs revision", title: "Strengthen one required move.", Icon: CircleAlert },
  uncertain: { label: "Uncertain", title: "Orion needs a clearer signal.", Icon: Sparkles },
};

function percentage(value: number) {
  return Math.round(Math.min(1, Math.max(0, value)) * 100);
}

function confidenceLabel(value: number) {
  if (value >= 4) return "high confidence";
  if (value >= 3) return "steady confidence";
  return "early confidence";
}

export function TeachBackResult({ evaluationResult, learnerConfidence, agentProposalConfidence }: TeachBackResultProps) {
  const copy = statusCopy[evaluationResult.status];
  const Icon = copy.Icon;
  const safeLearnerConfidence = Math.min(5, Math.max(1, Math.round(learnerConfidence)));
  const agentConfidencePercent = percentage(agentProposalConfidence);

  return (
    <section aria-labelledby="teach-back-result-heading" className="teach-back-result">
      <div className="teach-back-result__header">
        <div>
          <span className="section-kicker">Teach-back result</span>
          <h2 id="teach-back-result-heading">{copy.title}</h2>
        </div>
        <span aria-label={`Teach-back status: ${copy.label}`} className={`teach-back-result__status teach-back-result__status--${evaluationResult.status}`}><Icon aria-hidden="true" size={15} />{copy.label}</span>
      </div>

      <p aria-live="polite" className="teach-back-result__summary">{evaluationResult.summary}</p>

      <div aria-label="Teach-back signals" className="teach-back-result__signals">
        <article className="teach-back-result__signal teach-back-result__signal--rubric">
          <span>Orion rubric score</span>
          <strong>{evaluationResult.scorePercent}%</strong>
          <small>Required moves only</small>
        </article>
        <article className="teach-back-result__signal">
          <span>Learner confidence</span>
          <strong>{safeLearnerConfidence}/5</strong>
          <small>{confidenceLabel(safeLearnerConfidence)} · your self-report</small>
        </article>
        <article className="teach-back-result__signal">
          <span>Agent proposal confidence</span>
          <strong>{agentConfidencePercent}%</strong>
          <small>Model signal · not a mastery score</small>
        </article>
      </div>

      <div className="teach-back-result__next" role="note">
        {evaluationResult.nextMove ? <><strong>Next move</strong><span>{evaluationResult.nextMove}</span></> : <><strong>Learning move complete</strong><span>All required moves are present. No practice gap or extra star was created.</span></>}
      </div>
    </section>
  );
}
