import { atom, useAtomValue, useSetAtom } from "jotai";
import type { LucideIcon } from "lucide-react";
import { motion } from "motion/react";
import { type ReactNode, useState } from "react";
import { useBootDone } from "../../lib/boot";
import { brand } from "../../lib/brand";
import { cn } from "../../lib/cn";
import {
  type CommandId,
  commandById,
  commands,
  isVisible,
  roleOf,
} from "../../lib/commands";
import { ease, useReducedMotionPref } from "../../lib/motion";
import { useRecentInputs } from "../../lib/recent-inputs";
import { useSessionUser } from "../../lib/session";
import { ClearRecentDialog } from "../omnibox/clear-recent";
import {
  messageAtom,
  omniboxMetrics,
  startDraftAtom,
  startHintElementAtom,
  startLinesAtom,
  unconfirmedAtom,
} from "../omnibox/state";
import { focusOmniboxInput } from "../omnibox/use-omnibox-controller";
import { CommandLink } from "../shell/command-link";
import { useSlot } from "../shell/slots";
import { useWindowInfo } from "../shell/window-info";
import { Button } from "../ui/button";
import { IconTile, type IconTone } from "../ui/icon-tile";
import { PacketArt } from "../ui/packet-art";
import { radius, Squircle } from "../ui/squircle";

const statusDot = {
  matched: "bg-success",
  unmatched: "bg-ink-3",
  unconfirmed: "bg-warning",
} as const;
const statusText = {
  matched: "已匹配",
  unmatched: "未匹配",
  unconfirmed: "未确认",
} as const;

/** Secondary start-page rows ease in; the omnibox slot itself never moves. */
function Reveal({
  index,
  className,
  children,
}: {
  index: number;
  className?: string;
  children: ReactNode;
}) {
  const bootDone = useBootDone();
  const reduced = useReducedMotionPref();
  return (
    <motion.div
      className={className}
      initial={{ opacity: 0, y: reduced ? 0 : 8 }}
      animate={
        bootDone
          ? {
              opacity: 1,
              y: 0,
              transition: {
                duration: reduced ? 0 : 0.3,
                delay: reduced ? 0 : 0.12 + index * 0.05,
                ease,
              },
            }
          : { opacity: 0, y: reduced ? 0 : 8 }
      }
    >
      {children}
    </motion.div>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-start gap-3">
      {/* Level with the first line of chips (34px). */}
      <span className="flex h-[34px] w-14 shrink-0 items-center whitespace-nowrap text-xs text-ink-3">
        {label}
      </span>
      {/* More than fit wrap onto further lines; nothing scrolls sideways. */}
      <div className="flex min-w-0 flex-1 flex-wrap gap-2">{children}</div>
    </div>
  );
}

/**
 * Responsive shortcut grid: 2 columns on phones and 3 on desktop. 帮助中心,
 * last, widens to fill any trailing space when permissions change the count.
 */
const wideColumns = {
  2: "@wide/window:grid-cols-2",
  3: "@wide/window:grid-cols-3",
  4: "@wide/window:grid-cols-4",
} as const;
const wideSpan = {
  1: "@wide/window:col-span-1",
  2: "@wide/window:col-span-2",
  3: "@wide/window:col-span-3",
} as const;
function cardGrid(cards: number) {
  const columns = Math.min(4, Math.max(2, cards + 1 <= 4 ? cards + 1 : 3));
  const lastWide = columns - (cards % columns);
  const lastNarrow = 2 - (cards % 2);
  return {
    grid: wideColumns[columns as 2 | 3 | 4],
    last: cn(
      lastNarrow === 2 && "col-span-2",
      wideSpan[lastWide as 1 | 2 | 3] ?? "",
    ),
  };
}

const commandTones: Partial<Record<CommandId, IconTone>> = {
  history: "blue",
  square: "coral",
  rank: "amber",
  judges: "indigo",
  roadmap: "slate",
  help: "mint",
};

const commandSummaries: Partial<Record<CommandId, string>> = {
  history: "查看发出与领取",
  square: "浏览社区公开红包",
  rank: "手气与活跃榜单",
  judges: "探索代码判定规则",
  roadmap: "即将上线的新功能",
  help: "玩法说明与常见问题",
};

/**
 * A macOS utility shortcut tile: coloured icon, title + /command on the first
 * row (keeping accessible order "标题 /cmd"), and a calm one-line summary.
 */
function CommandCard({
  icon: Icon,
  title,
  typed,
  summary,
  tone,
}: {
  icon: LucideIcon;
  title: string;
  /** What to type for it ("/history"). */
  typed: string;
  summary?: string;
  tone?: IconTone;
}) {
  return (
    <>
      <IconTile icon={Icon} tone={tone} />
      <span className="grid min-w-0 flex-1 gap-0.5">
        <span className="flex min-w-0 flex-col @min-[28rem]/window:flex-row @min-[28rem]/window:items-baseline @min-[28rem]/window:justify-between @min-[28rem]/window:gap-2">
          <span className="truncate text-[0.9375rem] font-semibold leading-[1.375rem] text-ink">
            {title}
          </span>
          <span className="start-shortcut-cmd shrink-0 font-mono text-xs leading-4">
            {typed}
          </span>
        </span>
        {summary && (
          <span className="hidden truncate text-xs leading-[1.125rem] text-ink-2 @min-[28rem]/window:block">
            {summary}
          </span>
        )}
      </span>
    </>
  );
}

const cardClass =
  "start-shortcut flex min-w-0 items-center gap-2 px-2.5 py-3 text-left @min-[28rem]/window:gap-3 @min-[28rem]/window:px-3.5";

/**
 * A lookup waiting on 再次确认 holds the box while its 口令 is typed there:
 * the recent chips would replace it. (Typed away, they are free again.)
 */
const heldAtom = atom((get) => {
  const lookup = get(unconfirmedAtom).lookup;
  return lookup !== null && lookup.password === get(startDraftAtom);
});

export function StartView() {
  const { compact } = useWindowInfo();
  const metrics = omniboxMetrics(compact);
  const startSlot = useSlot("start");
  const setHint = useSetAtom(startHintElementAtom);
  const lines = useAtomValue(startLinesAtom);
  const user = useSessionUser();
  const history = useRecentInputs(user?.id ?? null);
  const recent = history.entries;
  const [confirmClear, setConfirmClear] = useState(false);
  const setDraft = useSetAtom(startDraftAtom);
  const setMessage = useSetAtom(messageAtom);
  const held = useAtomValue(heldAtom);
  const role = roleOf(user);
  const quick = commands.filter(
    (command) => command.quick && isVisible(command, role),
  );
  const layout = cardGrid(quick.length);
  const help = commandById("help");

  return (
    <div className="start-page relative flex min-h-full flex-col items-center px-4 pt-3 pb-6 @wide/window:px-8 @wide/window:pt-5 @wide/window:pb-8">
      <div className="my-auto flex w-full max-w-[44rem] flex-col items-center gap-5 @wide/window:gap-6">
        {/* Prominent Brand Illustration & Quiet Title */}
        <section
          aria-label="主视觉"
          className="flex w-full flex-col items-center gap-3.5"
        >
          <div aria-hidden="true" className="start-packets">
            <span className="packet-back" />
            <span className="packet-back" />
            <PacketArt />
          </div>
          <div className="flex flex-col items-center gap-1 text-center">
            <h1 className="text-[1.5rem] font-semibold tracking-[-0.015em] text-ink @wide/window:text-[1.75rem]">
              {brand.name || brand.description}
            </h1>
            <p className="text-sm text-ink-2">输入口令拆红包，或给大家发一个</p>
          </div>
        </section>

        {/* Omnibox Slot & Hint: geometry stays fixed so flight never shifts */}
        <section aria-label="口令与命令输入" className="w-full">
          <div
            ref={startSlot}
            aria-hidden="true"
            style={{ height: metrics.base + (lines - 1) * metrics.line }}
          />
          <div
            ref={(element) => {
              setHint(element);
              return () =>
                setHint((current) => (current === element ? null : current));
            }}
            className="min-h-8 px-1.5 pt-2"
          />
        </section>

        {/* minmax(0,1fr): long chips wrap instead of widening the page. */}
        <div className="grid w-full grid-cols-[minmax(0,1fr)] gap-3.5">
          {user && recent.length > 0 && (
            <Reveal index={0}>
              <Row label="最近输入">
                {recent.slice(0, 10).map((entry) => (
                  <Squircle key={entry.password} radius={radius.chip}>
                    <button
                      type="button"
                      disabled={held}
                      aria-label={`填入 ${entry.password}，${statusText[entry.status]}`}
                      title={statusText[entry.status]}
                      onClick={() => {
                        setDraft(entry.password);
                        setMessage(null);
                        focusOmniboxInput();
                      }}
                      className="chip font-mono"
                    >
                      <span
                        className={`size-1.5 rounded-full ${statusDot[entry.status]}`}
                      />
                      {entry.password}
                    </button>
                  </Squircle>
                ))}
                {/* After the last one, level with the chips (07 §1). */}
                {/* Plain words, not a chip: never taken for one of them. */}
                <Button
                  variant="ghost"
                  size="xs"
                  className="h-[34px] text-ink-3"
                  onClick={() => setConfirmClear(true)}
                >
                  清空
                </Button>
              </Row>
            </Reveal>
          )}
          <ClearRecentDialog
            open={confirmClear}
            count={recent.length}
            onClose={() => setConfirmClear(false)}
            onClear={() => {
              history.clear();
              setConfirmClear(false);
            }}
          />
          <Reveal index={1}>
            {/* The cards say what they are: no label, the whole line
                theirs (a screen reader still hears its name). */}
            <nav
              aria-label="常用命令"
              className={cn("grid grid-cols-2 gap-2.5", layout.grid)}
            >
              {quick.map((command) => (
                <Squircle key={command.id} radius={radius.choice}>
                  <CommandLink
                    command={command}
                    className={cardClass}
                    title={`${command.title} · /${command.name}`}
                  >
                    <CommandCard
                      icon={command.icon}
                      tone={commandTones[command.id]}
                      title={command.title}
                      typed={`/${command.name}`}
                      summary={commandSummaries[command.id]}
                    />
                  </CommandLink>
                </Squircle>
              ))}
              {/* Help fills any space left at the end of the last row. */}
              <Squircle radius={radius.choice}>
                <CommandLink
                  command={help}
                  className={cn(cardClass, layout.last)}
                  title="帮助中心 · /help"
                >
                  <CommandCard
                    icon={help.icon}
                    title="帮助中心"
                    typed="/help"
                    summary={commandSummaries.help}
                    tone={commandTones.help}
                  />
                </CommandLink>
              </Squircle>
            </nav>
          </Reveal>
        </div>
      </div>
    </div>
  );
}
