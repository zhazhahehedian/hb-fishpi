import { motion } from "motion/react";
import { durations, ease, useReducedMotionPref } from "../../lib/motion";
import { Squircle } from "../ui/squircle";

/** Progress follows the active step and uses the same tint as its number. */
export function StepProgress({
  step,
  count,
  title,
}: {
  step: number;
  count: number;
  /** This step's title (a 玩法 may name it its own way). */
  title: string;
}) {
  const reduced = useReducedMotionPref();
  const covered = 100 - (step / count) * 100;
  return (
    <header className="send-progress flex items-center gap-3">
      <h1
        tabIndex={-1}
        className="mr-auto text-xl font-semibold text-ink outline-none"
      >
        发红包
      </h1>
      <Squircle radius={3}>
        <div
          role="progressbar"
          aria-label="发红包进度"
          aria-valuemin={1}
          aria-valuemax={count}
          aria-valuenow={step}
          aria-valuetext={`第 ${step} 步，共 ${count} 步：${title}`}
          className="step-track relative w-24"
        >
          <motion.span
            aria-hidden="true"
            className="step-fill absolute inset-0"
            initial={false}
            animate={{ clipPath: `inset(0 ${covered}% 0 0 round 3px)` }}
            transition={{ duration: reduced ? 0 : durations.travel, ease }}
          />
        </div>
      </Squircle>
      <span className="shrink-0 text-xs text-ink-3 tabular-nums">
        {step} / {count}
      </span>
    </header>
  );
}
