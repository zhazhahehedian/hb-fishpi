import type { ComponentType } from "react";
import { cn } from "../../lib/cn";
import { Squircle } from "./squircle";

export type IconTone = "blue" | "coral" | "mint" | "indigo" | "amber" | "slate";

/** Coloured settings icons share the same lighting in both themes. */
export function IconTile({
  icon: Icon,
  large = false,
  tone,
  compact = false,
}: {
  icon: ComponentType<{ className?: string; "aria-hidden"?: boolean }>;
  large?: boolean;
  tone?: IconTone;
  compact?: boolean;
}) {
  return (
    <Squircle radius={compact ? 8 : 10}>
      <span
        data-tone={tone}
        className={cn(
          "grid shrink-0 place-items-center",
          tone ? "settings-icon" : "bg-gold-soft text-gold-ink",
          compact ? "choice-icon size-8" : large ? "size-10" : "size-9",
        )}
      >
        <Icon
          className={compact ? "size-[19px]" : "size-5"}
          aria-hidden={true}
        />
      </span>
    </Squircle>
  );
}
