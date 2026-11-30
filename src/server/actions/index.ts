import type { Input } from "../request";
import { actions as auth } from "./auth";
import { actions as catalog } from "./catalog";
import { actions as admin } from "./admin";
import { actions as trade } from "./trade";
import { actions as rentals } from "./rentals";

export type ActionContext = { request: Request };
export type ActionHandler = (input: Input, context: ActionContext) => Promise<unknown>;

export const actions: Record<string, ActionHandler> = {
  ...auth,
  ...catalog,
  ...ancillary,
  ...admin,
  ...trade,
  ...rentals,
};

function ancillary() {
  return {
    async health() {
      return { ok: true, app: "CampusKart" };
    },
  } satisfies Record<string, ActionHandler>;
}
