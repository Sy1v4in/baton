import type { BoardId, Repository } from "@baton/dispatcher-records";
import type { Board, Card } from "../board.ts";
import type { NeedLabels } from "./labels.ts";

/** The kanbans a dispatcher can watch (`BOARD`). */
export type BoardName = "linear" | "github";

/** A board as the dispatcher process drives it: the adapter, and where its cards land. */
export type OpenedBoard = {
  board: Board;
  /** The repository the board's cards land in, as `owner/repo`, named in the dispatcher status. */
  repository: Repository;
};

/** A board chosen and parsed from the environment, not yet reached: building it touches neither the network nor git. */
export type ConfiguredBoard = {
  /** The board's id in the records: one dispatcher status per board, and every run names its board. */
  id: BoardId;
  /** How the startup log names the board. */
  description: string;
  /**
   * The board's own defaults: the rule state names match its Status options, `done` is the state a blocker must reach
   * and `waiting` the only state autopilot promotes a sub-card from.
   */
  defaults: { claim: string; success: string; done: string; waiting: string };
  /** The labels its cards express their needs with; the delegation label defaults to the board's own when `AGENT_LABEL` is unset. */
  labels: NeedLabels;
  /** How a pull request names the card so the board links the two: `#12` on GitHub, `MEN-123` on Linear. */
  cardReference(card: Card): string;
  /** Resolves the repository from the host checkout at `repoPath` when the board names none, then builds the adapter. */
  open(repoPath: string): Promise<OpenedBoard>;
};

export type BoardModule = {
  name: BoardName;
  /** Variables `fromEnv` cannot do without: `loadConfig` names every missing one, the board's and its own, at once. */
  requiredEnv: string[];
  /** Parses the board's own settings; an invalid one fails startup. Called only once `requiredEnv` is all set. */
  fromEnv(env: NodeJS.ProcessEnv): ConfiguredBoard;
};
