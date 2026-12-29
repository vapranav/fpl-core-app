"use client";

import Image from "next/image";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { LocalTime } from "@/components/local-time";
import { PlayerPhoto } from "@/components/player-photo";
import {
  badgeUrl,
  getHeadToHead,
  getHeadToHeadPlayers,
  type FdrFixture,
  type FdrTeam,
  type H2HMatch,
  type HeadToHead,
  type HeadToHeadPlayers,
} from "@/lib/api";

const RESULT_STYLE: Record<H2HMatch["result"], string> = {
  W: "bg-green-600 text-white",
  D: "bg-neutral-400 text-white dark:bg-neutral-600",
  L: "bg-red-600 text-white",
};

type Load<T> =
  { status: "loading" } | { status: "error" } | { status: "ok"; data: T };

function fmtDate(iso: string): string {
  return new Date(iso).toLocaleDateString("en-GB", {
    timeZone: "UTC",
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

function pair(a: number | null, b: number | null): string | null {
  return a === null || b === null ? null : `${a}–${b}`;
}

/** The last meetings of a fixture's two clubs, from the clicked team's side. */
export function H2HDialog({
  team,
  fixture,
  difficulty,
  onClose,
}: {
  team: FdrTeam;
  fixture: FdrFixture;
  difficulty: string;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [state, setState] = useState<Load<HeadToHead>>({ status: "loading" });
  const [players, setPlayers] = useState<Load<HeadToHeadPlayers>>({
    status: "loading",
  });

  useEffect(() => {
    ref.current?.showModal();
  }, []);

  useEffect(() => {
    let cancelled = false;
    getHeadToHead(team.id, fixture.opponent_id)
      .then((data) => !cancelled && setState({ status: "ok", data }))
      .catch(() => !cancelled && setState({ status: "error" }));
    getHeadToHeadPlayers(team.id, fixture.opponent_id)
      .then((data) => !cancelled && setPlayers({ status: "ok", data }))
      .catch(() => !cancelled && setPlayers({ status: "error" }));
    return () => {
      cancelled = true;
    };
  }, [team.id, fixture.opponent_id]);

  return (
    <dialog
      ref={ref}
      onClose={onClose}
      // click on the backdrop (the dialog element itself) closes it
      onClick={(e) => e.target === ref.current && ref.current?.close()}
      aria-labelledby="h2h-title"
      className="border-border bg-surface text-foreground m-auto max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-4xl overflow-y-auto rounded-lg border p-0 shadow-xl backdrop:bg-black/50"
    >
      <div className="p-4 sm:p-5">
        <header className="mb-4 flex items-start justify-between gap-3">
          <div>
            <h2
              id="h2h-title"
              className="font-display flex items-center gap-2 text-lg font-semibold"
            >
              <Image src={badgeUrl(team.code)} alt="" width={22} height={22} />
              {team.short_name}
              <span className="text-muted font-normal">vs</span>
              <Image
                src={badgeUrl(fixture.opponent_code)}
                alt=""
                width={22}
                height={22}
              />
              {fixture.opponent_short}
            </h2>
            <p className="text-muted mt-0.5 text-xs">
              GW{fixture.event} · {fixture.is_home ? "Home" : "Away"} ·{" "}
              {difficulty}
              {fixture.kickoff_time && (
                <>
                  {" · "}
                  <LocalTime iso={fixture.kickoff_time} />
                </>
              )}
            </p>
          </div>
          <button
            type="button"
            onClick={() => ref.current?.close()}
            aria-label="Close"
            className="text-muted hover:text-foreground -m-1 rounded p-1 text-xl leading-none"
          >
            ×
          </button>
        </header>

        <div className="grid gap-6 md:grid-cols-2">
          <section className="min-w-0">
            <h3 className="mb-2 text-sm font-semibold">Last 6 meetings</h3>
            {state.status === "loading" && (
              <p className="text-muted py-6 text-center text-sm">
                Loading head-to-head…
              </p>
            )}
            {state.status === "error" && (
              <p className="py-6 text-center text-sm text-red-600 dark:text-red-400">
                Could not load past meetings — try again shortly.
              </p>
            )}
            {state.status === "ok" && (
              <Body data={state.data} onNavigate={onClose} />
            )}
          </section>

          <section className="border-border min-w-0 border-t pt-4 md:border-t-0 md:border-l md:pt-0 md:pl-6">
            <h3 className="mb-2 text-sm font-semibold">
              Top FPL scorers in this fixture
            </h3>
            {players.status === "loading" && (
              <p className="text-muted py-6 text-center text-sm">
                Loading FPL points…
              </p>
            )}
            {players.status === "error" && (
              <p className="py-6 text-center text-sm text-red-600 dark:text-red-400">
                Could not load FPL points — try again shortly.
              </p>
            )}
            {players.status === "ok" && (
              <TopScorers data={players.data} onNavigate={onClose} />
            )}
          </section>
        </div>
      </div>
    </dialog>
  );
}

function Body({
  data,
  onNavigate,
}: {
  data: HeadToHead;
  onNavigate: () => void;
}) {
  const { summary: s, matches, team } = data;
  if (!matches.length)
    return (
      <p className="text-muted py-6 text-center text-sm">
        These clubs haven&apos;t met in the top two divisions since 1993-94.
      </p>
    );
  return (
    <>
      <div className="mb-3 grid grid-cols-4 gap-2 text-center">
        {(
          [
            [
              `${team.short_name} won`,
              s.wins,
              "text-green-600 dark:text-green-400",
            ],
            ["Drawn", s.draws, "text-muted"],
            [
              `${team.short_name} lost`,
              s.losses,
              "text-red-600 dark:text-red-400",
            ],
            ["Goals", `${s.goals_for}–${s.goals_against}`, ""],
          ] as [string, string | number, string][]
        ).map(([label, value, tone]) => (
          <div key={label} className="bg-background rounded-md p-2">
            <div className={`text-lg font-semibold tabular-nums ${tone}`}>
              {value}
            </div>
            <div className="text-muted text-[11px]">{label}</div>
          </div>
        ))}
      </div>
      <ul className="divide-border divide-y">
        {matches.map((m) => (
          <MatchRow key={`${m.date}-${m.home}`} m={m} onNavigate={onNavigate} />
        ))}
      </ul>
      <p className="text-muted mt-3 text-[11px]">
        League meetings only (Premier League and second tier) · source{" "}
        <a
          href="https://www.football-data.co.uk/"
          target="_blank"
          rel="noopener noreferrer"
          className="underline"
        >
          football-data.co.uk
        </a>
      </p>
    </>
  );
}

function MatchRow({ m, onNavigate }: { m: H2HMatch; onNavigate: () => void }) {
  const ht = pair(m.home_ht, m.away_ht);
  const shots = pair(m.home_shots, m.away_shots);
  const onTarget = pair(m.home_shots_on_target, m.away_shots_on_target);
  const reds = (m.home_red ?? 0) + (m.away_red ?? 0);
  const details = [
    ht && `HT ${ht}`,
    shots && `shots ${shots}${onTarget ? ` (${onTarget} on target)` : ""}`,
    reds > 0 && `${reds} red${reds > 1 ? "s" : ""}`,
    m.referee && `ref ${m.referee}`,
  ].filter(Boolean);

  return (
    <li>
      <Link
        onNavigate={onNavigate}
        href={{
          pathname: "/matches/facts",
          query: {
            season: m.season.slice(0, 4),
            division: m.division,
            date: m.date,
            home: m.home,
            away: m.away,
          },
        }}
        aria-label={`Match facts for ${m.home} ${m.home_score}–${m.away_score} ${m.away}, ${fmtDate(m.date)}`}
        className="hover:bg-background focus-visible:outline-accent block rounded py-2 focus-visible:outline-2"
      >
        <div className="flex items-center gap-2 text-sm">
          <span
            className={`inline-flex size-5 shrink-0 items-center justify-center rounded text-[11px] font-bold ${RESULT_STYLE[m.result]}`}
            title={{ W: "Win", D: "Draw", L: "Loss" }[m.result]}
          >
            {m.result}
          </span>
          <span className="min-w-0 flex-1 truncate text-right">
            <span className={m.team_is_home ? "font-semibold" : ""}>
              {m.home}
            </span>
          </span>
          <span className="bg-background shrink-0 rounded px-2 py-0.5 font-semibold tabular-nums">
            {m.home_score}–{m.away_score}
          </span>
          <span className="min-w-0 flex-1 truncate">
            <span className={m.team_is_home ? "" : "font-semibold"}>
              {m.away}
            </span>
          </span>
          <span aria-hidden="true" className="text-muted">
            ›
          </span>
        </div>
        <div className="text-muted mt-0.5 pl-7 text-[11px]">
          {fmtDate(m.date)} · {m.competition}
          {m.competition !== "Premier League" ? "" : ` ${m.season}`}
          {details.length ? ` · ${details.join(" · ")}` : ""}
        </div>
      </Link>
    </li>
  );
}

function TopScorers({
  data,
  onNavigate,
}: {
  data: HeadToHeadPlayers;
  onNavigate: () => void;
}) {
  const { meetings, players } = data;
  if (!meetings.length)
    return (
      <p className="text-muted py-6 text-center text-sm">
        No Premier League meetings with FPL points since 2016-17.
      </p>
    );
  const oldest = meetings[meetings.length - 1].season;
  return (
    <>
      <p className="text-muted mb-2 text-[11px]">
        Total FPL points across the last {meetings.length} Premier League
        meeting{meetings.length > 1 ? "s" : ""} (since {oldest})
      </p>
      <ol className="divide-border divide-y">
        {players.map((p, i) => {
          const name = (
            <span className="truncate text-sm font-medium">{p.name}</span>
          );
          return (
            <li
              key={`${p.player_code ?? p.name}`}
              className="flex items-center gap-2 py-1.5"
            >
              <span className="text-muted w-4 shrink-0 text-right text-xs tabular-nums">
                {i + 1}
              </span>
              <PlayerPhoto src={p.photo_url} alt="" size={28} />
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                  {p.team_code !== null && (
                    <Image
                      src={badgeUrl(p.team_code)}
                      alt=""
                      width={14}
                      height={14}
                      className="shrink-0"
                    />
                  )}
                  {p.player_id !== null ? (
                    <Link
                      href={`/players/${p.player_id}`}
                      onClick={onNavigate}
                      className="min-w-0 truncate hover:underline"
                    >
                      {name}
                    </Link>
                  ) : (
                    name
                  )}
                </div>
                <div className="text-muted text-[11px]">
                  {p.appearances} app{p.appearances === 1 ? "" : "s"}
                  {p.goals ? ` · ${p.goals} G` : ""}
                  {p.assists ? ` · ${p.assists} A` : ""}
                </div>
              </div>
              <span className="bg-background shrink-0 rounded px-2 py-0.5 text-sm font-semibold tabular-nums">
                {p.points}
                <span className="text-muted ml-0.5 text-[10px] font-normal">
                  pts
                </span>
              </span>
            </li>
          );
        })}
      </ol>
      <p className="text-muted mt-3 text-[11px]">
        Source: FPL API (this season) ·{" "}
        <a
          href="https://github.com/vaastav/Fantasy-Premier-League"
          target="_blank"
          rel="noopener noreferrer"
          className="underline"
        >
          vaastav/Fantasy-Premier-League
        </a>{" "}
        (past seasons)
      </p>
    </>
  );
}
