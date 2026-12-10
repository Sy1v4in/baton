import type { Board } from "../board.ts";
import type { Publisher } from "../dispatcher.ts";

/** The kanbans a dispatcher can watch (`BOARD`). */
export type BoardName = "linear" | "github";

/** A board as the dispatcher process drives it: the adapter, where its cards land, and how finished work is published. */
export type OpenedBoard = {
  board: Board;
  /** The repository the board's cards land in, as `owner/repo`, named in the dispatcher status. */
  repository: string;
  /** Absent on boards that publish nothing: the dispatcher then skips publishing. */
  publisher?: Publisher;
};

/** A board chosen and parsed from the environment, not yet reached: building it touches neither the network nor git. */
export type ConfiguredBoard = {
  /** The board's id in the records: one dispatcher status per board, and every run names its board. */
  id: string;
  /** How the startup log names the board. */
  description: string;
  /** The board's own defaults: the rule state names match its Status options, the label applies when `AGENT_LABEL` is unset. */
  defaults: { claim: string; success: string; label: string };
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
