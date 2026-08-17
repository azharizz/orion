import { LoaderCircle } from "lucide-react";
import { useId, type ButtonHTMLAttributes, type ReactNode } from "react";
import "./processingButton.css";

export interface ProcessingFeedbackProps {
  busy?: boolean;
  className?: string;
  id?: string;
  progress?: number;
  progressLabel?: string;
  statusText?: string;
}

export interface ProcessingButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> {
  busy?: boolean;
  busyLabel?: string;
  children: ReactNode;
  icon?: ReactNode;
  inline?: boolean;
  progress?: number;
  progressLabel?: string;
  statusText?: string;
}

function classNames(...classes: Array<string | undefined>) {
  return classes.filter(Boolean).join(" ");
}

function clampProgress(progress: number) {
  if (!Number.isFinite(progress)) return 0;
  return Math.min(100, Math.max(0, progress));
}

export function ProcessingFeedback({
  busy = false,
  className,
  id,
  progress,
  progressLabel,
  statusText,
}: ProcessingFeedbackProps) {
  const progressValue = progress === undefined ? undefined : clampProgress(progress);
  const hasProgress = progressValue !== undefined;
  const accessibleProgressLabel = progressLabel ?? (hasProgress ? `${Math.round(progressValue)}% complete` : "Processing progress");

  return (
    <div
      aria-atomic="true"
      aria-busy={busy}
      aria-live="polite"
      className={classNames("processing-feedback", busy ? "processing-feedback--busy" : undefined, className)}
      id={id}
      role="status"
    >
      {busy ? <LoaderCircle aria-hidden="true" className="processing-feedback__icon processing-button__spinner" size={15} /> : null}
      {statusText ? <span className="processing-feedback__text">{statusText}</span> : null}
      {hasProgress ? (
        <div
          aria-label={accessibleProgressLabel}
          aria-valuemax={100}
          aria-valuemin={0}
          aria-valuenow={Math.round(progressValue)}
          aria-valuetext={accessibleProgressLabel}
          className="processing-feedback__progress"
          role="progressbar"
        >
          <span
            aria-hidden="true"
            className="processing-feedback__progress-fill"
            style={{ width: `${progressValue}%` }}
          />
        </div>
      ) : busy ? (
        <div aria-label={accessibleProgressLabel} className="processing-feedback__progress processing-feedback__progress--indeterminate" role="progressbar">
          <span aria-hidden="true" className="processing-feedback__progress-fill processing-feedback__progress-fill--indeterminate" />
        </div>
      ) : null}
    </div>
  );
}

export function ProcessingButton({
  "aria-describedby": describedBy,
  busy = false,
  busyLabel = "Processing…",
  children,
  className,
  disabled = false,
  icon,
  inline = false,
  progress,
  progressLabel,
  statusText,
  type = "button",
  ...buttonProps
}: ProcessingButtonProps) {
  const statusId = `processing-button-status-${useId()}`;
  const showFeedback = busy || statusText !== undefined || progress !== undefined;
  const combinedDescribedBy = showFeedback
    ? [describedBy, statusId].filter(Boolean).join(" ")
    : describedBy;
  const visibleStatusText = statusText ?? (busy ? busyLabel : undefined);

  return (
    <>
      <button
        {...buttonProps}
        aria-busy={busy}
        aria-describedby={combinedDescribedBy || undefined}
        aria-label={busy ? busyLabel : buttonProps["aria-label"]}
        className={classNames("button", "processing-button", inline ? "processing-button--inline" : undefined, className)}
        data-processing={busy ? "true" : undefined}
        disabled={disabled || busy}
        type={type}
      >
        {busy ? <LoaderCircle aria-hidden="true" className="processing-button__spinner" size={15} /> : icon ? <span aria-hidden="true" className="processing-button__icon">{icon}</span> : null}
        <span className="processing-button__label">{busy ? busyLabel : children}</span>
      </button>
      {showFeedback ? <ProcessingFeedback busy={busy} id={statusId} progress={progress} progressLabel={progressLabel} statusText={visibleStatusText} /> : null}
    </>
  );
}

export default ProcessingButton;
