import { createContext, useContext, useState, useSyncExternalStore, type ReactNode } from "react";
import type { OrionApi } from "../ports/orionApi";
import type { CounterfactualResult, Snapshot } from "../domain/types";
import type { OrionCommand, OrionTransport, RuntimeStatus } from "../ports/orionTransport";
import { createOrionSessionStore, type CounterfactualState } from "./OrionSessionStore";
import { createRuntimeBindings } from "./runtime";

export interface AppContextValue {
  api: OrionApi;
  snapshot: Snapshot;
  setSnapshot: (snapshot: Snapshot) => void;
  transport: OrionTransport;
  dispatch: (command: OrionCommand) => Promise<Snapshot>;
  runtimeStatus: RuntimeStatus;
  runtime: RuntimeStatus;
  isBootstrapping: boolean;
  bootstrapStage: "starting" | "checking" | "ready" | "error";
  pendingCommandCount: number;
  isPending: boolean;
  error?: string;
  counterfactual: CounterfactualState;
  counterfactualLoading: boolean;
  loadCounterfactual: () => Promise<CounterfactualResult>;
}

const AppContext = createContext<AppContextValue | null>(null);

export function AppProvider({ children }: { children: ReactNode }) {
  const [bindings] = useState(() => createRuntimeBindings());
  const [store] = useState(() => createOrionSessionStore(bindings));
  const state = useSyncExternalStore(store.subscribe, store.getState, store.getState);
  const value: AppContextValue = {
    api: bindings.api,
    snapshot: state.snapshot,
    setSnapshot: store.setSnapshot,
    transport: bindings.transport,
    dispatch: store.dispatch,
    runtimeStatus: state.runtimeStatus,
    runtime: state.runtimeStatus,
    isBootstrapping: state.isBootstrapping,
    bootstrapStage: state.bootstrapStage,
    pendingCommandCount: state.pendingCommandCount,
    isPending: state.pendingCommandCount > 0,
    error: state.error,
    counterfactual: state.counterfactual,
    counterfactualLoading: state.counterfactual.status === "loading",
    loadCounterfactual: store.loadCounterfactual,
  };
  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export function useOrion() {
  const value = useContext(AppContext);
  if (!value) throw new Error("useOrion must be used inside AppProvider");
  return value;
}
